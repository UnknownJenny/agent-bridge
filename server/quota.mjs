import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { buildAgyProxyEnv, findAgyBinary } from "./acp-room.mjs";

const execFileAsync = promisify(execFile);

const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const CODEX_BIN = process.env.CODEX_BIN || "codex";
const DATA_DIR =
  process.env.AGENT_BRIDGE_DATA_DIR || path.join(os.homedir(), ".agent-bridge");
const CACHE_FILE = path.join(DATA_DIR, "quota-cache.json");

const CODEX_TTL_MS = 30 * 1000;
const CODEX_LIVE_TTL_MS = Number(process.env.AGENT_BRIDGE_CODEX_QUOTA_TTL_MS || 5 * 60 * 1000);
const CODEX_MIN_GAP_MS = 15 * 1000;
const AGY_TTL_MS = Number(process.env.AGENT_BRIDGE_QUOTA_TTL_MS || 10 * 60 * 1000);
const AGY_MIN_GAP_MS = 60 * 1000;

let codexCache = { at: 0, liveAt: 0, value: null };
let codexInFlight = null;
let agyCache = { at: 0, value: null };
let agyInFlight = null;
let loadedDisk = false;

function loadDiskCache() {
  if (loadedDisk) return;
  loadedDisk = true;
  try {
    if (!fs.existsSync(CACHE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
    if (raw?.antigravity) {
      agyCache = { at: Number(raw.antigravity.checkedAtMs || 0), value: raw.antigravity };
    }
    if (raw?.codex) {
      const ts = Number(raw.codex.checkedAtMs || 0);
      codexCache = {
        at: ts,
        liveAt: raw.codex.source === "live" ? ts : 0,
        value: raw.codex,
      };
    }
  } catch {}
}

function saveDiskCache() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${CACHE_FILE}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ codex: codexCache.value, antigravity: agyCache.value }, null, 2),
      "utf8",
    );
    fs.renameSync(tmp, CACHE_FILE);
  } catch {}
}

function clamp01(n) {
  return Math.max(0, Math.min(1, n));
}

function formatWindowLabel(mins) {
  const m = Number(mins || 0);
  if (m === 10080) return "周";
  if (m > 0 && m % 60 === 0) return `${m / 60} 小时`;
  if (m > 0) return `${m} 分钟`;
  return "窗口";
}

function formatResetShort(ms) {
  if (!ms || !Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}/${dd} ${hh}:${mi}`;
}

/**
 * Normalize Codex rate-limits payload from EITHER:
 *  - live `codex app-server` `account/rateLimits/read` (camelCase: `usedPercent`, `windowDurationMins`, `resetsAt`)
 *  - local rollout JSONL `event_msg.payload.rate_limits` (snake_case: `used_percent`, `window_minutes`, `resets_at`)
 */
export function parseCodexRateLimits(rl, { source = "rollout", nowMs = Date.now() } = {}) {
  if (!rl || typeof rl !== "object") return null;
  const windows = [];
  for (const key of ["primary", "secondary"]) {
    const w = rl[key];
    if (!w || typeof w !== "object") continue;
    const usedPct =
      typeof w.usedPercent === "number"
        ? w.usedPercent
        : typeof w.used_percent === "number"
          ? w.used_percent
          : null;
    if (usedPct === null) continue;
    const mins = Number(w.windowDurationMins ?? w.window_minutes ?? 0);
    const resetsRaw = w.resetsAt ?? w.resets_at;
    const resetAtMs =
      typeof resetsRaw === "number"
        ? resetsRaw > 1e12
          ? resetsRaw
          : resetsRaw * 1000
        : null;
    const expired = Boolean(resetAtMs && resetAtMs <= nowMs);
    const fraction = expired ? null : clamp01(1 - usedPct / 100);
    const percent = fraction === null ? null : Math.round(fraction * 100);
    windows.push({
      id: key,
      label: formatWindowLabel(mins),
      windowMinutes: mins,
      fraction,
      percent,
      resetAtMs,
      expired,
    });
  }

  const primary = windows[0] || null;
  const summaryParts = windows.map((w) =>
    w.expired
      ? `${w.label}额度快照已过期`
      : `${w.label}剩余 ${w.percent}%${w.resetAtMs ? ` · ${formatResetShort(w.resetAtMs)} 重置` : ""}`,
  );

  return {
    available: Boolean(primary && !primary.expired && primary.fraction !== null),
    fraction: primary?.fraction ?? null,
    percent: primary?.percent ?? null,
    resetAtMs: primary?.resetAtMs ?? null,
    expired: Boolean(primary?.expired),
    windows,
    source,
    summary: summaryParts.join(" / ") || "等待 Codex 额度快照",
    checkedAtMs: nowMs,
  };
}

/**
 * Real-time zero-token Codex quota query via official `codex app-server`
 * `account/rateLimits/read` RPC. Always reflects current account & quota resets
 * even when no recent Codex turn has written a rollout file.
 */
function queryCodexRateLimitsLive(timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(CODEX_BIN, ["app-server", "--listen", "stdio://"], {
        env: { ...buildAgyProxyEnv(), CODEX_CLI_DISABLE_AUTO_UPDATE: "true" },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      reject(err);
      return;
    }

    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill("SIGTERM"); } catch {}
      if (err) reject(err);
      else resolve(val);
    };

    const timer = setTimeout(() => finish(new Error("codex app-server rateLimits timeout")), timeoutMs);
    child.on("error", (err) => finish(err));
    child.on("exit", (code) => {
      if (!settled) finish(new Error(`codex app-server exited (${code})`));
    });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.id === 1) {
        if (msg.error) return finish(new Error(msg.error.message || "initialize failed"));
        try {
          child.stdin.write(
            JSON.stringify({ jsonrpc: "2.0", id: 2, method: "account/rateLimits/read", params: {} }) + "\n",
          );
        } catch (err) {
          finish(err);
        }
      } else if (msg.id === 2) {
        if (msg.error) return finish(new Error(msg.error.message || "rateLimits read failed"));
        const raw = msg.result?.rateLimitsByLimitId?.codex || msg.result?.rateLimits || null;
        if (!raw) return finish(new Error("codex app-server 未返回 rateLimits"));
        finish(null, raw);
      }
    });

    try {
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { clientInfo: { name: "agent-bridge-quota", version: "0.5.0" } },
        }) + "\n",
      );
    } catch (err) {
      finish(err);
    }
  });
}

export async function refreshCodexQuota({ force = false } = {}) {
  loadDiskCache();
  const now = Date.now();
  if (!force && codexCache.value && codexCache.liveAt > 0 && now - codexCache.liveAt < CODEX_MIN_GAP_MS) {
    return codexCache.value;
  }
  if (codexInFlight) return codexInFlight;

  codexInFlight = (async () => {
    try {
      const raw = await queryCodexRateLimitsLive();
      const parsed = parseCodexRateLimits(raw, { source: "live", nowMs: Date.now() });
      if (parsed) {
        codexCache = { at: parsed.checkedAtMs, liveAt: parsed.checkedAtMs, value: parsed };
        saveDiskCache();
        return parsed;
      }
    } catch {
      // Fall back cleanly to local rollout read when offline or CLI unavailable
    } finally {
      codexInFlight = null;
    }
    return readCodexQuota({ force });
  })();

  return codexInFlight;
}

/**
 * Pure local read of Codex quota from `~/.codex/state_5.sqlite` -> recent rollout JSONL
 * `event_msg.payload.rate_limits` (zero network, zero tokens, < 2ms).
 * Used as instant cold-start fallback when a fresh live RPC snapshot isn't cached yet.
 */
export function readCodexQuota({ force = false } = {}) {
  loadDiskCache();
  const now = Date.now();
  // Prefer a fresh live snapshot over stale rollout files!
  if (!force && codexCache.value && codexCache.liveAt > 0 && now - codexCache.liveAt < CODEX_LIVE_TTL_MS) {
    return codexCache.value;
  }
  if (!force && codexCache.value && now - codexCache.at < CODEX_TTL_MS) {
    return codexCache.value;
  }

  const dbPath = path.join(CODEX_HOME, "state_5.sqlite");
  if (!fs.existsSync(dbPath)) {
    const empty = {
      available: false,
      fraction: null,
      percent: null,
      resetAtMs: null,
      windows: [],
      summary: "未找到本机 Codex 数据库",
      checkedAtMs: now,
    };
    codexCache = { at: now, value: empty };
    return empty;
  }

  let db;
  let bestStamp = "";
  let bestRateLimits = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT rollout_path FROM threads WHERE rollout_path IS NOT NULL AND rollout_path <> '' ORDER BY updated_at DESC LIMIT 12",
      )
      .all();

    for (const r of rows) {
      const p = r.rollout_path;
      if (!p || !fs.existsSync(p)) continue;
      try {
        const stat = fs.statSync(p);
        const readSize = Math.min(stat.size, 512 * 1024);
        const fd = fs.openSync(p, "r");
        const buf = Buffer.alloc(readSize);
        fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
        fs.closeSync(fd);
        const lines = buf.toString("utf8").split("\n");
        for (let i = lines.length - 1; i >= 0; i--) {
          const line = lines[i];
          if (!line || !line.includes('"rate_limits"')) continue;
          try {
            const ev = JSON.parse(line);
            const rl = ev?.payload?.rate_limits;
            if (!rl || (rl.limit_id && rl.limit_id !== "codex")) continue;
            const stamp = String(ev.timestamp || "");
            if (!bestRateLimits || stamp > bestStamp) {
              bestStamp = stamp;
              bestRateLimits = rl;
            }
            break;
          } catch {}
        }
      } catch {}
    }
  } catch {
    // Keep previous cache on transient SQLite lock
    if (codexCache.value) return codexCache.value;
  } finally {
    try {
      db?.close();
    } catch {}
  }

  if (!bestRateLimits) {
    const fallback = {
      available: false,
      fraction: null,
      percent: null,
      resetAtMs: null,
      windows: [],
      summary: "等待 Codex 额度快照",
      checkedAtMs: now,
    };
    codexCache = { at: now, value: fallback };
    return fallback;
  }

  const result = parseCodexRateLimits(bestRateLimits, { source: "rollout", nowMs: now });
  codexCache = { at: now, liveAt: 0, value: result };
  saveDiskCache();
  return result;
}

export function parseAgyUsagePayload(parsed, nowMs = Date.now()) {
  const groups = parsed?.command?.data?.groups || [];
  const windows = [];

  for (const g of groups) {
    const groupName = String(g?.name || "");
    for (const b of g?.buckets || []) {
      // Disabled buckets (e.g. 5h window suspended after weekly limit exhausted)
      // carry a placeholder remaining_fraction: 1 and must be ignored.
      if (b?.disabled === true) continue;
      const id = String(b?.id || "");
      if (!id) continue;
      const resetAtMs = b?.reset_time ? Date.parse(b.reset_time) : null;
      const validReset = resetAtMs && Number.isFinite(resetAtMs) ? resetAtMs : null;
      const expired = Boolean(validReset && validReset <= nowMs);
      const rawFrac =
        typeof b?.remaining_fraction === "number" ? clamp01(b.remaining_fraction) : null;
      const fraction = expired ? null : rawFrac;
      const percent = fraction === null ? null : Math.round(fraction * 100);
      windows.push({
        id,
        group: groupName,
        window: String(b?.window || ""),
        label:
          id === "gemini-weekly"
            ? "Gemini 周"
            : id === "gemini-5h"
              ? "Gemini 5h"
              : id === "3p-weekly"
                ? "Claude/GPT 周"
                : id === "3p-5h"
                  ? "Claude/GPT 5h"
                  : String(b?.name || id),
        fraction,
        percent,
        resetAtMs: validReset,
        expired,
      });
    }
  }

  const weekly = windows.find((w) => w.id === "gemini-weekly") || windows[0] || null;
  const fiveH = windows.find((w) => w.id === "gemini-5h") || null;
  // Show weekly by default, unless 5h is critically lower (< 30%)
  const headline =
    fiveH &&
    fiveH.fraction !== null &&
    fiveH.fraction < 0.3 &&
    (weekly?.fraction === null || fiveH.fraction < (weekly?.fraction ?? 1))
      ? fiveH
      : weekly;

  const summaryParts = [weekly, fiveH]
    .filter(Boolean)
    .map((w) =>
      w.expired
        ? `${w.label}等待新周期`
        : `${w.label}剩余 ${w.percent}%${w.resetAtMs ? ` · ${formatResetShort(w.resetAtMs)} 重置` : ""}`,
    );

  return {
    available: Boolean(headline && headline.fraction !== null),
    fraction: headline?.fraction ?? null,
    percent: headline?.percent ?? null,
    resetAtMs: headline?.resetAtMs ?? null,
    headlineWindow: headline?.id || "gemini-weekly",
    expired: Boolean(headline?.expired),
    windows,
    summary: summaryParts.join(" / ") || "暂无 Gemini 额度信息",
    checkedAtMs: nowMs,
  };
}

/**
 * Official zero-token Antigravity quota query via `agy usage --json`.
 * Returns structured weekly & 5-hour remaining fractions and reset timestamps.
 */
export async function refreshAgyQuota({ force = false } = {}) {
  loadDiskCache();
  const now = Date.now();
  if (!force && agyCache.value && now - agyCache.at < AGY_MIN_GAP_MS) {
    return agyCache.value;
  }
  if (agyInFlight) return agyInFlight;

  const agyBin = findAgyBinary();
  if (!agyBin) {
    const empty = {
      available: false,
      fraction: null,
      percent: null,
      resetAtMs: null,
      windows: [],
      summary: "未找到 agy CLI",
      checkedAtMs: now,
    };
    agyCache = { at: now, value: empty };
    return empty;
  }

  agyInFlight = (async () => {
    try {
      const { stdout } = await execFileAsync(agyBin, ["usage", "--json"], {
        env: { ...buildAgyProxyEnv(), AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
        timeout: 20000,
        maxBuffer: 1024 * 1024,
      });
      const raw = String(stdout || "").trim();
      const jsonStart = raw.indexOf("{");
      if (jsonStart < 0) throw new Error("agy usage 未返回 JSON");
      const parsed = JSON.parse(raw.slice(jsonStart));
      const result = parseAgyUsagePayload(parsed, Date.now());
      agyCache = { at: result.checkedAtMs, value: result };
      saveDiskCache();
      return result;
    } catch (err) {
      if (agyCache.value) {
        return {
          ...agyCache.value,
          error: err?.message || "刷新失败",
        };
      }
      return {
        available: false,
        fraction: null,
        percent: null,
        resetAtMs: null,
        windows: [],
        summary: "暂未读取到 Agy 额度",
        error: err?.message || String(err),
        checkedAtMs: Date.now(),
      };
    } finally {
      agyInFlight = null;
    }
  })();

  return agyInFlight;
}

/**
 * Fast synchronous quota snapshot for `/api/state` and SSE pushes.
 * Codex reads on-demand with 30s cache; Agy returns cached snapshot and triggers
 * an async background refresh only when stale (> 10min).
 */
export function getQuotaSnapshot({ allowBackgroundAgyRefresh = false, onAgyUpdated } = {}) {
  loadDiskCache();
  const codex = readCodexQuota();
  const now = Date.now();
  const codexLiveStale = !codexCache.liveAt || now - codexCache.liveAt > CODEX_LIVE_TTL_MS;
  if (allowBackgroundAgyRefresh && codexLiveStale && !codexInFlight) {
    refreshCodexQuota()
      .then(() => onAgyUpdated?.())
      .catch(() => {});
  }
  const agyStale = !agyCache.value || now - agyCache.at > AGY_TTL_MS;
  if (allowBackgroundAgyRefresh && agyStale && !agyInFlight && findAgyBinary()) {
    refreshAgyQuota()
      .then(() => onAgyUpdated?.())
      .catch(() => {});
  }
  const antigravity = agyCache.value || {
    available: false,
    fraction: null,
    percent: null,
    resetAtMs: null,
    windows: [],
    summary: "读取中…",
    checkedAtMs: null,
  };
  return {
    codex,
    antigravity,
    updatedAtMs: Math.max(codex.checkedAtMs || 0, antigravity.checkedAtMs || 0),
  };
}

export async function refreshAllQuotas() {
  const [codex, antigravity] = await Promise.all([
    refreshCodexQuota({ force: true }),
    refreshAgyQuota({ force: true }),
  ]);
  return {
    codex,
    antigravity,
    updatedAtMs: Date.now(),
  };
}
