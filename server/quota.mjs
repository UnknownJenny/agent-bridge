import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { buildAgyProxyEnv, findAgyBinary } from "./acp-room.mjs";

const execFileAsync = promisify(execFile);

const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const DATA_DIR =
  process.env.AGENT_BRIDGE_DATA_DIR || path.join(os.homedir(), ".agent-bridge");
const CACHE_FILE = path.join(DATA_DIR, "quota-cache.json");

const CODEX_TTL_MS = 30 * 1000;
const AGY_TTL_MS = Number(process.env.AGENT_BRIDGE_QUOTA_TTL_MS || 10 * 60 * 1000);
const AGY_MIN_GAP_MS = 60 * 1000;

let codexCache = { at: 0, value: null };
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
      codexCache = { at: Number(raw.codex.checkedAtMs || 0), value: raw.codex };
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
 * Pure local read of Codex quota from `~/.codex/state_5.sqlite` -> recent rollout JSONL
 * `event_msg.payload.rate_limits` (zero network, zero tokens, < 2ms).
 */
export function readCodexQuota({ force = false } = {}) {
  loadDiskCache();
  const now = Date.now();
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

  const windows = [];
  for (const key of ["primary", "secondary"]) {
    const w = bestRateLimits[key];
    if (!w || typeof w.used_percent !== "number") continue;
    const resetAtMs = typeof w.resets_at === "number" ? w.resets_at * 1000 : null;
    const expired = Boolean(resetAtMs && resetAtMs <= now);
    const fraction = expired ? null : clamp01(1 - w.used_percent / 100);
    const percent = fraction === null ? null : Math.round(fraction * 100);
    windows.push({
      id: key,
      label: formatWindowLabel(w.window_minutes),
      windowMinutes: Number(w.window_minutes || 0),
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

  const result = {
    available: Boolean(primary && !primary.expired && primary.fraction !== null),
    fraction: primary?.fraction ?? null,
    percent: primary?.percent ?? null,
    resetAtMs: primary?.resetAtMs ?? null,
    expired: Boolean(primary?.expired),
    windows,
    summary: summaryParts.join(" / ") || "等待 Codex 额度快照",
    checkedAtMs: now,
  };
  codexCache = { at: now, value: result };
  saveDiskCache();
  return result;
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
      const groups = parsed?.command?.data?.groups || [];
      const windows = [];

      for (const g of groups) {
        const groupName = String(g?.name || "");
        for (const b of g?.buckets || []) {
          const id = String(b?.id || "");
          if (!id) continue;
          const resetAtMs = b?.reset_time ? Date.parse(b.reset_time) : null;
          const validReset = resetAtMs && Number.isFinite(resetAtMs) ? resetAtMs : null;
          const expired = Boolean(validReset && validReset <= Date.now());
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

      const result = {
        available: Boolean(headline && headline.fraction !== null),
        fraction: headline?.fraction ?? null,
        percent: headline?.percent ?? null,
        resetAtMs: headline?.resetAtMs ?? null,
        headlineWindow: headline?.id || "gemini-weekly",
        expired: Boolean(headline?.expired),
        windows,
        summary: summaryParts.join(" / ") || "暂无 Gemini 额度信息",
        checkedAtMs: Date.now(),
      };
      agyCache = { at: Date.now(), value: result };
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
  const codex = readCodexQuota({ force: true });
  const antigravity = await refreshAgyQuota({ force: true });
  return {
    codex,
    antigravity,
    updatedAtMs: Date.now(),
  };
}
