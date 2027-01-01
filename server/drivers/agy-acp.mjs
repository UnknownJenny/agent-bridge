import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import {
  updateAgyCatalogFromConfigOptions,
  updateAgySlashCommands,
} from "../model-catalog.mjs";
import { recordAgyHandshake } from "../agy-runtime.mjs";

export const IDLE_TIMEOUT_MS = Number(process.env.AGENT_BRIDGE_IDLE_TIMEOUT_MS || 10 * 60 * 1000);
export const WATCHDOG_TICK_MS = Math.min(5000, Math.max(100, Math.floor(IDLE_TIMEOUT_MS / 3)));

// Isolated Antigravity data folder: keeps `agy acp` from taking over the user's own conversations.
export const AGY_APP_DATA_DIR = "antigravity-agent-bridge";

/**
 * Build child-process env for `agy`, automatically inheriting macOS system proxy
 * settings (`scutil --proxy`) when no proxy env vars are explicitly set.
 */
export function buildAgyProxyEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  const hasExplicitProxy = Boolean(
    env.HTTPS_PROXY || env.https_proxy ||
    env.HTTP_PROXY || env.http_proxy ||
    env.ALL_PROXY || env.all_proxy
  );
  if (hasExplicitProxy || process.platform !== "darwin") {
    return env;
  }
  try {
    const out = execFileSync("/usr/sbin/scutil", ["--proxy"], {
      encoding: "utf8",
      timeout: 1500,
    });
    const getVal = (key) => {
      const m = out.match(new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, "m"));
      return m ? m[1].trim() : "";
    };
    const httpEnabled = getVal("HTTPEnable") === "1";
    const httpHost = getVal("HTTPProxy");
    const httpPort = getVal("HTTPPort");
    const httpsEnabled = getVal("HTTPSEnable") === "1";
    const httpsHost = getVal("HTTPSProxy");
    const httpsPort = getVal("HTTPSPort");
    const socksEnabled = getVal("SOCKSEnable") === "1";
    const socksHost = getVal("SOCKSProxy");
    const socksPort = getVal("SOCKSPort");

    if (httpEnabled && httpHost && httpPort) {
      env.HTTP_PROXY = `http://${httpHost}:${httpPort}`;
      env.http_proxy = env.HTTP_PROXY;
    }
    if (httpsEnabled && httpsHost && httpsPort) {
      env.HTTPS_PROXY = `http://${httpsHost}:${httpsPort}`;
      env.https_proxy = env.HTTPS_PROXY;
    }
    if (!env.HTTP_PROXY && !env.HTTPS_PROXY && socksEnabled && socksHost && socksPort) {
      env.ALL_PROXY = `socks5://${socksHost}:${socksPort}`;
      env.all_proxy = env.ALL_PROXY;
    }

    const exceptionsMatch = out.match(/ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/);
    const noProxySet = new Set(["localhost", "127.0.0.1"]);
    if (exceptionsMatch) {
      for (const line of exceptionsMatch[1].split("\n")) {
        const item = line.match(/^\s*\d+\s*:\s*(.+)$/)?.[1]?.trim();
        if (item && item !== "<local>") noProxySet.add(item);
      }
    }
    if (env.HTTP_PROXY || env.HTTPS_PROXY || env.ALL_PROXY) {
      const noProxy = Array.from(noProxySet).join(",");
      env.NO_PROXY = env.NO_PROXY || noProxy;
      env.no_proxy = env.no_proxy || env.NO_PROXY;
    }
  } catch {}
  return env;
}

/**
 * Read the true single-call context window occupancy from `agy acp`'s `transcript.jsonl`.
 */
export function readLatestAgyAcpContextUsage(sessionId, appDataDir = AGY_APP_DATA_DIR) {
  if (!sessionId) return null;
  const p = path.join(
    os.homedir(),
    ".gemini",
    appDataDir || AGY_APP_DATA_DIR,
    "brain",
    sessionId,
    ".system_generated",
    "logs",
    "transcript.jsonl",
  );
  if (!fs.existsSync(p)) return null;
  try {
    const stat = fs.statSync(p);
    const readSize = Math.min(stat.size, 64 * 1024);
    const fd = fs.openSync(p, "r");
    const buf = Buffer.alloc(readSize);
    fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
    fs.closeSync(fd);
    const lines = buf.toString("utf8").split("\n").filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const obj = JSON.parse(lines[i]);
        if (obj.type === "PLANNER_RESPONSE" && (obj.input_tokens || obj.cache_read_tokens)) {
          const input = Number(obj.input_tokens || 0);
          const cacheRead = Number(obj.cache_read_tokens || 0);
          const output = Number(obj.output_tokens || 0);
          return {
            used: input + cacheRead,
            inputTokens: input,
            cachedReadTokens: cacheRead,
            outputTokens: output,
            thoughtTokens: Number(obj.thought_tokens || 0),
          };
        }
      } catch {}
    }
  } catch {}
  return null;
}

export function findAgyBinary() {
  const candidates = [
    process.env.AGY_BIN,
    path.join(os.homedir(), ".local", "bin", "agy"),
    "/usr/local/bin/agy",
    "/opt/homebrew/bin/agy",
    path.join(os.homedir(), ".gemini", "antigravity", "bin", "agy"),
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {}
  }
  return null;
}

function pickPermissionOption(options, approve) {
  const list = Array.isArray(options) ? options : [];
  const text = (o) => `${o.kind || ""} ${o.optionId || ""} ${o.name || ""}`.toLowerCase();
  if (approve) {
    return (
      list.find((o) => /allow_once|allow/.test(text(o)) && !/always|reject|deny/.test(text(o))) ||
      list.find((o) => /allow/.test(text(o)))
    );
  }
  return list.find((o) => /reject|deny/.test(text(o)));
}

export function normalizeQuotes(rawQuotes) {
  if (!Array.isArray(rawQuotes)) return [];
  return rawQuotes
    .map((q) => {
      if (!q) return null;
      const text = String(typeof q === "string" ? q : q.text || "").trim();
      if (!text) return null;
      return {
        text: text.slice(0, 4000),
        source: typeof q === "object" && q.source ? String(q.source).trim().slice(0, 80) : "",
        sender: typeof q === "object" && q.sender ? String(q.sender).trim().slice(0, 32) : "",
        turnStep: typeof q === "object" && Number.isFinite(Number(q.turnStep)) ? Number(q.turnStep) : null,
      };
    })
    .filter(Boolean)
    .slice(0, 6);
}

export function formatQuotesForPrompt(rawQuotes) {
  const quotes = normalizeQuotes(rawQuotes);
  if (quotes.length === 0) return "";
  const blocks = quotes.map((q, i) => {
    const tag = q.source || (quotes.length > 1 ? `引用 #${i + 1}` : "引用原文");
    const body = q.text
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join("\n");
    return `【${tag}】\n${body}`;
  });
  return `[以下为人类本次精准引用的原文片段，请重点结合这些引用回应]\n${blocks.join("\n\n")}\n\n`;
}

export function upsertActivity(list, item) {
  if (!Array.isArray(list) || !item) return;
  const key = item.id || item.title;
  const idx = list.findIndex((x) => (x.id || x.title) === key);
  const entry = {
    id: item.id || `act_${list.length + 1}`,
    title: String(item.title || "工具调用").slice(0, 140),
    status: String(item.status || "running"),
    kind: String(item.kind || "tool"),
  };
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...entry };
  } else {
    list.push(entry);
    if (list.length > 30) list.splice(0, list.length - 30);
  }
}

const ACTIVE_ACP_CHILDREN = new Set();
let acpExitHookInstalled = false;

function signalProcessGroup(child, signal = "SIGTERM") {
  if (!child?.pid) return;
  if (process.platform === "win32") {
    try { child.kill(signal); } catch {}
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch (err) {
    if (err?.code === "ESRCH") return;
    try { child.kill(signal); } catch {}
  }
}

function cleanupActiveAcpChildrenOnExit() {
  for (const child of ACTIVE_ACP_CHILDREN) {
    if (child.exitCode === null && child.signalCode === null) {
      signalProcessGroup(child, "SIGTERM");
    }
  }
  ACTIVE_ACP_CHILDREN.clear();
}

function trackAcpChild(child) {
  ACTIVE_ACP_CHILDREN.add(child);
  if (!acpExitHookInstalled) {
    acpExitHookInstalled = true;
    process.once("exit", cleanupActiveAcpChildrenOnExit);
  }
}

function untrackAcpChild(child) {
  ACTIVE_ACP_CHILDREN.delete(child);
  if (ACTIVE_ACP_CHILDREN.size === 0 && acpExitHookInstalled) {
    acpExitHookInstalled = false;
    process.off("exit", cleanupActiveAcpChildrenOnExit);
  }
}

/**
 * Standard ACP (Agent Client Protocol) JSON-RPC 2.0 client over stdio, driving
 * `agy acp` across multiple turns (elicitation, mid-turn steering, 5 permission modes,
 * POSIX process-group cleanup).
 */
export class AgyAcpPeer {
  constructor({
    cwd,
    agyBin,
    appDataDir = AGY_APP_DATA_DIR,
    resumeSessionId,
    allowNewFallback = true,
    inRoom = true,
    skipPermissions = false,
    onChunk,
    onThought,
    onActivity,
    onPlan,
    onUsage,
    onConfigOptions,
    onStatus,
    onPermission,
    onElicitation,
    onExit,
  }) {
    this.cwd = cwd;
    this.agyBin = agyBin;
    this.appDataDir = appDataDir || AGY_APP_DATA_DIR;
    this.resumeSessionId = resumeSessionId || null;
    this.allowNewFallback = allowNewFallback !== false;
    this.inRoom = inRoom !== false;
    this.skipPermissions = Boolean(skipPermissions);
    this.onChunk = onChunk;
    this.onThought = onThought;
    this.onActivity = onActivity;
    this.onPlan = onPlan;
    this.onUsage = onUsage;
    this.onConfigOptions = onConfigOptions;
    this.onStatus = onStatus;
    this.onPermission = onPermission;
    this.onElicitation = onElicitation;
    this.onExit = onExit;
    this.proc = null;
    this.sessionId = null;
    this.resumed = false;
    this.initResult = null;
    this.nextId = 1;
    this.pending = new Map();
    this.ready = false;
    this.lastActivity = Date.now();
    this.startPromise = null;
    this.activePrompt = null;
    this.activeElicitations = new Map();
    this.appliedConfig = {
      model: null,
      effort: null,
      mode: this.skipPermissions ? "dangerously-skip-permissions" : null,
    };
  }

  get canSteer() {
    return Boolean(this.ready && this.activePrompt && !this.activePrompt.cancelled);
  }

  setTurnCallbacks({ onChunk, onThought, onActivity, onPlan, onUsage, onStatus, onElicitation } = {}) {
    if (onChunk !== undefined) this.onChunk = onChunk;
    if (onThought !== undefined) this.onThought = onThought;
    if (onActivity !== undefined) this.onActivity = onActivity;
    if (onPlan !== undefined) this.onPlan = onPlan;
    if (onUsage !== undefined) this.onUsage = onUsage;
    if (onStatus !== undefined) this.onStatus = onStatus;
    if (onElicitation !== undefined) this.onElicitation = onElicitation;
  }

  touch() {
    this.lastActivity = Date.now();
  }

  ensureStarted() {
    if (this.ready && this.proc && !this.proc.killed) return Promise.resolve();
    if (!this.startPromise) {
      this.startPromise = this.#start().finally(() => {
        this.startPromise = null;
      });
    }
    return this.startPromise;
  }

  async applyConfig({ model, effort, mode } = {}) {
    const cleanMode = typeof mode === "string" ? mode.trim() : "";
    const wantSkip = cleanMode === "dangerously-skip-permissions";
    if (cleanMode && wantSkip !== this.skipPermissions && !this.activePrompt) {
      const existingSid = this.sessionId || this.resumeSessionId;
      this.skipPermissions = wantSkip;
      if (this.ready || this.proc) {
        this.stop();
        if (existingSid) this.resumeSessionId = existingSid;
        this.appliedConfig = {
          model: null,
          effort: null,
          mode: wantSkip ? "dangerously-skip-permissions" : null,
        };
      }
    }

    await this.ensureStarted();
    const pairs = [
      ["model", model],
      ["thought_level", effort],
    ];
    for (const [configId, val] of pairs) {
      const clean = typeof val === "string" ? val.trim() : "";
      const key = configId === "thought_level" ? "effort" : configId;
      if (!clean || this.appliedConfig[key] === clean) continue;
      try {
        const res = await this.request(
          "session/set_config_option",
          { sessionId: this.sessionId, configId, value: clean },
          15000,
        );
        this.appliedConfig[key] = clean;
        if (res?.configOptions) {
          updateAgyCatalogFromConfigOptions(res.configOptions);
          this.onConfigOptions?.(res.configOptions);
        }
      } catch {}
    }

    if (cleanMode && !wantSkip && this.appliedConfig.mode !== cleanMode) {
      let applied = false;
      try {
        await this.request(
          "session/set_mode",
          { sessionId: this.sessionId, modeId: cleanMode },
          15000,
        );
        this.appliedConfig.mode = cleanMode;
        applied = true;
      } catch {}
      if (!applied) {
        try {
          const res = await this.request(
            "session/set_config_option",
            { sessionId: this.sessionId, configId: "mode", value: cleanMode },
            15000,
          );
          this.appliedConfig.mode = cleanMode;
          if (res?.configOptions) {
            updateAgyCatalogFromConfigOptions(res.configOptions);
            this.onConfigOptions?.(res.configOptions);
          }
        } catch {}
      }
    }
  }

  async #start() {
    const env = {
      ...buildAgyProxyEnv(),
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    };
    if (this.inRoom) env.AGENT_BRIDGE_IN_ROOM = "1";

    const args = [
      "acp",
      "--app-data-dir",
      this.appDataDir,
      "--process-per-session",
      "--disable-telemetry",
    ];
    if (this.skipPermissions) args.push("--dangerously-skip-permissions");

    const proc = spawn(this.agyBin, args, {
      cwd: this.cwd,
      env,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc = proc;
    trackAcpChild(proc);

    let stderrTail = "";
    proc.stderr.on("data", (d) => {
      stderrTail = (stderrTail + d.toString("utf8")).slice(-600);
    });
    proc.on("error", (err) => {
      untrackAcpChild(proc);
      this.#failAll(err);
    });
    proc.on("exit", (code) => {
      untrackAcpChild(proc);
      if (this.proc === proc) this.ready = false;
      this.#cancelActiveElicitations();
      this.#failAll(
        new Error(
          `agy acp 进程已退出 (code=${code})${stderrTail.trim() ? `：${stderrTail.trim().slice(-240)}` : ""}`,
        ),
      );
      this.onExit?.();
    });

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on("line", (line) => this.#onLine(line));

    this.initResult = await this.request(
      "initialize",
      {
        protocolVersion: 1,
        clientInfo: { name: "agent-bridge", version: "0.5.0" },
        clientCapabilities: { elicitation: { form: {} } },
      },
      60000,
    );
    try {
      recordAgyHandshake(this.initResult, this.agyBin);
    } catch {}

    if (this.resumeSessionId) {
      try {
        const resumedRes = await this.request(
          "session/resume",
          { sessionId: this.resumeSessionId, cwd: this.cwd, mcpServers: [] },
          60000,
        );
        this.sessionId = this.resumeSessionId;
        this.resumed = true;
        if (resumedRes?.configOptions) {
          updateAgyCatalogFromConfigOptions(resumedRes.configOptions);
          this.onConfigOptions?.(resumedRes.configOptions);
        }
      } catch (err) {
        if (!this.allowNewFallback) {
          throw new Error(
            `无法挂接原生 Antigravity 会话 (${this.resumeSessionId.slice(0, 8)}): ${err?.message || err}`,
          );
        }
        this.sessionId = null;
      }
    }
    if (!this.sessionId) {
      const created = await this.request("session/new", { cwd: this.cwd, mcpServers: [] }, 90000);
      this.sessionId = created?.sessionId;
      this.resumed = false;
      if (created?.configOptions) {
        updateAgyCatalogFromConfigOptions(created.configOptions);
        this.onConfigOptions?.(created.configOptions);
      }
    }
    if (!this.sessionId) throw new Error("agy acp session/new 未返回 sessionId");
    this.ready = true;
    this.touch();
  }

  #failAll(err) {
    for (const [, w] of this.pending.entries()) w.reject(err);
    this.pending.clear();
  }

  #onLine(line) {
    this.touch();
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id !== undefined && !msg.method) {
      const waiter = this.pending.get(msg.id);
      if (waiter) {
        this.pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else waiter.resolve(msg.result);
      }
      return;
    }
    if (msg.method === "session/update") {
      const upd = msg.params?.update;
      if (!upd) return;
      switch (upd.sessionUpdate) {
        case "agent_message_chunk": {
          const t = upd.content?.text || "";
          if (t) this.onChunk?.(t);
          break;
        }
        case "agent_thought_chunk": {
          const t = upd.content?.text || "";
          if (t) this.onThought?.(t);
          this.onStatus?.("正在深度思考…");
          break;
        }
        case "tool_call":
        case "tool_call_update": {
          const title = upd.title || upd.kind || upd.toolCallId || "工具调用";
          this.onActivity?.({
            id: upd.toolCallId || title,
            title,
            status: upd.status || "running",
            kind: upd.kind || "tool",
          });
          this.onStatus?.(`正在执行：${title}${upd.status ? ` (${upd.status})` : ""}`);
          break;
        }
        case "plan": {
          const rawEntries = Array.isArray(upd.entries) ? upd.entries : [];
          const normalized = rawEntries
            .map((e) => ({
              content: String(e?.content || e?.title || e?.text || "").trim(),
              status:
                e?.status === "completed" || e?.status === "done"
                  ? "completed"
                  : e?.status === "in_progress"
                    ? "in_progress"
                    : "pending",
              priority: e?.priority ? String(e.priority) : undefined,
            }))
            .filter((e) => e.content)
            .slice(0, 24);
          if (normalized.length > 0) this.onPlan?.(normalized);
          break;
        }
        case "usage_update": {
          const turnUsage = upd._meta?.antigravity?.turnUsage || {};
          this.onUsage?.({
            used: Number(upd.used || 0),
            size: Number(upd.size || 1048576),
            inputTokens: Number(turnUsage.inputTokens || 0),
            outputTokens: Number(turnUsage.outputTokens || 0),
            cachedReadTokens: Number(turnUsage.cachedReadTokens || 0),
            thoughtTokens: Number(turnUsage.thoughtTokens || 0),
          });
          break;
        }
        case "config_option_update": {
          if (Array.isArray(upd.configOptions)) {
            updateAgyCatalogFromConfigOptions(upd.configOptions);
            this.onConfigOptions?.(upd.configOptions);
          }
          break;
        }
        case "available_commands_update": {
          if (Array.isArray(upd.availableCommands)) {
            updateAgySlashCommands(upd.availableCommands);
          }
          break;
        }
        default:
          break;
      }
      return;
    }
    if (msg.method === "elicitation/create" && msg.id !== undefined) {
      const params = msg.params || {};
      const label = params.message || params.title || "需要你的选择";
      this.onStatus?.(`等待回答：${String(label).slice(0, 60)}`);
      const rpcId = msg.id;
      let settled = false;
      const respond = (payload) => {
        if (settled) return;
        settled = true;
        this.activeElicitations.delete(rpcId);
        try {
          this.#write({ jsonrpc: "2.0", id: rpcId, result: payload });
        } catch {}
      };
      this.activeElicitations.set(rpcId, () => respond({ action: "cancel" }));
      Promise.resolve(
        this.onElicitation ? this.onElicitation(params) : { action: "cancel" },
      )
        .then((answer) => {
          if (answer && typeof answer === "object" && answer.action) respond(answer);
          else respond({ action: "cancel" });
        })
        .catch(() => respond({ action: "cancel" }));
      return;
    }
    if (msg.method === "session/request_permission" && msg.id !== undefined) {
      const options = msg.params?.options;
      this.onStatus?.(`等待权限：${msg.params?.toolCall?.title || "工具调用"}`);
      Promise.resolve(this.onPermission ? this.onPermission(msg.params) : true)
        .then((approved) => {
          const opt = pickPermissionOption(options, Boolean(approved));
          this.#write({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              outcome: opt
                ? { outcome: "selected", optionId: opt.optionId }
                : { outcome: "cancelled" },
            },
          });
        })
        .catch(() => {
          this.#write({ jsonrpc: "2.0", id: msg.id, result: { outcome: { outcome: "cancelled" } } });
        });
    }
  }

  #write(obj) {
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable) {
      throw new Error("agy acp 未运行");
    }
    this.proc.stdin.write(JSON.stringify(obj) + "\n");
  }

  request(method, params, idleMs = IDLE_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const watchdog = setInterval(() => {
        if (Date.now() - this.lastActivity > idleMs) {
          clearInterval(watchdog);
          this.pending.delete(id);
          reject(new Error(`agy acp ${method} 超过 ${Math.round(idleMs / 60000)} 分钟无任何响应`));
        }
      }, WATCHDOG_TICK_MS);
      this.pending.set(id, {
        resolve: (v) => {
          clearInterval(watchdog);
          resolve(v);
        },
        reject: (e) => {
          clearInterval(watchdog);
          reject(e);
        },
      });
      try {
        this.touch();
        this.#write({ jsonrpc: "2.0", id, method, params });
      } catch (e) {
        clearInterval(watchdog);
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  #cancelActiveElicitations() {
    for (const cancelFn of this.activeElicitations.values()) {
      try { cancelFn(); } catch {}
    }
    this.activeElicitations.clear();
  }

  async steer(text) {
    if (!this.canSteer || !this.sessionId) {
      return { ok: false, reason: "no_active_turn" };
    }
    const clean = String(text || "").trim();
    if (!clean) return { ok: false, reason: "empty" };
    try {
      const steerPromise = this.request("session/prompt", {
        sessionId: this.sessionId,
        prompt: [{ type: "text", text: clean }],
      });
      this.activePrompt.steers.push(steerPromise);
      steerPromise.catch(() => {});
      return { ok: true, method: "acp-steer" };
    } catch (err) {
      return { ok: false, reason: err?.message || String(err) };
    }
  }

  async prompt(text) {
    await this.ensureStarted();
    let acc = "";
    const prev = this.onChunk;
    this.onChunk = (c) => {
      acc += c;
      prev?.(c);
    };
    const promptState = { cancelled: false, steers: [] };
    this.activePrompt = promptState;
    try {
      const res = await this.request("session/prompt", {
        sessionId: this.sessionId,
        prompt: [{ type: "text", text }],
      });
      if (promptState.steers.length > 0) {
        await Promise.allSettled(promptState.steers);
      }
      if (res?.usage) {
        this.onUsage?.({
          used: Number(res.usage.totalTokens || res.usage.inputTokens || 0),
          inputTokens: Number(res.usage.inputTokens || 0),
          outputTokens: Number(res.usage.outputTokens || 0),
          cachedReadTokens: Number(res.usage.cachedReadTokens || 0),
          thoughtTokens: Number(res.usage.thoughtTokens || 0),
        });
      }
      const final = acc.trim();
      const failure = final
        .split("\n")
        .reverse()
        .map((l) => l.trim().replace(/^⚠\s*/, ""))
        .find((l) => l.startsWith("agent executor error:"));
      if (failure) throw new Error(`Antigravity 模型调用失败：${failure.slice(21).trim()}`);
      if (res?.stopReason && res.stopReason !== "end_turn") {
        return `${final}${final ? "\n\n" : ""}（本轮因 ${res.stopReason} 提前结束）`.trim();
      }
      return final || "（Antigravity 本轮没有文字输出）";
    } finally {
      if (this.activePrompt === promptState) this.activePrompt = null;
      this.onChunk = prev;
    }
  }

  cancel() {
    if (this.activePrompt) this.activePrompt.cancelled = true;
    this.#cancelActiveElicitations();
    try {
      if (this.sessionId && this.ready) {
        this.#write({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: this.sessionId } });
      }
    } catch {}
  }

  stop() {
    if (this.activePrompt) this.activePrompt.cancelled = true;
    this.#cancelActiveElicitations();
    const proc = this.proc;
    this.proc = null;
    this.ready = false;
    if (proc) {
      untrackAcpChild(proc);
      signalProcessGroup(proc, "SIGTERM");
    }
  }
}
