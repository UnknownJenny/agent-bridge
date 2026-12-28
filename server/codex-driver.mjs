import { spawn, execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";

const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const CODEX_BIN = process.env.CODEX_BIN || "codex";

function decodeEntities(str) {
  return String(str || "")
    .replace(/&#x20;/gi, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function getActiveLockIds() {
  const locksDir = path.join(CODEX_HOME, "thread-writer-locks");
  const set = new Set();
  if (!fs.existsSync(locksDir)) return set;
  try {
    for (const name of fs.readdirSync(locksDir)) {
      if (name.endsWith(".lock") && !name.startsWith(".")) {
        set.add(name.slice(0, -".lock".length));
      }
    }
  } catch {}
  return set;
}

/**
 * Fast tail read of the latest single-call context window occupancy from a Codex
 * rollout JSONL (`event_msg` `token_count` -> `info.last_token_usage`).
 * Unlike `state_5.sqlite`'s `tokens_used` (cumulative billing total), this matches
 * the actual context window usage shown in the Codex app.
 */
export function readLatestCodexContextUsage(rolloutPathOrThreadId) {
  let rolloutPath = rolloutPathOrThreadId;
  if (rolloutPath && !rolloutPath.includes(path.sep) && !fs.existsSync(rolloutPath)) {
    const dbPath = path.join(CODEX_HOME, "state_5.sqlite");
    if (fs.existsSync(dbPath)) {
      let db;
      try {
        db = new DatabaseSync(dbPath, { readOnly: true });
        const row = db
          .prepare("SELECT rollout_path FROM threads WHERE id = ? LIMIT 1")
          .get(rolloutPath);
        rolloutPath = row?.rollout_path || null;
      } catch {
        rolloutPath = null;
      } finally {
        try {
          db?.close();
        } catch {}
      }
    } else {
      rolloutPath = null;
    }
  }
  if (!rolloutPath || !fs.existsSync(rolloutPath)) return null;
  try {
    const stat = fs.statSync(rolloutPath);
    const readSize = Math.min(stat.size, 64 * 1024);
    const fd = fs.openSync(rolloutPath, "r");
    const buf = Buffer.alloc(readSize);
    fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
    fs.closeSync(fd);
    const lines = buf.toString("utf8").split("\n").filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      let obj;
      try {
        obj = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      if (obj.type === "event_msg" && obj.payload?.type === "token_count" && obj.payload?.info) {
        const info = obj.payload.info;
        const last = info.last_token_usage || {};
        const used = Number(last.total_tokens || 0) || Number(last.input_tokens || 0);
        if (used > 0) {
          return {
            used,
            size: Number(info.model_context_window || 0) || undefined,
            inputTokens: Number(last.input_tokens || 0),
            cachedReadTokens: Number(last.cached_input_tokens || 0),
            outputTokens: Number(last.output_tokens || 0),
            totalTokens: Number(info.total_token_usage?.total_tokens || 0) || undefined,
          };
        }
      }
    }
  } catch {}
  return null;
}

function isCodexRolloutRunning(rolloutPath) {
  if (!rolloutPath || !fs.existsSync(rolloutPath)) return false;
  try {
    const stat = fs.statSync(rolloutPath);
    // Guard against ancient crashed threads: a running turn writes to rollout frequently
    if (Date.now() - stat.mtimeMs > 15 * 60 * 1000) return false;
    const readSize = Math.min(stat.size, 24 * 1024);
    const fd = fs.openSync(rolloutPath, "r");
    const buf = Buffer.alloc(readSize);
    fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
    fs.closeSync(fd);
    const lines = buf.toString("utf8").split("\n").filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      let obj;
      try {
        obj = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      if (obj.type === "event_msg") {
        const pt = obj.payload?.type;
        if (pt === "task_complete" || pt === "turn_aborted") return false;
        if (pt === "task_started" || pt === "user_message") return true;
      } else if (obj.type === "response_item") {
        const pt = obj.payload?.type;
        if (pt === "reasoning" || pt === "function_call" || pt === "custom_tool_call") return true;
        if (pt === "message" && obj.payload?.role === "user") return true;
      }
    }
  } catch {}
  return false;
}

/**
 * Discover Codex threads with real human-readable titles, project cwd, and model
 * from ~/.codex/state_5.sqlite (read-only), enriched with live running status.
 */
export function discoverCodexThreads(
  limit = 80,
  { excludeThreadIds = null, search = "", includeArchived = false } = {},
) {
  const activeLocks = getActiveLockIds();
  const dbPath = path.join(CODEX_HOME, "state_5.sqlite");

  if (fs.existsSync(dbPath)) {
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const q = String(search || "").trim();
      const whereParts = [
        "(COALESCE(has_user_event, 0) = 1 OR COALESCE(tokens_used, 0) > 0 OR COALESCE(title, '') != '')",
        "COALESCE(source, '') NOT LIKE '{%\"subagent\"%'",
      ];
      const params = [];
      if (!includeArchived && !q) {
        whereParts.push("COALESCE(archived, 0) = 0");
      }
      if (q) {
        const like = `%${q}%`;
        whereParts.push(
          "(COALESCE(title, '') LIKE ? OR COALESCE(name, '') LIKE ? OR COALESCE(first_user_message, '') LIKE ? OR COALESCE(cwd, '') LIKE ?)",
        );
        params.push(like, like, like, like);
      }
      // Fetch extra headroom when filtering out internal exec threads so we still return `limit` clean items.
      const fetchLimit = Math.min(400, Math.max(limit * 2, limit + 40));
      params.push(fetchLimit);

      const rows = db
        .prepare(
          `SELECT id, title, name, first_user_message, cwd, model, reasoning_effort,
                  tokens_used, updated_at, updated_at_ms, git_origin_url, source, archived, rollout_path
           FROM threads
           WHERE ${whereParts.join(" AND ")}
           ORDER BY COALESCE(updated_at_ms, updated_at * 1000) DESC
           LIMIT ?`,
        )
        .all(...params);

      // Build known project roots from Codex's projects + project_roots tables (if present)
      let knownRoots = [];
      try {
        knownRoots = db
          .prepare(
            `SELECT p.name AS project_name, r.root_path AS root_path
             FROM project_roots r
             JOIN projects p ON p.id = r.project_id`,
          )
          .all()
          .filter((x) => x.root_path)
          .sort((a, b) => b.root_path.length - a.root_path.length);
      } catch {}

      const inferProject = (cwd, gitOriginUrl) => {
        if (cwd) {
          const hit = knownRoots.find(
            (r) => cwd === r.root_path || cwd.startsWith(r.root_path + path.sep),
          );
          if (hit) return { project: hit.project_name, rootCwd: hit.root_path };
        }
        if (gitOriginUrl) {
          const m = String(gitOriginUrl).match(/\/([^/]+?)(?:\.git)?$/);
          if (m && m[1]) return { project: m[1], rootCwd: cwd };
        }
        return { project: cwd ? path.basename(cwd) : "未归类项目", rootCwd: cwd };
      };

      const isInternalExecNoise = (r) => {
        if (excludeThreadIds && excludeThreadIds.has(r.id)) return true;
        if (r.source === "exec") {
          const head = String(r.first_user_message || r.title || "").trim();
          if (
            /^\[(来自 Antigravity|双端畅聊室|侧边追问|系统提示|以下为人类本次精准引用)/.test(head) ||
            /^Reply with the single word PONG/i.test(head)
          ) {
            return true;
          }
        }
        return false;
      };

      return rows
        .filter((r) => !isInternalExecNoise(r))
        .slice(0, limit)
        .map((r) => {
          const rawTitle = r.name || r.title || r.first_user_message || "";
          const title =
            decodeEntities(rawTitle).slice(0, 72) ||
            `Codex (${String(r.id).slice(0, 8)})`;
          const cwd = r.cwd || "";
          const { project, rootCwd } = inferProject(cwd, r.git_origin_url);
          const updatedMs = r.updated_at_ms
            ? Number(r.updated_at_ms)
            : Number(r.updated_at || 0) * 1000;
          const isOpenLock = activeLocks.has(r.id);
          const recentlyTouched = Date.now() - updatedMs < 15 * 60 * 1000;
          const isActuallyRunning =
            (isOpenLock || recentlyTouched) && isCodexRolloutRunning(r.rollout_path);
          const ctxUsage = readLatestCodexContextUsage(r.rollout_path);

          return {
            id: `codex:${r.id}`,
            client: "codex",
            sessionId: r.id,
            title,
            cwd: rootCwd || cwd,
            project,
            model: r.model || "",
            reasoningEffort: r.reasoning_effort || "",
            usage: {
              contextTokens: ctxUsage?.used || 0,
              contextWindow: ctxUsage?.size || 0,
              inputTokens: ctxUsage?.inputTokens || 0,
              cacheReadTokens: ctxUsage?.cachedReadTokens || 0,
              outputTokens: ctxUsage?.outputTokens || 0,
              totalTokens: Number(r.tokens_used || 0),
            },
            source: r.source || "",
            archived: Boolean(r.archived),
            state: isActuallyRunning ? "running" : isOpenLock ? "open" : "idle",
            capabilities:
              r.source === "exec" ? ["codex-exec"] : ["codex", "computer-use"],
            lastSeenMs: updatedMs,
            discovered: true,
          };
        });
    } catch {
      // Fall back to lock directory scan below
    } finally {
      try {
        db?.close();
      } catch {}
    }
  }

  // Fallback: lock directory only
  const locksDir = path.join(CODEX_HOME, "thread-writer-locks");
  if (!fs.existsSync(locksDir)) return [];
  return Array.from(activeLocks)
    .map((threadId) => {
      try {
        const stat = fs.statSync(path.join(locksDir, `${threadId}.lock`));
        return {
          id: `codex:${threadId}`,
          client: "codex",
          sessionId: threadId,
          title: `Codex (${threadId.slice(0, 8)})`,
          cwd: "",
          project: "Codex",
          model: "",
          state: "active",
          capabilities: ["codex", "computer-use"],
          lastSeenMs: Math.floor(stat.mtimeMs),
          discovered: true,
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
    .slice(0, limit);
}

/**
 * Shared short-lived `codex app-server --listen stdio://` JSON-RPC runner.
 * Handles spawn, initialize/initialized handshake, timeout, and clean teardown.
 */
function runCodexAppServerSession({
  cwd = process.cwd(),
  timeoutMs = 15000,
  onReady,
  onMessage,
  onError,
  onTimeout,
}) {
  return new Promise((resolve) => {
    let settled = false;
    let stderrBuf = "";
    let child;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child?.stdin?.end();
      } catch {}
      setTimeout(() => {
        try {
          child?.kill("SIGTERM");
        } catch {}
      }, 150);
      resolve(result);
    };

    try {
      child = spawn(CODEX_BIN, ["app-server", "--listen", "stdio://"], {
        cwd: cwd && fs.existsSync(cwd) ? cwd : process.cwd(),
        env: { ...process.env, CODEX_HOME },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      finish(onError(`Failed to spawn codex app-server: ${err.message}`));
      return;
    }

    child.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      finish(onError(`Failed to spawn codex app-server: ${err.message}`));
    });
    child.on("close", (code) => {
      if (!settled) {
        finish(
          onError(
            stderrBuf.trim().slice(0, 200) ||
              `codex app-server exited early (code=${code})`,
          ),
        );
      }
    });

    const timer = setTimeout(() => {
      finish(onTimeout());
    }, timeoutMs);

    const sendLine = (obj) => {
      if (child.stdin.writable) {
        child.stdin.write(JSON.stringify(obj) + "\n");
      }
    };

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.id === 1) {
        if (msg.error) {
          finish(onError(`initialize failed: ${msg.error.message || JSON.stringify(msg.error)}`));
          return;
        }
        sendLine({ jsonrpc: "2.0", method: "initialized" });
        onReady({ sendLine, finish });
        return;
      }
      onMessage?.(msg, { sendLine, finish });
    });

    sendLine({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "agent_bridge", title: "Agent Bridge", version: "0.4.1" },
        capabilities: { experimentalApi: true },
      },
    });
  });
}

/**
 * Enqueue a message into Codex's shared queue via `thread/queue/add`.
 */
export function enqueueCodexMessage({
  threadId,
  messageId,
  text,
  images = [],
  timeoutMs = 15000,
}) {
  return runCodexAppServerSession({
    timeoutMs,
    onError: (reason) => ({ delivered: false, method: "codex-queue", reason }),
    onTimeout: () => ({
      delivered: null,
      method: "codex-queue",
      reason: "Timed out waiting for codex app-server response; delivery uncertain.",
    }),
    onReady: ({ sendLine }) => {
      const inputItems = [{ type: "text", text, text_elements: [] }];
      for (const imgPath of images) {
        if (typeof imgPath === "string" && imgPath && fs.existsSync(imgPath)) {
          inputItems.push({ type: "localImage", path: imgPath });
        }
      }
      sendLine({
        jsonrpc: "2.0",
        id: 2,
        method: "thread/queue/add",
        params: {
          threadId,
          clientUserMessageId: `agent-bridge:${messageId}`,
          input: inputItems,
        },
      });
    },
    onMessage: (msg, { finish }) => {
      if (msg.id !== 2) return;
      if (msg.error) {
        finish({
          delivered: false,
          method: "codex-queue",
          reason: `thread/queue/add failed: ${msg.error.message || JSON.stringify(msg.error)}`,
        });
        return;
      }
      if (msg.result && typeof msg.result.queuedSubmission === "object") {
        finish({
          delivered: true,
          method: "codex-queue",
          reason: "Queued into Codex thread; will run automatically once idle.",
        });
      } else {
        finish({
          delivered: null,
          method: "codex-queue",
          reason: "Codex app-server returned unexpected payload; delivery uncertain.",
        });
      }
    },
  });
}

export function wakeCodexDesktopThread(threadId) {
  if (process.platform !== "darwin") return;
  execFile("open", [`codex://threads/wake/${threadId}`], () => {});
}

function runCodexSubcommand(args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(
      CODEX_BIN,
      args,
      { env: { ...process.env, CODEX_HOME }, timeout: timeoutMs },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            ok: false,
            error: (stderr || stdout || err.message || String(err)).trim().slice(0, 300),
          });
          return;
        }
        resolve({ ok: true, output: (stdout || "").trim() });
      },
    );
  });
}

export function archiveCodexThread(threadId) {
  return runCodexSubcommand(["archive", threadId]);
}

export function unarchiveCodexThread(threadId) {
  return runCodexSubcommand(["unarchive", threadId]);
}

export function deleteCodexThread(threadId) {
  return runCodexSubcommand(["delete", threadId]);
}

/**
 * Start a brand new persistent Codex thread in `cwd`, and optionally enqueue its first message.
 */
export function startCodexThread({
  cwd,
  text = "",
  model = "",
  reasoningEffort = "",
  messageId = `init_${Date.now()}`,
  timeoutMs = 15000,
}) {
  let createdThreadId = null;
  return runCodexAppServerSession({
    cwd,
    timeoutMs,
    onError: (error) => ({ ok: false, error }),
    onTimeout: () => ({ ok: false, error: "Timed out creating Codex thread" }),
    onReady: ({ sendLine }) => {
      const startParams = { cwd: cwd || process.cwd(), ephemeral: false };
      if (model) startParams.model = model;
      if (reasoningEffort) startParams.reasoningEffort = reasoningEffort;
      sendLine({ jsonrpc: "2.0", id: 2, method: "thread/start", params: startParams });
    },
    onMessage: (msg, { sendLine, finish }) => {
      if (msg.id === 2) {
        if (msg.error) {
          finish({ ok: false, error: msg.error.message || "thread/start failed" });
          return;
        }
        createdThreadId =
          msg.result?.thread?.id || msg.result?.threadId || msg.result?.id || null;
        if (!createdThreadId) {
          finish({ ok: false, error: "thread/start returned no thread id" });
          return;
        }
        if (text && text.trim()) {
          sendLine({
            jsonrpc: "2.0",
            id: 3,
            method: "thread/queue/add",
            params: {
              threadId: createdThreadId,
              clientUserMessageId: `agent-bridge:${messageId}`,
              input: [{ type: "text", text: text.trim(), text_elements: [] }],
            },
          });
        } else {
          wakeCodexDesktopThread(createdThreadId);
          finish({ ok: true, threadId: createdThreadId });
        }
        return;
      }
      if (msg.id === 3) {
        wakeCodexDesktopThread(createdThreadId);
        if (msg.error) {
          finish({
            ok: true,
            threadId: createdThreadId,
            warning: `Thread created, but queue add failed: ${msg.error.message}`,
          });
        } else {
          finish({ ok: true, threadId: createdThreadId, queued: true });
        }
      }
    },
  });
}

/**
 * Trigger native context compaction on a Codex thread via `codex app-server`
 * (`thread/resume` -> `thread/compact/start`).
 */
export function compactCodexThread(threadId, { cwd = process.cwd(), timeoutMs = 120000 } = {}) {
  if (!threadId) return Promise.resolve({ ok: false, error: "缺少 Codex threadId" });
  const normalizeErr = (raw) => {
    const msg = String(raw || "").trim();
    if (/active writer|thread-store conflict|thread\/resume failed/i.test(msg)) {
      return "Codex 桌面端正在占用该线程，请直接在 Codex 桌面端输入 /compact";
    }
    return msg || "Codex 上下文压缩失败";
  };
  let usage = null;
  return runCodexAppServerSession({
    cwd,
    timeoutMs,
    onError: (raw) => ({ ok: false, error: normalizeErr(raw) }),
    onTimeout: () => ({ ok: false, error: "Codex 上下文压缩超时" }),
    onReady: ({ sendLine }) => {
      sendLine({ jsonrpc: "2.0", id: 2, method: "thread/resume", params: { threadId } });
    },
    onMessage: (msg, { sendLine, finish }) => {
      if (msg.id === 2) {
        if (msg.error) {
          finish({ ok: false, error: normalizeErr(msg.error.message || "thread/resume failed") });
          return;
        }
        sendLine({ jsonrpc: "2.0", id: 3, method: "thread/compact/start", params: { threadId } });
        return;
      }
      if (msg.id === 3) {
        if (msg.error) {
          finish({ ok: false, error: normalizeErr(msg.error.message || "thread/compact/start failed") });
        }
        return;
      }
      if (msg.method === "thread/tokenUsage/updated") {
        const tu = msg.params?.tokenUsage;
        const last = tu?.last || tu?.total || {};
        const used =
          Number(last.totalTokens || 0) ||
          Number(last.inputTokens || 0) + Number(last.cachedInputTokens || 0);
        const size = Number(tu?.modelContextWindow || 0);
        if (used > 0 || size > 0) {
          usage = {
            used,
            size: size || undefined,
            inputTokens: Number(last.inputTokens || 0),
            cachedReadTokens: Number(last.cachedInputTokens || 0),
            outputTokens: Number(last.outputTokens || 0),
          };
        }
        return;
      }
      if (
        msg.method === "thread/compacted" ||
        msg.method === "turn/completed" ||
        (msg.method === "item/completed" && msg.params?.item?.type === "contextCompaction")
      ) {
        if (msg.params?.turn?.status === "failed") {
          finish({ ok: false, error: normalizeErr(msg.params?.turn?.error?.message || "压缩执行失败") });
          return;
        }
        finish({ ok: true, threadId, usage });
        return;
      }
      if (msg.method === "error" && msg.params?.willRetry === false) {
        finish({ ok: false, error: normalizeErr(msg.params?.error?.message || "压缩过程发生错误") });
      }
    },
  });
}

/**
 * Read the latest user/assistant turns from a Codex thread's rollout JSONL.
 */
export function readCodexTranscript(
  threadId,
  maxTurns = 40,
  maxCharsPerTurn = 20000,
  { withMeta = false } = {},
) {
  const empty = withMeta ? { turns: [], total: 0, hasMore: false } : [];
  const dbPath = path.join(CODEX_HOME, "state_5.sqlite");
  let rolloutPath = null;
  if (fs.existsSync(dbPath)) {
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const row = db
        .prepare("SELECT rollout_path FROM threads WHERE id = ? LIMIT 1")
        .get(threadId);
      rolloutPath = row?.rollout_path || null;
    } catch {
    } finally {
      try {
        db?.close();
      } catch {}
    }
  }
  if (!rolloutPath || !fs.existsSync(rolloutPath)) return empty;

  try {
    const raw = fs.readFileSync(rolloutPath, "utf8");
    const lines = raw.split("\n").filter(Boolean);
    const turns = [];
    let pendingThoughts = [];
    let pendingActivities = [];
    let sawTaskCompleteSinceLastActivity = true;

    for (const line of lines) {
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (obj.type === "event_msg" && obj.payload?.type === "task_complete") {
        sawTaskCompleteSinceLastActivity = true;
        continue;
      }
      if (obj.type !== "response_item") continue;
      const payload = obj.payload || {};

      if (payload.type === "reasoning") {
        sawTaskCompleteSinceLastActivity = false;
        const summaryParts = Array.isArray(payload.summary)
          ? payload.summary
              .map((s) => (typeof s === "string" ? s : s?.text || ""))
              .filter(Boolean)
          : [];
        if (summaryParts.length > 0) {
          pendingThoughts.push(summaryParts.join("\n"));
        }
        continue;
      }

      if (payload.type === "function_call" || payload.type === "custom_tool_call") {
        sawTaskCompleteSinceLastActivity = false;
        const name = String(payload.name || "tool");
        let detail = "";
        try {
          const parsed =
            typeof payload.arguments === "string"
              ? JSON.parse(payload.arguments)
              : typeof payload.input === "string"
                ? { cmd: payload.input }
                : {};
          detail = String(parsed.cmd || parsed.command || parsed.path || "").slice(0, 60);
        } catch {
          if (typeof payload.input === "string") detail = payload.input.split("\n")[0].slice(0, 60);
        }
        const kind = /shell|exec|cmd/i.test(name)
          ? "command"
          : /patch|write|edit/i.test(name)
            ? "file"
            : "tool";
        pendingActivities.push({
          id: payload.call_id || payload.id || `cdx_act_${pendingActivities.length + 1}`,
          title: detail ? `${name}: ${detail}` : name,
          status: "completed",
          kind,
        });
        if (pendingActivities.length > 30) {
          pendingActivities = pendingActivities.slice(-30);
        }
        continue;
      }

      if (payload.type !== "message") continue;
      const role = payload.role;
      if (role !== "user" && role !== "assistant") continue;
      let text = "";
      if (typeof payload.content === "string") {
        text = payload.content;
      } else if (Array.isArray(payload.content)) {
        text = payload.content
          .map((c) => (typeof c?.text === "string" ? c.text : ""))
          .filter(Boolean)
          .join("\n");
      }
      text = text.trim();
      if (!text) continue;
      if (role === "user") {
        pendingThoughts = [];
        pendingActivities = [];
      }
      // Extract structured quotes if this user message was dispatched with Agent Bridge quote framing
      let quotes = [];
      if (role === "user" && text.startsWith("[以下为人类本次精准引用的原文片段")) {
        const linesArr = text.split(/\r?\n/);
        let idx = 1;
        while (idx < linesArr.length) {
          const l = linesArr[idx];
          if (!l.trim()) {
            idx += 1;
            continue;
          }
          const headerM = l.match(/^【([^】]+)】$/);
          if (headerM) {
            const source = headerM[1];
            idx += 1;
            const qLines = [];
            while (idx < linesArr.length && linesArr[idx].startsWith(">")) {
              qLines.push(linesArr[idx].replace(/^>\s?/, ""));
              idx += 1;
            }
            if (qLines.length > 0) quotes.push({ source, text: qLines.join("\n") });
            continue;
          }
          break;
        }
        if (quotes.length > 0) {
          text = linesArr.slice(idx).join("\n").trim();
        }
      }
      const turn = {
        role,
        text:
          text.length > maxCharsPerTurn
            ? text.slice(0, maxCharsPerTurn) + "…(truncated)"
            : text,
      };
      if (quotes.length > 0) turn.quotes = quotes;
      if (role === "assistant") {
        if (pendingThoughts.length > 0) {
          turn.thought = pendingThoughts.join("\n\n").slice(-10000);
        }
        if (pendingActivities.length > 0) {
          turn.activities = pendingActivities;
        }
        pendingThoughts = [];
        pendingActivities = [];
      }
      turns.push(turn);
    }

    // If Codex is mid-turn (activities/reasoning logged without task_complete yet), surface live progress
    if (!sawTaskCompleteSinceLastActivity && (pendingThoughts.length > 0 || pendingActivities.length > 0)) {
      const lastAct = pendingActivities[pendingActivities.length - 1];
      turns.push({
        role: "assistant",
        text: "",
        thought: pendingThoughts.join("\n\n").slice(-10000),
        activities: pendingActivities,
        streaming: true,
        statusText: lastAct ? `正在执行：${lastAct.title}` : "Codex 正在思考…",
      });
    }

    const sliced = maxTurns > 0 ? turns.slice(-maxTurns) : turns;
    if (withMeta) {
      return {
        turns: sliced,
        total: turns.length,
        hasMore: turns.length > sliced.length,
      };
    }
    return sliced;
  } catch {
    return empty;
  }
}

// Native history operations. Never emulate these by editing rollout files.
export function codexHistoryRequest(threadId, action, { beforeTurnId, cursor, cwd } = {}) {
  const methods = { turns: "thread/turns/list", fork: "thread/fork", revert: "thread/revert" };
  if (!methods[action] || !threadId || (action === "revert" && !beforeTurnId)) {
    return Promise.resolve({ ok: false, error: "无效的原厂历史操作" });
  }
  if (getActiveLockIds().has(threadId)) return Promise.resolve({ ok: false, error: "原厂会话被其他进程占用，请先停止或释放该会话" });
  return runCodexAppServerSession({
    cwd, timeoutMs: 30000,
    onError: error => ({ ok: false, error }),
    onTimeout: () => ({ ok: false, error: "原厂历史操作超时；请刷新确认状态后再操作" }),
    onReady: ({ sendLine }) => sendLine({ jsonrpc: "2.0", id: 2, method: "thread/resume", params: { threadId } }),
    onMessage: (msg, { sendLine, finish }) => {
      if (![2, 3].includes(msg.id)) return;
      if (msg.error) return finish({ ok: false, error: msg.error.message || "原厂操作失败" });
      if (msg.id === 2) {
        if (msg.result?.thread?.status?.type === "active") return finish({ ok: false, error: "请先停止当前轮，再操作历史" });
        const params = action === "turns"
          ? { threadId, limit: 30, sortDirection: "desc", itemsView: "summary", ...(cursor ? { cursor } : {}) }
          : { threadId, ...(action === "fork" ? { deferGoalContinuation: true } : {}), ...(beforeTurnId ? { beforeTurnId } : {}) };
        sendLine({ jsonrpc: "2.0", id: 3, method: methods[action], params });
      } else finish({ ok: true, ...msg.result });
    },
  });
}
