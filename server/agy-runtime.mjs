import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DATA_DIR =
  process.env.AGENT_BRIDGE_DATA_DIR || path.join(os.homedir(), ".agent-bridge");
const STATE_PATH = path.join(DATA_DIR, "agy-runtime.json");
const CLI_UPDATER_STATUS_PATH = path.join(
  os.homedir(),
  ".gemini",
  "antigravity-cli",
  "updater",
  "update_status.json",
);

let cachedRuntime = null;
let loadedFromDisk = false;
let updatingPromise = null;

function safeEnsureDataDir() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch {}
}

function readPersistedState() {
  if (loadedFromDisk) return cachedRuntime;
  loadedFromDisk = true;
  try {
    if (fs.existsSync(STATE_PATH)) {
      cachedRuntime = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
    }
  } catch {
    cachedRuntime = null;
  }
  return cachedRuntime;
}

function writePersistedState(state) {
  cachedRuntime = state;
  loadedFromDisk = true;
  try {
    safeEnsureDataDir();
    const tmp = `${STATE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(tmp, STATE_PATH);
  } catch {}
}

function readUpdaterStatus() {
  try {
    if (!fs.existsSync(CLI_UPDATER_STATUS_PATH)) return null;
    const stat = fs.statSync(CLI_UPDATER_STATUS_PATH);
    const raw = JSON.parse(fs.readFileSync(CLI_UPDATER_STATUS_PATH, "utf8"));
    return {
      success: Boolean(raw?.success),
      message: String(raw?.message || "").trim(),
      updatedAtMs: stat.mtimeMs,
    };
  } catch {
    return null;
  }
}

export function extractAcpCapabilitySummary(initResult) {
  const caps = initResult?.agentCapabilities || initResult?.capabilities || {};
  const sessionCaps = caps.sessionCapabilities || caps.session_capabilities || caps.session || {};
  const promptCaps = caps.promptCapabilities || caps.prompt_capabilities || {};
  const mcpCaps = caps.mcpCapabilities || caps.mcp_capabilities || {};
  const agyMeta = caps._meta?.antigravity || {};

  const truthyKeys = (obj) =>
    Object.entries(obj && typeof obj === "object" ? obj : {})
      .filter(([, v]) => v !== false && v !== null && v !== undefined)
      .map(([k]) => k)
      .sort();

  return {
    protocolVersion: Number(initResult?.protocolVersion || 1),
    agentName: String(initResult?.agentInfo?.name || "Antigravity ACP Server"),
    agentVersion: String(initResult?.agentInfo?.version || "").trim(),
    loadSession: Boolean(caps.loadSession ?? caps.load_session),
    sessionCapabilities: truthyKeys(sessionCaps),
    promptCapabilities: truthyKeys(promptCaps),
    mcpCapabilities: truthyKeys(mcpCaps),
    antigravityMeta: truthyKeys(agyMeta),
  };
}

function flattenCapabilities(summary) {
  const set = new Set();
  if (!summary) return set;
  if (summary.loadSession) set.add("loadSession");
  for (const k of summary.sessionCapabilities || []) set.add(`session.${k}`);
  for (const k of summary.promptCapabilities || []) set.add(`prompt.${k}`);
  for (const k of summary.mcpCapabilities || []) set.add(`mcp.${k}`);
  for (const k of summary.antigravityMeta || []) set.add(`antigravity.${k}`);
  return set;
}

export function diffCapabilities(prevSummary, nextSummary) {
  if (!prevSummary) return [];
  const prevSet = flattenCapabilities(prevSummary);
  if (prevSet.size === 0) return [];
  const nextSet = flattenCapabilities(nextSummary);
  return [...nextSet].filter((k) => !prevSet.has(k)).sort();
}

function extractChangelogSummary(raw) {
  const lines = String(raw || "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd());
  const out = [];
  let versionHeaders = 0;
  for (const line of lines) {
    if (/^\d+\.\d+\.\d+[:\s]*$/.test(line.trim())) {
      versionHeaders += 1;
      if (versionHeaders > 1) break;
    }
    if (line.trim()) out.push(line);
    if (out.length >= 10) break;
  }
  return out.join("\n").slice(0, 1600);
}

/**
 * Record fresh `initialize` handshake metadata from any live `agy acp` process.
 * Automatically tracks version bumps and newly added ACP capabilities so users
 * and bridge code immediately notice when `agy` gains new features.
 */
export function recordAgyHandshake(initResult, agyBin = null) {
  const prev = readPersistedState();
  const summary = extractAcpCapabilitySummary(initResult);
  const version = summary.agentVersion || prev?.version || "";
  const prevVersion = prev?.version || "";
  const versionChanged = Boolean(prevVersion && version && prevVersion !== version);
  const newlyAdded = diffCapabilities(prev?.capabilities, summary);

  const next = {
    version,
    previousVersion: versionChanged ? prevVersion : prev?.previousVersion || null,
    versionChangedAtMs: versionChanged ? Date.now() : prev?.versionChangedAtMs || null,
    agyBin: agyBin || prev?.agyBin || null,
    protocolVersion: summary.protocolVersion,
    agentName: summary.agentName,
    capabilities: summary,
    addedCapabilities:
      newlyAdded.length > 0
        ? newlyAdded
        : versionChanged
          ? []
          : prev?.addedCapabilities || [],
    changelogHead: prev?.changelogHead || "",
    updaterStatus: readUpdaterStatus(),
    checkedAtMs: Date.now(),
  };

  writePersistedState(next);
  return next;
}

export function getAgyRuntimeInfo(agyBin = null) {
  const state = readPersistedState();
  const updaterStatus = readUpdaterStatus();
  if (!state) {
    return {
      version: null,
      previousVersion: null,
      versionChangedAtMs: null,
      agyBin: agyBin || null,
      protocolVersion: 1,
      agentName: "Antigravity ACP Server",
      capabilities: null,
      addedCapabilities: [],
      changelogHead: "",
      updaterStatus,
      updating: Boolean(updatingPromise),
      checkedAtMs: null,
    };
  }
  return {
    ...state,
    agyBin: agyBin || state.agyBin || null,
    updaterStatus,
    updating: Boolean(updatingPromise),
  };
}

/**
 * Lightweight, read-only probe of local `agy` CLI version, changelog head, and
 * `agy acp` `initialize` capabilities (creates NO sessions and touches NO user data).
 */
export async function probeAgyRuntime({
  agyBin,
  env = process.env,
  includeAcp = true,
  appDataDir = "antigravity-agent-bridge",
} = {}) {
  if (!agyBin) {
    return getAgyRuntimeInfo(null);
  }
  const prev = readPersistedState();
  let version = prev?.version || "";
  let changelogHead = prev?.changelogHead || "";

  try {
    const { stdout } = await execFileAsync(agyBin, ["--version"], {
      env,
      timeout: 8000,
    });
    const firstLine = String(stdout || "").trim().split(/\r?\n/)[0]?.trim() || "";
    if (firstLine) version = firstLine;
  } catch {}

  try {
    const { stdout } = await execFileAsync(agyBin, ["changelog"], {
      env,
      timeout: 8000,
      maxBuffer: 1024 * 1024,
    });
    const summary = extractChangelogSummary(stdout);
    if (summary) changelogHead = summary;
  } catch {}

  let initResult = null;
  if (includeAcp) {
    initResult = await new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          child.kill("SIGTERM");
        } catch {}
        resolve(val);
      };
      const child = spawn(
        agyBin,
        ["acp", "--process-per-session", "--disable-telemetry", "--app-data-dir", appDataDir],
        {
          cwd: os.tmpdir(),
          env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      const timer = setTimeout(() => finish(null), 12000);
      child.on("error", () => finish(null));
      child.stderr.on("data", () => {});
      const rl = readline.createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        try {
          const msg = JSON.parse(line);
          if (msg.id === 1 && msg.result) finish(msg.result);
          else if (msg.id === 1 && msg.error) finish(null);
        } catch {}
      });
      try {
        child.stdin.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: 1,
              clientInfo: { name: "agent-bridge-probe", version: "0.4.1" },
              clientCapabilities: {},
            },
          }) + "\n",
        );
      } catch {
        finish(null);
      }
    });
  }

  let next;
  if (initResult) {
    next = recordAgyHandshake(initResult, agyBin);
    if (version && !next.version) next.version = version;
    if (changelogHead) next.changelogHead = changelogHead;
    writePersistedState(next);
  } else {
    const prevVersion = prev?.version || "";
    const versionChanged = Boolean(prevVersion && version && prevVersion !== version);
    next = {
      version: version || prevVersion || null,
      previousVersion: versionChanged ? prevVersion : prev?.previousVersion || null,
      versionChangedAtMs: versionChanged ? Date.now() : prev?.versionChangedAtMs || null,
      agyBin,
      protocolVersion: prev?.protocolVersion || 1,
      agentName: prev?.agentName || "Antigravity ACP Server",
      capabilities: prev?.capabilities || null,
      addedCapabilities: versionChanged ? [] : prev?.addedCapabilities || [],
      changelogHead,
      updaterStatus: readUpdaterStatus(),
      checkedAtMs: Date.now(),
    };
    writePersistedState(next);
  }
  return getAgyRuntimeInfo(agyBin);
}

/**
 * Trigger `agy update` and immediately re-probe version + ACP capabilities so
 * Agent Bridge perceives new CLI improvements right away.
 */
export async function runAgyCliUpdate({ agyBin, env = process.env } = {}) {
  if (!agyBin) {
    return { ok: false, error: "未找到 agy CLI，请先安装" };
  }
  if (updatingPromise) {
    return updatingPromise;
  }

  const beforeVersion = getAgyRuntimeInfo(agyBin).version;
  updatingPromise = (async () => {
    try {
      const { stdout, stderr } = await execFileAsync(agyBin, ["update"], {
        env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "false" },
        timeout: 180000,
        maxBuffer: 2 * 1024 * 1024,
      });
      const output = `${stdout || ""}\n${stderr || ""}`.trim();
      const runtime = await probeAgyRuntime({ agyBin, env, includeAcp: true });
      const upgraded = Boolean(beforeVersion && runtime.version && beforeVersion !== runtime.version);
      return {
        ok: true,
        beforeVersion,
        afterVersion: runtime.version,
        upgraded,
        output: output.slice(0, 1200),
        runtime,
      };
    } catch (err) {
      const output = `${err?.stdout || ""}\n${err?.stderr || ""}`.trim();
      return {
        ok: false,
        beforeVersion,
        error: output.slice(0, 500) || err?.message || "agy update 执行失败",
        runtime: getAgyRuntimeInfo(agyBin),
      };
    } finally {
      updatingPromise = null;
    }
  })();

  return updatingPromise;
}
