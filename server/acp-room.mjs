import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import {
  getCodexContextWindow,
  updateAgyCatalogFromConfigOptions,
  updateAgySlashCommands,
} from "./model-catalog.mjs";
import {
  compactCodexThread,
  readLatestCodexContextUsage,
} from "./codex-driver.mjs";
import { getAgyRuntimeInfo, recordAgyHandshake } from "./agy-runtime.mjs";

const CODEX_BIN = process.env.CODEX_BIN || "codex";

// A turn is only considered dead after this long with NO output/event at all.
// (Long reasoning / long tool runs keep emitting events, so they are never cut.)
const IDLE_TIMEOUT_MS = Number(process.env.AGENT_BRIDGE_IDLE_TIMEOUT_MS || 10 * 60 * 1000);
const PEER_IDLE_SHUTDOWN_MS = 30 * 60 * 1000;
const WATCHDOG_TICK_MS = Math.min(5000, Math.max(100, Math.floor(IDLE_TIMEOUT_MS / 3)));
const SAVE_THROTTLE_MS = 1500;
const HARD_TURN_CAP = 50;

// Isolated Antigravity data folder: keeps `agy acp` from resuming/taking over the
// user's own conversations (known agy >= 1.5.17 behaviour, see Agent HUD docs).
const AGY_APP_DATA_DIR = "antigravity-agent-bridge";

/**
 * Build child-process env for `agy`, automatically inheriting macOS system proxy
 * settings (`scutil --proxy`) when no proxy env vars are explicitly set.
 * Needed because launchd-managed processes do not inherit shell proxy env vars
 * and the `agy` binary does not read macOS system proxy settings directly.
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
    // Only fall back to SOCKS5 ALL_PROXY when no HTTP/HTTPS proxy is enabled;
    // setting ALL_PROXY=socks5:// alongside HTTP/HTTPS can stall agy's transport.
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
  } catch {
    // Best-effort only; fall back to baseEnv if scutil fails.
  }
  return env;
}

/**
 * Read the true single-call context window occupancy from `agy acp`'s isolated
 * `transcript.jsonl` (latest `PLANNER_RESPONSE`).
 * `agy acp`'s `usage_update.used` sums all tool-call LLM requests in a turn
 * (cumulative billing total, which can easily exceed 1.0M), whereas the latest
 * `PLANNER_RESPONSE` (`input_tokens + cache_read_tokens`) reflects the actual
 * current context window usage.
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

const ROOM_DIRECTIVE =
  "[双端畅聊室系统提示：你正处于自动双向接力的畅聊室内。请把完整回复直接写在正文里，系统会自动转交给另一方；" +
  "本畅聊室内不要调用 agent-bridge 的 send_message / get_replies / read_session 工具。" +
  "若任务已完成、双方已达成共识或需要人类拍板，请在回复末尾单独一行写 [DONE]。]";

const AUTO_TITLE_DIRECTIVE =
  "\n[自动命名：本房间尚未命名，请在回复最末尾单独附一行 [TITLE: 6到16字简短中文主题]（若同时有 [DONE] 则写在 [DONE] 之前或之后均可），系统会自动提取为房间标题并隐藏该行。]";

function deriveFallbackRoomTitle(rawText) {
  let clean = String(rawText || "")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/^\s*@(?:codex|gemini|agy|antigravity|双端|both|all)\b[\s,，:：]*/i, "")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[，。！？、:：;；\-—·•\s]+/, "");
  if (!clean) return "";
  const chars = Array.from(clean);
  return chars.length > 24 ? `${chars.slice(0, 24).join("")}…` : clean;
}

function extractAutoTitle(replyText) {
  const src = String(replyText || "");
  let title = "";
  const cleaned = src
    .replace(/^[ \t]*\[TITLE[：:]\s*([^\r\n\]]+?)\s*\][ \t]*$/gim, (_, raw) => {
      if (!title) {
        const t = String(raw || "")
          .trim()
          .replace(/^["'「『《【]+|["'」』》】]+$/g, "")
          .replace(/\s+/g, " ")
          .trim();
        if (t) title = Array.from(t).slice(0, 32).join("");
      }
      return "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, cleanedText: cleaned };
}

const id6 = () => crypto.randomBytes(3).toString("hex");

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

/** Pick the permission option that matches the decision (never blindly options[0]). */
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

/**
 * Standard ACP (Agent Client Protocol) JSON-RPC 2.0 client over stdio, driving
 * `agy acp` across multiple turns. Verified against agy 1.5.32.
 */
export class AgyAcpPeer {
  constructor({
    cwd,
    agyBin,
    appDataDir = AGY_APP_DATA_DIR,
    resumeSessionId,
    allowNewFallback = true,
    inRoom = true,
    onChunk,
    onThought,
    onActivity,
    onUsage,
    onConfigOptions,
    onStatus,
    onPermission,
    onExit,
  }) {
    this.cwd = cwd;
    this.agyBin = agyBin;
    this.appDataDir = appDataDir || AGY_APP_DATA_DIR;
    this.resumeSessionId = resumeSessionId || null;
    this.allowNewFallback = allowNewFallback !== false;
    this.inRoom = inRoom !== false;
    this.onChunk = onChunk;
    this.onThought = onThought;
    this.onActivity = onActivity;
    this.onUsage = onUsage;
    this.onConfigOptions = onConfigOptions;
    this.onStatus = onStatus;
    this.onPermission = onPermission;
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
    this.appliedConfig = { model: null, effort: null, mode: null };
  }

  setTurnCallbacks({ onChunk, onThought, onActivity, onUsage, onStatus } = {}) {
    if (onChunk !== undefined) this.onChunk = onChunk;
    if (onThought !== undefined) this.onThought = onThought;
    if (onActivity !== undefined) this.onActivity = onActivity;
    if (onUsage !== undefined) this.onUsage = onUsage;
    if (onStatus !== undefined) this.onStatus = onStatus;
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
    await this.ensureStarted();
    const pairs = [
      ["model", model],
      ["thought_level", effort],
      ["mode", mode],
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
      } catch {
        // Ignore unsupported config option gracefully without breaking the turn
      }
    }
  }

  async #start() {
    const env = {
      ...buildAgyProxyEnv(),
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    };
    if (this.inRoom) env.AGENT_BRIDGE_IN_ROOM = "1";

    this.proc = spawn(
      this.agyBin,
      [
        "acp",
        "--app-data-dir",
        this.appDataDir,
        "--process-per-session",
        "--disable-telemetry",
      ],
      {
        cwd: this.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stderrTail = "";
    this.proc.stderr.on("data", (d) => {
      stderrTail = (stderrTail + d.toString("utf8")).slice(-600);
    });
    this.proc.on("error", (err) => this.#failAll(err));
    this.proc.on("exit", (code) => {
      this.ready = false;
      this.#failAll(new Error(`agy acp 进程已退出 (code=${code})${stderrTail.trim() ? `：${stderrTail.trim().slice(-240)}` : ""}`));
      this.onExit?.();
    });

    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on("line", (line) => this.#onLine(line));

    this.initResult = await this.request("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "agent-bridge", version: "0.4.1" },
      clientCapabilities: {},
    }, 60000);
    try {
      recordAgyHandshake(this.initResult, this.agyBin);
    } catch {}

    // Try to resume the previous session (keeps agy's own context across restarts).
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

  /** Request with an *idle* watchdog: only fails after `idleMs` with no activity at all. */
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

  async prompt(text) {
    await this.ensureStarted();
    let acc = "";
    const prev = this.onChunk;
    this.onChunk = (c) => {
      acc += c;
      prev?.(c);
    };
    try {
      const res = await this.request("session/prompt", {
        sessionId: this.sessionId,
        prompt: [{ type: "text", text }],
      });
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
      // agy reports model failures as normal end_turn text starting with "⚠ agent executor error:"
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
      this.onChunk = prev;
    }
  }

  cancel() {
    try {
      if (this.sessionId && this.ready) {
        this.#write({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: this.sessionId } });
      }
    } catch {}
  }

  stop() {
    try {
      this.proc?.kill("SIGTERM");
    } catch {}
    this.ready = false;
  }
}

/**
 * One Codex turn via `codex exec --json` (new thread) / `codex exec resume` (same thread).
 * The agent-bridge MCP is disabled for this run so it cannot double-dispatch inside a room.
 */
export function runCodexTurn({
  cwd,
  threadId,
  text,
  model = "",
  reasoningEffort = "",
  sandboxMode = "",
  onChunk,
  onThought,
  onActivity,
  onUsage,
  onStatus,
  onProcess,
}) {
  return new Promise((resolve, reject) => {
    const extra = ["-c", "mcp_servers.agent-bridge.enabled=false"];
    if (model && model.trim()) extra.push("--model", model.trim());
    if (reasoningEffort && reasoningEffort.trim()) {
      extra.push("-c", `model_reasoning_effort=${reasoningEffort.trim()}`);
    }
    const cleanMode = String(sandboxMode || "").trim();
    const isPlanMode = cleanMode === "plan";
    const resolvedSandbox = isPlanMode
      ? "read-only"
      : ["read-only", "workspace-write", "danger-full-access"].includes(cleanMode)
        ? cleanMode
        : "";
    if (resolvedSandbox) {
      extra.push("-c", `sandbox_mode=${resolvedSandbox}`);
    }
    const effectiveText = isPlanMode
      ? `[Plan 规划模式：当前为只读沙箱，请先充分调研并给出清晰、可执行的分步方案，不要修改任何文件。]\n\n${text}`
      : text;
    const args = threadId
      ? ["exec", "resume", "--skip-git-repo-check", "--json", ...extra, threadId, "-"]
      : ["exec", "--skip-git-repo-check", "--json", ...extra, "-C", cwd, "-"];

    const child = spawn(CODEX_BIN, args, {
      cwd,
      env: { ...process.env, AGENT_BRIDGE_IN_ROOM: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    onProcess?.(child);

    let resolvedThreadId = threadId || null;
    const messages = []; // every completed agent_message of this turn, in order
    const reasoningItems = new Map(); // id -> latest reasoning text
    let lastUsage = null;
    let failure = null;
    let lastNotice = "";
    let stderrBuf = "";
    let lastActivity = Date.now();
    let settled = false;

    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearInterval(watchdog);
      fn(val);
    };
    const watchdog = setInterval(() => {
      if (Date.now() - lastActivity > IDLE_TIMEOUT_MS) {
        try {
          child.kill("SIGTERM");
        } catch {}
        done(reject, new Error(`codex 超过 ${Math.round(IDLE_TIMEOUT_MS / 60000)} 分钟无任何输出，已中止`));
      }
    }, WATCHDOG_TICK_MS);

    child.stderr.on("data", (d) => {
      lastActivity = Date.now();
      stderrBuf = (stderrBuf + d.toString("utf8")).slice(-800);
    });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      lastActivity = Date.now();
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        return;
      }
      switch (obj.type) {
        case "thread.started":
          if (obj.thread_id) resolvedThreadId = obj.thread_id;
          break;
        case "turn.started":
          onStatus?.("Codex 正在思考…");
          break;
        case "turn.completed": {
          const u = obj.usage || {};
          const input = Number(u.input_tokens || 0);
          const cached = Number(u.cached_input_tokens || 0);
          const output = Number(u.output_tokens || 0);
          if (input || output || cached) {
            lastUsage = {
              used: input + output,
              size: getCodexContextWindow(model),
              inputTokens: input,
              cachedReadTokens: cached,
              outputTokens: output,
            };
            onUsage?.(lastUsage);
          }
          break;
        }
        case "turn.failed":
          failure = obj.error?.message || "Codex 本轮失败";
          break;
        case "error": {
          const msg = String(obj.message || "");
          if (/ignoring \d+ unrecognized/i.test(msg)) break;
          if (/^Reconnecting/i.test(msg)) {
            // Non-fatal retry notice: show as live status and remember for diagnostics.
            lastNotice = msg;
            onStatus?.(`Codex 正在连接模型：${msg}`);
          } else if (msg) {
            failure = msg;
          }
          break;
        }
        case "item.started":
        case "item.updated":
        case "item.completed": {
          const item = obj.item || {};
          const isDone = obj.type === "item.completed";
          if (item.type === "agent_message" && typeof item.text === "string") {
            if (isDone) {
              messages.push(item.text);
              onChunk?.(messages.join("\n\n"));
            } else {
              const combined = [...messages, item.text].join("\n\n");
              onChunk?.(combined);
            }
          } else if (item.type === "command_execution") {
            const cmd = String(item.command || "").slice(0, 80);
            onActivity?.({
              id: item.id || `cmd_${cmd}`,
              title: cmd ? `执行：${cmd}` : "执行命令",
              status: isDone ? (item.exit_code && item.exit_code !== 0 ? "failed" : "completed") : "running",
              kind: "command",
            });
            onStatus?.(`Codex 正在执行：${cmd}`);
          } else if (item.type === "file_change") {
            const changes = Array.isArray(item.changes)
              ? item.changes.map((c) => path.basename(c.path || "")).filter(Boolean).slice(0, 3).join(", ")
              : "";
            onActivity?.({
              id: item.id || "file_change",
              title: changes ? `修改文件：${changes}` : "修改文件",
              status: isDone ? "completed" : "running",
              kind: "file",
            });
            onStatus?.("Codex 正在修改文件…");
          } else if (item.type === "reasoning") {
            const rText = typeof item.text === "string"
              ? item.text
              : Array.isArray(item.summary)
                ? item.summary.map((s) => (typeof s === "string" ? s : s?.text || "")).filter(Boolean).join("\n")
                : "";
            if (rText) {
              reasoningItems.set(item.id || `r_${reasoningItems.size}`, rText);
              onThought?.(Array.from(reasoningItems.values()).join("\n\n"));
            }
            onStatus?.("Codex 正在思考…");
          } else if (item.type === "mcp_tool_call") {
            onActivity?.({
              id: item.id || `mcp_${item.tool || ""}`,
              title: `调用工具：${item.tool || ""}`,
              status: isDone ? "completed" : "running",
              kind: "tool",
            });
            onStatus?.(`Codex 正在调用工具：${item.tool || ""}`);
          }
          break;
        }
        default:
          break;
      }
    });

    child.on("error", (err) => done(reject, err));
    child.on("close", (code) => {
      const text = messages.join("\n\n").trim();
      if (failure && !text) {
        done(reject, new Error(`Codex 失败：${failure}`));
      } else if (code !== 0 && !text) {
        const hint = lastNotice
          ? `（最后提示：${lastNotice}。无头 codex 连不上模型后端，请在终端运行 npm run doctor 自检）`
          : stderrBuf.trim().slice(-300);
        done(reject, new Error(`codex 异常退出 (${code})：${hint}`));
      } else {
        done(resolve, {
          threadId: resolvedThreadId,
          text: text || "（Codex 本轮没有文字输出）",
          usage: lastUsage,
        });
      }
    });

    child.stdin.on("error", () => {});
    child.stdin.write(effectiveText);
    child.stdin.end();
  });
}

/**
 * Dual-agent Live Rooms: Antigravity (`agy acp`) <-> Codex (`codex exec resume`)
 * hold continuous, human-interruptible multi-turn conversations.
 */
export class RoomManager {
  constructor({ dataDir, onUpdate, onPermissionRequest }) {
    this.roomsDir = path.join(dataDir, "rooms");
    fs.mkdirSync(this.roomsDir, { recursive: true });
    this.onUpdate = onUpdate;
    this.onPermissionRequest = onPermissionRequest;
    this.rooms = new Map();
    this.runtimes = new Map(); // roomId -> { agyPeer, activeChild, stopRequested, interjections, idleTimer }
    this.lastSave = new Map();
    this.loadAll();
  }

  loadAll() {
    for (const file of fs.readdirSync(this.roomsDir)) {
      if (!file.endsWith(".json")) continue;
      try {
        const room = JSON.parse(fs.readFileSync(path.join(this.roomsDir, file), "utf8"));
        if (!room?.id) continue;
        // Crash/restart recovery: nothing can still be running or "typing".
        let interrupted = room.status === "running";
        let interruptedSpeaker = room.pendingResume?.speaker || null;
        for (const m of room.messages || []) {
          if (m.queued) {
            m.queued = false;
            interrupted = true;
          }
          if (m.streaming) {
            m.streaming = false;
            m.failed = true;
            m.interrupted = true;
            if (!interruptedSpeaker && (m.sender === "codex" || m.sender === "antigravity")) {
              interruptedSpeaker = m.sender;
            }
            if (!m.text || m.text === "思考中…" || m.text.startsWith("正在")) {
              m.text = "（服务重启，这一条没有产出；正在/可恢复由同一位继续）";
            } else {
              m.text += "\n\n（服务重启时被中断，以上为已收到的部分内容）";
            }
            interrupted = true;
          }
        }
        if (room.status === "running") room.status = "paused";
        if (interrupted) {
          room.needsContinue = true;
          if (interruptedSpeaker && !room.pendingResume) {
            room.pendingResume = { speaker: interruptedSpeaker, prompt: null, savedAtMs: Date.now() };
          }
        }
        // Recalibrate saved room usage to true single-call context window occupancy
        let usageFixed = false;
        if (room.agySessionId) {
          const realAgy = readLatestAgyAcpContextUsage(room.agySessionId);
          if (realAgy && realAgy.used > 0) {
            room.usage = room.usage || {};
            const prev = room.usage.antigravity || {};
            if (prev.used !== realAgy.used) {
              room.usage.antigravity = {
                ...prev,
                ...realAgy,
                size: prev.size || 1048576,
                updatedAtMs: prev.updatedAtMs || Date.now(),
              };
              usageFixed = true;
            }
          }
        }
        if (room.codexThreadId) {
          const realCdx = readLatestCodexContextUsage(room.codexThreadId);
          if (realCdx && realCdx.used > 0) {
            room.usage = room.usage || {};
            const prev = room.usage.codex || {};
            if (prev.used !== realCdx.used) {
              room.usage.codex = {
                ...prev,
                ...realCdx,
                size: realCdx.size || prev.size || getCodexContextWindow(room.codexModel),
                updatedAtMs: prev.updatedAtMs || Date.now(),
              };
              usageFixed = true;
            }
          }
        }
        this.rooms.set(room.id, room);
        if (usageFixed) this.save(room);
        // Seamless auto-resume: if a live turn with saved prompt was cut off by a restart,
        // automatically resume the SAME speaker after boot unless disabled.
        if (interrupted && room.pendingResume?.prompt && process.env.AGENT_BRIDGE_AUTO_RESUME !== "0") {
          const rid = room.id;
          setTimeout(() => {
            const cur = this.rooms.get(rid);
            if (!cur || cur.status !== "paused" || !cur.pendingResume?.prompt) return;
            const who = cur.pendingResume.speaker === "codex" ? "Codex" : "Antigravity";
            cur.messages.push({
              id: `rm_${id6()}`,
              sender: "system",
              text: `服务重启完成，已自动无痕恢复被中断的 ${who} 轮次。`,
              createdAtMs: Date.now(),
            });
            this.save(cur);
            this.continueRoom(rid).catch(() => {});
          }, 1500).unref();
        }
      } catch {}
    }
  }

  save(room, { force = true } = {}) {
    if (!this.rooms.has(room.id)) return; // deleted meanwhile: never resurrect the file
    const now = Date.now();
    if (!force && now - (this.lastSave.get(room.id) || 0) < SAVE_THROTTLE_MS) return;
    this.lastSave.set(room.id, now);
    const target = path.join(this.roomsDir, `${room.id}.json`);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(room, null, 2), "utf8");
    fs.renameSync(tmp, target);
  }

  capabilities() {
    const agyBin = findAgyBinary();
    return {
      agyAvailable: Boolean(agyBin),
      agyBin: agyBin || null,
      agyRuntime: getAgyRuntimeInfo(agyBin),
      codexAvailable: true,
      installAgyCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    };
  }

  listRooms() {
    return Array.from(this.rooms.values()).sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
  }

  getRoom(id) {
    return this.rooms.get(id) || null;
  }

  createRoom({
    title = "",
    cwd = process.cwd(),
    maxTurns = 30,
    firstSpeaker = "antigravity",
    modeName = "自由对话",
    modeInstructions = "",
    initialPrompt = "",
  }) {
    const id = `room_${crypto.randomBytes(4).toString("hex")}`;
    const explicitTitle = String(title || "").trim();
    const fallbackTitle = deriveFallbackRoomTitle(initialPrompt);
    const room = {
      id,
      title: explicitTitle || fallbackTitle || "新畅聊室",
      autoTitle: !explicitTitle,
      cwd,
      project: cwd ? path.basename(cwd) : "未归类项目",
      maxTurns: Math.min(HARD_TURN_CAP, Math.max(1, Number(maxTurns || 30))),
      firstSpeaker: firstSpeaker === "codex" ? "codex" : "antigravity",
      modeName,
      modeInstructions,
      status: "idle", // idle | running | paused | completed | error
      error: null,
      needsContinue: false,
      codexThreadId: null,
      agySessionId: null,
      turnCount: 0,
      messages: [],
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    };
    this.rooms.set(id, room);
    this.save(room);
    this.onUpdate?.("room_created");
    if (initialPrompt && initialPrompt.trim()) {
      this.startConversation(id, initialPrompt.trim()).catch(() => {});
    }
    return room;
  }

  interject(id, userText, { quotes = [] } = {}) {
    const room = this.rooms.get(id);
    if (!room) throw new Error("Room not found");
    const rt = this.runtimes.get(id);
    if (!rt || room.status !== "running") return null;
    const cleanQuotes = normalizeQuotes(quotes);
    const promptText = formatQuotesForPrompt(cleanQuotes) + userText;
    const msgId = `rm_${id6()}`;
    rt.interjections.push({ id: msgId, text: promptText });
    const msg = {
      id: msgId,
      sender: "user",
      target: "interject",
      text: userText,
      queued: true,
      createdAtMs: Date.now(),
    };
    if (cleanQuotes.length > 0) msg.quotes = cleanQuotes;
    room.messages.push(msg);
    room.updatedAtMs = Date.now();
    this.save(room);
    this.onUpdate?.("room_updated");
    return room;
  }

  recallMessage(id, msgId) {
    const room = this.rooms.get(id);
    if (!room) return null;
    const rt = this.runtimes.get(id);
    const inQueue = Boolean(
      rt &&
        Array.isArray(rt.interjections) &&
        rt.interjections.some((item) => typeof item !== "string" && item.id === msgId),
    );
    if (!inQueue) {
      return { ok: false, delivered: true };
    }
    rt.interjections = rt.interjections.filter((item) =>
      typeof item === "string" ? true : item.id !== msgId,
    );
    const idx = (room.messages || []).findIndex((m) => m.id === msgId);
    let removed = null;
    if (idx >= 0) {
      [removed] = room.messages.splice(idx, 1);
    }
    room.updatedAtMs = Date.now();
    this.save(room);
    this.onUpdate?.("room_updated");
    return { ok: true, room, removed };
  }

  stopRoom(id) {
    const room = this.rooms.get(id);
    if (!room) return null;
    room.pendingResume = null;
    const rt = this.runtimes.get(id);
    if (rt) {
      rt.stopRequested = true;
      try {
        rt.activeChild?.kill("SIGTERM");
      } catch {}
      rt.agyPeer?.cancel();
    }
    // If a loop is running it will finalize the state itself; otherwise mark paused now.
    if (!rt?.running) {
      room.status = "paused";
      room.updatedAtMs = Date.now();
      this.save(room);
    }
    this.onUpdate?.("room_stopped");
    return room;
  }

  deleteRoom(id) {
    const room = this.rooms.get(id);
    if (!room) return false;
    const rt = this.runtimes.get(id);
    if (rt) {
      rt.stopRequested = true;
      try {
        rt.activeChild?.kill("SIGTERM");
      } catch {}
      rt.agyPeer?.stop();
      clearTimeout(rt.idleTimer);
    }
    this.runtimes.delete(id);
    this.rooms.delete(id); // before unlink: save() refuses deleted rooms
    this.lastSave.delete(id);
    const src = path.join(this.roomsDir, `${id}.json`);
    try {
      if (fs.existsSync(src)) {
        const trashDir = path.join(this.roomsDir, ".trash");
        fs.mkdirSync(trashDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        fs.renameSync(src, path.join(trashDir, `${id}_${stamp}.json`));
      }
    } catch {}
    this.onUpdate?.("room_deleted");
    return true;
  }

  shutdown() {
    for (const [, rt] of this.runtimes.entries()) {
      try {
        rt.activeChild?.kill("SIGTERM");
      } catch {}
      rt.agyPeer?.stop();
      clearTimeout(rt.idleTimer);
    }
  }

  #runtime(id) {
    let rt = this.runtimes.get(id);
    if (!rt) {
      rt = { agyPeer: null, activeChild: null, stopRequested: false, interjections: [], running: false, idleTimer: null };
      this.runtimes.set(id, rt);
    }
    return rt;
  }

  renameRoom(id, title) {
    const room = this.rooms.get(id);
    if (!room) return null;
    const clean = String(title || "").trim().slice(0, 100);
    if (!clean) return room;
    room.title = clean;
    room.autoTitle = false;
    room.updatedAtMs = Date.now();
    this.save(room);
    this.onUpdate?.("room_updated");
    return room;
  }

  updateConfig(id, patch = {}) {
    const room = this.rooms.get(id);
    if (!room) return null;
    for (const k of ["agyModel", "agyEffort", "agyMode", "codexModel", "codexEffort", "codexMode"]) {
      if (typeof patch[k] === "string") {
        room[k] = patch[k].trim();
      }
    }
    room.updatedAtMs = Date.now();
    this.save(room);
    this.onUpdate?.("room_updated");
    return room;
  }

  /** Short recap of the room so far, used to re-seed an agent whose own session was lost. */
  #recap(room) {
    const lines = room.messages
      .filter((m) => m.sender !== "system" && !m.streaming)
      .slice(-8)
      .map((m) => {
        const who = m.sender === "user" ? "用户" : m.sender === "codex" ? "Codex" : "Antigravity";
        return `【${who}】${String(m.text).slice(0, 1200)}`;
      });
    return lines.length ? `\n\n[畅聊室此前对话摘要，供你恢复上下文]\n${lines.join("\n\n")}` : "";
  }

  /**
   * Collect room messages that happened since `speaker` last spoke (e.g. when the user
   * directly @mentioned the other agent for 1+ turns), so both agents always share
   * continuous group-chat memory.
   */
  #unseenRecap(room, speaker, excludeMsgId = null) {
    const msgs = room.messages || [];
    let lastIdx = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].sender === speaker && !msgs[i].streaming && !msgs[i].failed) {
        lastIdx = i;
        break;
      }
    }
    const missed = msgs
      .slice(lastIdx + 1)
      .filter(
        (m) =>
          m.id !== excludeMsgId &&
          m.sender !== "system" &&
          !m.streaming &&
          String(m.text || "").trim(),
      )
      .slice(-8);
    if (missed.length === 0) return "";
    const lines = missed.map((m) => {
      const who = m.sender === "user" ? "用户" : m.sender === "codex" ? "Codex" : "Antigravity";
      return `【${who}】${String(m.text).slice(0, 1200)}`;
    });
    return `[畅聊室期间新增对话，供你同步上下文]\n${lines.join("\n\n")}\n\n`;
  }

  /**
   * Parse inline `@Codex` / `@Gemini` / `@Agy` / `@Antigravity` / `@Both` mentions
   * in a room message so users can directly address a specific agent without switching dropdowns.
   */
  #parseDirectMention(userText, fallbackTarget = "both") {
    const raw = String(userText || "").trim();
    if (!raw) return { target: fallbackTarget, firstSpeaker: null };
    // Match leading @mention(s) or standalone @Agent tokens
    const leadingRe = /^(?:@(codex|gemini|agy|antigravity|both|all|双端)(?=$|[\s,，:：。.!！?？]))+/i;
    const tokenRe = /(?:^|[\s(（\[【])@(codex|gemini|agy|antigravity|both|all|双端)(?=$|[\s,，:：。.!！?？)）\]】])/gi;
    const tokens = [];
    const scanText = leadingRe.test(raw) ? raw : raw;
    let m;
    while ((m = tokenRe.exec(scanText)) !== null) {
      const k = m[1].toLowerCase();
      if (k === "codex") tokens.push("codex");
      else if (k === "gemini" || k === "agy" || k === "antigravity") tokens.push("antigravity");
      else tokens.push("both");
    }
    if (tokens.length === 0) return { target: fallbackTarget, firstSpeaker: null };
    const uniq = Array.from(new Set(tokens));
    if (uniq.includes("both") || (uniq.includes("codex") && uniq.includes("antigravity"))) {
      const first = tokens.find((t) => t === "codex" || t === "antigravity") || null;
      return { target: "both", firstSpeaker: first };
    }
    return { target: uniq[0], firstSpeaker: uniq[0] };
  }

  /** Continue relaying: resumes the exact interrupted speaker if a turn was cut off, otherwise hands off to the other agent. */
  continueRoom(id) {
    const room = this.rooms.get(id);
    if (!room) throw new Error("Room not found");
    if (room.pendingResume?.speaker) {
      const { speaker, prompt } = room.pendingResume;
      room.pendingResume = null;
      const resumePrompt = prompt
        ? `${prompt}\n\n[系统提示：上一轮因服务重启中断，请接着刚才的进度直接继续完成，无需重复已完成的工作。]`
        : `[系统提示：上一轮因服务重启中断，请基于畅聊室最新上下文继续完成你的回复。]${this.#recap(room)}`;
      return this.startConversation(id, resumePrompt, {
        target: speaker,
        silentUser: true,
        chain: true,
      });
    }
    const lastAgent = [...room.messages].reverse().find((m) => (m.sender === "codex" || m.sender === "antigravity") && !m.failed);
    if (!lastAgent) throw new Error("还没有可以接力的发言，请先输入一条消息");
    const next = lastAgent.sender === "codex" ? "antigravity" : "codex";
    const from = lastAgent.sender === "codex" ? "Codex" : "Antigravity";
    return this.startConversation(
      id,
      `[来自 ${from} 的回复]\n\n${lastAgent.text}\n\n请继续基于以上内容推进协作。`,
      { target: next, silentUser: true, chain: true },
    );
  }

  async compactRoom(id, { target = "both", note = "" } = {}) {
    const room = this.rooms.get(id);
    if (!room) throw new Error("Room not found");
    if (room.status === "running") {
      throw new Error("畅聊室正在运行中，请等本轮结束或先暂停后再压缩上下文");
    }

    const wantAgy = target === "antigravity" || target === "both";
    const wantCodex = target === "codex" || target === "both";
    const agyBin = findAgyBinary();

    const rt = this.#runtime(id);
    clearTimeout(rt.idleTimer);
    rt.stopRequested = false;
    rt.running = true;

    room.status = "running";
    room.error = null;
    const statusMsg = {
      id: `rm_${id6()}`,
      sender: "system",
      text: "正在压缩上下文…",
      createdAtMs: Date.now(),
    };
    room.messages.push(statusMsg);
    room.updatedAtMs = Date.now();
    this.save(room);
    this.onUpdate?.("room_updated");

    const results = [];
    const recordUsage = (who, u) => {
      if (!u) return;
      room.usage = room.usage || {};
      const model = who === "codex" ? room.codexModel : room.agyModel;
      const defaultSize = who === "codex" ? getCodexContextWindow(model) : 1048576;
      room.usage[who] = {
        used: Number(u.used || 0),
        size: Number(u.size || defaultSize),
        inputTokens: Number(u.inputTokens || 0),
        outputTokens: Number(u.outputTokens || 0),
        cachedReadTokens: Number(u.cachedReadTokens || 0),
        thoughtTokens: Number(u.thoughtTokens || 0),
        updatedAtMs: Date.now(),
      };
    };

    try {
      if (wantAgy) {
        if (!room.agySessionId && !rt.agyPeer) {
          results.push("Antigravity：尚未开启会话，无需压缩");
        } else if (!agyBin) {
          results.push("Antigravity：未找到 agy CLI");
        } else {
          try {
            statusMsg.text = "正在压缩 Antigravity 上下文…";
            this.onUpdate?.("room_stream");
            if (!rt.agyPeer) {
              rt.agyPeer = new AgyAcpPeer({
                cwd: room.cwd,
                agyBin,
                resumeSessionId: room.agySessionId,
                onPermission: (params) =>
                  this.onPermissionRequest ? this.onPermissionRequest({ room, params }) : true,
                onExit: () => {
                  if (rt.agyPeer && !rt.agyPeer.ready) rt.agyPeer = null;
                },
              });
            }
            const peer = rt.agyPeer;
            peer.setTurnCallbacks({
              onChunk: () => {},
              onThought: () => {},
              onActivity: () => {},
              onUsage: (u) => recordUsage("antigravity", u),
              onStatus: () => {},
            });
            await peer.ensureStarted();
            room.agySessionId = peer.sessionId;
            const cmd = note.trim() ? `/compact ${note.trim()}` : "/compact";
            await peer.prompt(cmd);
            results.push("Antigravity：上下文已压缩");
          } catch (err) {
            results.push(`Antigravity：压缩失败（${err?.message || err}）`);
          }
        }
      }

      if (wantCodex) {
        if (!room.codexThreadId) {
          results.push("Codex：尚未开启会话，无需压缩");
        } else {
          statusMsg.text = "正在压缩 Codex 上下文…";
          this.onUpdate?.("room_stream");
          const res = await compactCodexThread(room.codexThreadId, { cwd: room.cwd });
          if (res.ok) {
            if (res.usage) recordUsage("codex", res.usage);
            results.push("Codex：上下文已压缩");
          } else {
            results.push(`Codex：${res.error || "压缩失败"}`);
          }
        }
      }

      statusMsg.text = `上下文压缩完成：\n${results.map((r) => `- ${r}`).join("\n")}`;
      room.status = "completed";
    } finally {
      rt.running = false;
      clearTimeout(rt.idleTimer);
      rt.idleTimer = setTimeout(() => {
        rt.agyPeer?.stop();
        rt.agyPeer = null;
      }, PEER_IDLE_SHUTDOWN_MS);
      rt.idleTimer.unref?.();
      if (this.rooms.has(id)) {
        room.updatedAtMs = Date.now();
        this.save(room);
        this.onUpdate?.("room_updated");
      }
    }
    return { room, results };
  }

  async startConversation(
    id,
    userText,
    { extraTurns, target = "both", silentUser = false, chain = false, quotes = [] } = {},
  ) {
    const room = this.rooms.get(id);
    if (!room) throw new Error("Room not found");
    if (room.status === "running") throw new Error("畅聊室正在运行中，请先暂停或直接插话");

    // Native /compact slash command interception in Live Room
    const trimmedCmd = String(userText || "").trim();
    if (!silentUser && /^\/compact(?:\s+([\s\S]*))?$/i.test(trimmedCmd)) {
      const note = trimmedCmd.replace(/^\/compact\s*/i, "").trim();
      const { room: updatedRoom } = await this.compactRoom(id, { target, note });
      return updatedRoom;
    }

    const agyBin = findAgyBinary();
    const startTurn = room.turnCount;
    const parsedMention = !silentUser
      ? this.#parseDirectMention(userText, target)
      : { target, firstSpeaker: null };
    const effectiveTarget = parsedMention.target;
    const isSingle = (effectiveTarget === "antigravity" || effectiveTarget === "codex") && !chain;
    let budget = isSingle ? 1 : Math.min(HARD_TURN_CAP, Math.max(1, Number(extraTurns || room.maxTurns || 30)));

    const rt = this.#runtime(id);
    clearTimeout(rt.idleTimer);
    rt.stopRequested = false;
    rt.running = true;

    // Interjections typed right as the previous loop ended are not lost.
    const carriedRaw = rt.interjections.splice(0);
    const carriedIds = new Set(
      carriedRaw.map((x) => (typeof x === "string" ? null : x.id)).filter(Boolean),
    );
    for (const m of room.messages || []) {
      if (m.queued && carriedIds.has(m.id)) m.queued = false;
    }
    const carried = carriedRaw.map((x) => (typeof x === "string" ? x : x.text));
    const carriedBlock = carried.length ? `\n\n[人类插话]\n${carried.map((t) => `- ${t}`).join("\n")}` : "";

    const cleanQuotes = normalizeQuotes(quotes);
    let userMsgId = null;
    if (!silentUser) {
      userMsgId = `rm_${id6()}`;
      const userMsg = {
        id: userMsgId,
        sender: "user",
        target: effectiveTarget,
        text: userText,
        createdAtMs: Date.now(),
      };
      if (cleanQuotes.length > 0) userMsg.quotes = cleanQuotes;
      room.messages.push(userMsg);
      // Stage 1 (0ms): instantly give an untitled room a clean excerpt from the first user prompt
      if (room.autoTitle && (!room.title || room.title === "新畅聊室" || /^双[端向]畅聊室/.test(room.title))) {
        const instant = deriveFallbackRoomTitle(userText);
        if (instant) room.title = instant;
      }
    }
    room.status = "running";
    room.error = null;
    room.needsContinue = false;
    room.updatedAtMs = Date.now();
    this.save(room);
    this.onUpdate?.("room_updated");

    let currentSpeaker =
      effectiveTarget === "antigravity" || effectiveTarget === "codex"
        ? effectiveTarget
        : parsedMention.firstSpeaker
          ? parsedMention.firstSpeaker
          : room.turnCount === 0
            ? room.firstSpeaker
            : (() => {
                const last = [...room.messages].reverse().find((m) => m.sender === "codex" || m.sender === "antigravity");
                return last?.sender === "codex" ? "antigravity" : "codex";
              })();

    const modeBlock =
      room.modeInstructions && room.turnCount === 0 ? `\n\n[协作模式：${room.modeName}]\n${room.modeInstructions}` : "";
    const quotePrefix = formatQuotesForPrompt(cleanQuotes);
    const unseenPrefix = !silentUser ? this.#unseenRecap(room, currentSpeaker, userMsgId) : "";
    const isSlashCmd = /^\s*\/[a-z0-9_-]+(?:\s|$)/i.test(userText || "");
    const titleDirective = room.autoTitle && room.turnCount === 0 ? AUTO_TITLE_DIRECTIVE : "";
    let pendingInput = isSlashCmd
      ? `${userText.trim()}${quotePrefix ? `\n\n${quotePrefix.trim()}` : ""}${carriedBlock}${modeBlock}\n\n${ROOM_DIRECTIVE}${titleDirective}`
      : `${unseenPrefix}${quotePrefix}${userText}${carriedBlock}${modeBlock}\n\n${ROOM_DIRECTIVE}${titleDirective}`;
    let draft = null;

    try {
      for (let step = 0; step < budget; step++) {
        if (rt.stopRequested || !this.rooms.has(id)) break;

        if (currentSpeaker === "antigravity" && !agyBin) {
          room.messages.push({
            id: `rm_${id6()}`,
            sender: "system",
            text:
              "本机未检测到官方 `agy` CLI。请先安装并登录：\n```bash\ncurl -fsSL https://antigravity.google/cli/install.sh | bash\nagy\n```",
            createdAtMs: Date.now(),
          });
          room.status = "paused";
          return room;
        }

        draft = {
          id: `rm_${id6()}`,
          sender: currentSpeaker,
          text: "",
          thought: "",
          statusText:
            currentSpeaker === "codex"
              ? "Codex 正在思考与分析…"
              : "Antigravity 正在思考与分析…",
          activities: [],
          streaming: true,
          createdAtMs: Date.now(),
        };
        room.messages.push(draft);
        room.pendingResume = { speaker: currentSpeaker, prompt: pendingInput, savedAtMs: Date.now() };
        room.updatedAtMs = Date.now();
        this.save(room);
        this.onUpdate?.("room_stream");

        const placeholder = () =>
          !draft.text || draft.text === "思考中…" || /^(正在|Codex 正在|等待权限)/.test(draft.text);
        const setStatus = (line) => {
          draft.statusText = line;
          this.onUpdate?.("room_stream");
        };
        const recordUsage = (speakerKey, u) => {
          if (!u) return;
          if (!room.usage || typeof room.usage !== "object") room.usage = {};
          const prev = room.usage[speakerKey] || {};
          // Prefer true single-call context window occupancy over cumulative turn totals
          const realCtx =
            speakerKey === "antigravity"
              ? readLatestAgyAcpContextUsage(room.agySessionId)
              : speakerKey === "codex"
                ? readLatestCodexContextUsage(room.codexThreadId)
                : null;
          const merged = realCtx && realCtx.used > 0 ? { ...u, ...realCtx } : u;
          room.usage[speakerKey] = {
            ...prev,
            ...merged,
            size:
              merged.size ||
              prev.size ||
              (speakerKey === "codex" ? getCodexContextWindow(room.codexModel) : 1048576),
            updatedAtMs: Date.now(),
          };
          this.onUpdate?.("room_stream");
        };

        let replyText = "";
        if (currentSpeaker === "codex") {
          const invokeCodex = (tid) =>
            runCodexTurn({
              cwd: room.cwd,
              threadId: tid,
              model: room.codexModel || "",
              reasoningEffort: room.codexEffort || "",
              sandboxMode: room.codexMode || "",
              text: tid ? pendingInput : pendingInput + (room.turnCount > 0 ? this.#recap(room) : ""),
              onProcess: (c) => {
                rt.activeChild = c;
              },
              onStatus: setStatus,
              onThought: (fullThought) => {
                draft.thought = String(fullThought || "").slice(-12000);
                this.save(room, { force: false });
                this.onUpdate?.("room_stream");
              },
              onActivity: (act) => {
                upsertActivity(draft.activities, act);
                this.save(room, { force: false });
                this.onUpdate?.("room_stream");
              },
              onUsage: (u) => recordUsage("codex", u),
              onChunk: (partial) => {
                draft.text = partial;
                this.save(room, { force: false });
                this.onUpdate?.("room_stream");
              },
            });
          let res;
          try {
            res = await invokeCodex(room.codexThreadId);
          } catch (codexErr) {
            // Codex Desktop holds an exclusive writer lock on threads opened in the app.
            // If resuming hits a writer conflict, transparently start a fresh thread seeded with room recap.
            if (room.codexThreadId && !rt.stopRequested && /active writer|thread-store conflict|thread\/resume failed/i.test(codexErr?.message || "")) {
              room.codexThreadId = null;
              setStatus("Codex 原线程正被桌面端占用，已自动切新线程继续…");
              res = await invokeCodex(null);
            } else {
              throw codexErr;
            }
          }
          rt.activeChild = null;
          room.codexThreadId = res.threadId || room.codexThreadId;
          const realCdx = readLatestCodexContextUsage(room.codexThreadId);
          if (realCdx || res.usage) recordUsage("codex", realCdx || res.usage);
          replyText = res.text;
        } else {
          const freshPeer = !rt.agyPeer;
          if (freshPeer) {
            rt.agyPeer = new AgyAcpPeer({
              cwd: room.cwd,
              agyBin,
              resumeSessionId: room.agySessionId,
              onPermission: (params) => (this.onPermissionRequest ? this.onPermissionRequest({ room, params }) : true),
              onExit: () => {
                if (rt.agyPeer && !rt.agyPeer.ready) rt.agyPeer = null;
              },
            });
          }
          const peer = rt.agyPeer;
          // Bind callbacks fresh on EVERY turn so reused agyPeer always streams into the current draft!
          peer.setTurnCallbacks({
            onChunk: (chunk) => {
              if (placeholder()) draft.text = "";
              draft.text += chunk;
              this.save(room, { force: false });
              this.onUpdate?.("room_stream");
            },
            onThought: (chunk) => {
              draft.thought = ((draft.thought || "") + chunk).slice(-12000);
              this.save(room, { force: false });
              this.onUpdate?.("room_stream");
            },
            onActivity: (act) => {
              upsertActivity(draft.activities, act);
              this.save(room, { force: false });
              this.onUpdate?.("room_stream");
            },
            onUsage: (u) => recordUsage("antigravity", u),
            onStatus: setStatus,
          });
          await peer.ensureStarted();
          await peer.applyConfig({
            model: room.agyModel,
            effort: room.agyEffort,
            mode: room.agyMode,
          });
          room.agySessionId = peer.sessionId;
          // Fresh session that could not be resumed: re-seed with a recap so agy is not amnesiac.
          const needsRecap = freshPeer && !peer.resumed && room.turnCount > 0;
          replyText = await peer.prompt(needsRecap ? pendingInput + this.#recap(room) : pendingInput);
          const realAgy = readLatestAgyAcpContextUsage(room.agySessionId);
          if (realAgy && realAgy.used > 0) recordUsage("antigravity", realAgy);
        }

        // Stage 2: extract agent-refined [TITLE: ...] on Turn 1 and strip tag before showing/handing off
        if (room.autoTitle && room.turnCount === 0) {
          const { title: extractedTitle, cleanedText } = extractAutoTitle(replyText);
          if (extractedTitle) {
            room.title = extractedTitle;
          }
          if (cleanedText) {
            replyText = cleanedText;
          }
          room.autoTitle = false;
        }

        draft.text = replyText;
        draft.statusText = undefined;
        draft.streaming = false;
        room.pendingResume = null;
        room.turnCount += 1;
        room.updatedAtMs = Date.now();
        this.save(room);
        this.onUpdate?.("room_updated");

        if (rt.stopRequested) break;

        // ALWAYS honor queued live human interjections BEFORE stopping on [DONE] or single-agent mode!
        if (rt.interjections.length > 0) {
          const drained = rt.interjections.splice(0);
          const drainedIds = new Set(
            drained.map((x) => (typeof x === "string" ? null : x.id)).filter(Boolean),
          );
          for (const m of room.messages || []) {
            if (m.queued && drainedIds.has(m.id)) m.queued = false;
          }
          const queued = drained.map((x) => (typeof x === "string" ? x : x.text));
          const fromLabel = currentSpeaker === "codex" ? "Codex" : "Antigravity";
          const interjectBlock = `[人类刚刚实时插话，请优先按此回应并调整方向]\n${queued.map((t) => `- ${t}`).join("\n")}`;
          if (isSingle) {
            pendingInput = `${interjectBlock}\n\n${ROOM_DIRECTIVE}`;
            // Keep same speaker in single-agent mode and grant an extra turn in budget
            budget += 1;
          } else {
            pendingInput = `[来自 ${fromLabel} 的第 ${room.turnCount} 轮回复]\n\n${replyText}\n\n${interjectBlock}\n\n请继续基于以上内容推进协作。\n\n${ROOM_DIRECTIVE}`;
            currentSpeaker = currentSpeaker === "codex" ? "antigravity" : "codex";
            if (room.turnCount - startTurn >= budget) budget += 1;
          }
          continue;
        }

        if (/^\s*\[DONE\]\s*$/im.test(replyText) || /\[DONE\]\s*$/.test(replyText)) {
          const who = currentSpeaker === "codex" ? "Codex" : "Antigravity";
          room.messages.push({
            id: `rm_${id6()}`,
            sender: "system",
            text: isSingle
              ? `${who} 标记 [DONE]：本轮回复已完成。你可随时继续提问或点「继续接力」。`
              : `${who} 标记 [DONE]：双方已自主完成本阶段协作。你可随时继续插话。`,
            createdAtMs: Date.now(),
          });
          break;
        }

        if (isSingle) break;

        // Hand off to the other agent
        const fromLabel = currentSpeaker === "codex" ? "Codex" : "Antigravity";
        pendingInput = `[来自 ${fromLabel} 的第 ${room.turnCount} 轮回复]\n\n${replyText}\n\n请继续基于以上内容推进协作。\n\n${ROOM_DIRECTIVE}`;
        currentSpeaker = currentSpeaker === "codex" ? "antigravity" : "codex";
      }

      if (this.rooms.has(id)) {
        room.status = rt.stopRequested ? "paused" : "completed";
        const doneNow = room.turnCount - startTurn;
        if (!isSingle && !rt.stopRequested && doneNow >= budget && !/\[DONE\]/.test(room.messages.at(-1)?.text || "")) {
          room.messages.push({
            id: `rm_${id6()}`,
            sender: "system",
            text: `已连续自动对话 ${budget} 轮（防死循环兜底）。点「继续接力」或直接输入即可接着聊。`,
            createdAtMs: Date.now(),
          });
          room.needsContinue = true;
        }
      }
    } catch (err) {
      const reason = err?.message || String(err);
      rt.activeChild = null;
      const placeholderRe = /^(思考中…|正在|Codex 正在|等待权限)/;
      if (rt.stopRequested) {
        // The human pressed Pause: this is not an error.
        if (draft && draft.streaming) {
          draft.streaming = false;
          draft.failed = true;
          const partial = draft.text && !placeholderRe.test(draft.text) ? draft.text : "";
          draft.text = partial ? `${partial}\n\n（已被你暂停）` : "（已被你暂停，这一轮没有产出）";
        }
        if (this.rooms.has(id)) {
          rt.agyPeer?.stop();
          rt.agyPeer = null;
          room.status = "paused";
          room.needsContinue = true;
        }
      } else {
        // A broken agy process must never be reused.
        if (/agy acp/.test(reason) || /Antigravity/.test(reason)) {
          rt.agyPeer?.stop();
          rt.agyPeer = null;
        }
        if (draft && draft.streaming) {
          draft.streaming = false;
          draft.failed = true;
          const partial = draft.text && !placeholderRe.test(draft.text) ? draft.text : "";
          draft.text = partial ? `${partial}\n\n（本轮中断：${reason}）` : `（本轮没有产出：${reason}）`;
        }
        room.status = "error";
        room.error = reason;
        room.needsContinue = true;
        room.messages.push({
          id: `rm_${id6()}`,
          sender: "system",
          text: `运行中断：${reason}\n已保留已收到的内容。可点「继续接力」重试，或直接输入新指令。`,
          createdAtMs: Date.now(),
        });
      }
    } finally {
      rt.activeChild = null;
      rt.running = false;
      if (draft?.streaming) draft.streaming = false;
      // Free the agy process after a quiet period so it does not linger forever.
      clearTimeout(rt.idleTimer);
      rt.idleTimer = setTimeout(() => {
        rt.agyPeer?.stop();
        rt.agyPeer = null;
      }, PEER_IDLE_SHUTDOWN_MS);
      rt.idleTimer.unref?.();
      if (this.rooms.has(id)) {
        room.updatedAtMs = Date.now();
        this.save(room);
        this.onUpdate?.("room_updated");
      }
    }
    return room;
  }
}
