import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AgyAcpPeer,
  findAgyBinary,
  readLatestAgyAcpContextUsage,
  upsertActivity,
} from "./acp-room.mjs";

const GEMINI_HOME = path.join(os.homedir(), ".gemini");
const AGY_DESKTOP_DIR =
  process.env.ANTIGRAVITY_DATA_DIR || path.join(GEMINI_HOME, "antigravity");
const AGY_CLI_DIR = path.join(GEMINI_HOME, "antigravity-cli");

const NATIVE_SOURCES = [
  {
    source: "desktop",
    dir: AGY_DESKTOP_DIR,
    appDataDir: path.basename(AGY_DESKTOP_DIR) || "antigravity",
  },
  {
    source: "cli",
    dir: AGY_CLI_DIR,
    appDataDir: "antigravity-cli",
  },
].filter((item, idx, arr) => arr.findIndex((x) => x.dir === item.dir) === idx);

const NATIVE_PEER_IDLE_MS = 10 * 60 * 1000;

function parseWorkspacePath(workspaceUrisRaw) {
  if (!workspaceUrisRaw) return "";
  try {
    const arr = JSON.parse(workspaceUrisRaw);
    if (Array.isArray(arr) && arr.length > 0 && typeof arr[0] === "string") {
      return decodeURIComponent(arr[0].replace(/^file:\/\//, ""));
    }
  } catch {}
  return "";
}

function parseIsoMs(str) {
  if (!str) return 0;
  // Normalize "2026-12-16 05:10:00.123+00:00" -> ISO
  const normalized = String(str).replace(" ", "T");
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Resolve which native Antigravity data dir (Desktop `~/.gemini/antigravity` or
 * CLI `~/.gemini/antigravity-cli`) owns a given conversationId.
 */
export function resolveAntigravitySessionLocation(conversationId) {
  if (!conversationId) return null;
  for (const src of NATIVE_SOURCES) {
    const pbPath = path.join(src.dir, "conversations", `${conversationId}.pb`);
    const brainPath = path.join(src.dir, "brain", conversationId);
    if (fs.existsSync(pbPath) || fs.existsSync(brainPath)) {
      return src;
    }
  }
  for (const src of NATIVE_SOURCES) {
    const dbPath = path.join(src.dir, "conversation_summaries.db");
    if (!fs.existsSync(dbPath)) continue;
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const row = db
        .prepare("SELECT conversation_id FROM conversation_summaries WHERE conversation_id = ? LIMIT 1")
        .get(conversationId);
      if (row) return src;
    } catch {} finally {
      try { db?.close(); } catch {}
    }
  }
  return null;
}

/**
 * Check whether the conversation is currently running in its native SQLite DB.
 */
function readNativeDbStatus(conversationId, dir) {
  const dbPath = path.join(dir, "conversation_summaries.db");
  if (!fs.existsSync(dbPath)) return "";
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db
      .prepare("SELECT status, workspace_uris FROM conversation_summaries WHERE conversation_id = ? LIMIT 1")
      .get(conversationId);
    return {
      status: String(row?.status || ""),
      cwd: parseWorkspacePath(row?.workspace_uris),
    };
  } catch {
    return { status: "", cwd: "" };
  } finally {
    try { db?.close(); } catch {}
  }
}

/**
 * Fast tail read of the latest PLANNER_RESPONSE model & token usage from transcript.jsonl.
 */
function readLatestAgyUsage(conversationId, baseDir = null) {
  const dir = baseDir || resolveAntigravitySessionLocation(conversationId)?.dir || AGY_DESKTOP_DIR;
  const p = path.join(
    dir,
    "brain",
    conversationId,
    ".system_generated",
    "logs",
    "transcript.jsonl",
  );
  if (!fs.existsSync(p)) return { model: "", usage: null };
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
        if (obj.type === "PLANNER_RESPONSE" && (obj.model || obj.input_tokens)) {
          const input = Number(obj.input_tokens || 0);
          const cacheRead = Number(obj.cache_read_tokens || 0);
          const output = Number(obj.output_tokens || 0);
          return {
            model: String(obj.model || ""),
            usage: {
              inputTokens: input,
              cacheReadTokens: cacheRead,
              outputTokens: output,
              contextTokens: input + cacheRead,
            },
          };
        }
      } catch {}
    }
  } catch {}
  return { model: "", usage: null };
}

// ============================================================================
// Live native Antigravity ACP injector (resumes existing native conversations
// in-place via `agy acp --process-per-session --app-data-dir <antigravity|antigravity-cli>`)
// ============================================================================

const nativePeers = new Map(); // conversationId -> { peer, appDataDir, cwd, lastUsedMs }
const nativeLiveTurns = new Map(); // conversationId -> { userText, quotes, text, thought, activities, statusText, usage, startedAtMs, running, error }

// Periodic idle cleanup so resumed native `agy acp` workers never leak memory.
const nativeGcTimer = setInterval(() => {
  const now = Date.now();
  for (const [cid, entry] of nativePeers.entries()) {
    const live = nativeLiveTurns.get(cid);
    if (live?.running) continue;
    if (now - entry.lastUsedMs > NATIVE_PEER_IDLE_MS) {
      try { entry.peer.stop(); } catch {}
      nativePeers.delete(cid);
    }
  }
}, 60 * 1000);
if (typeof nativeGcTimer.unref === "function") nativeGcTimer.unref();

export function getAntigravityLiveTurn(conversationId) {
  return nativeLiveTurns.get(conversationId) || null;
}

export function isAntigravityNativeRunning(conversationId) {
  return Boolean(nativeLiveTurns.get(conversationId)?.running);
}

export function closeAntigravityNativePeer(conversationId) {
  const entry = nativePeers.get(conversationId);
  if (!entry) return;
  try { entry.peer.stop(); } catch {}
  nativePeers.delete(conversationId);
}

export function shutdownAntigravityNativePeers() {
  for (const [, entry] of nativePeers.entries()) {
    try { entry.peer.stop(); } catch {}
  }
  nativePeers.clear();
  nativeLiveTurns.clear();
}

/**
 * Inject a turn directly into an existing native Antigravity Desktop or CLI
 * conversation via `agy acp --process-per-session` + `session/resume` + `session/prompt`.
 * Writes back into the exact same `.pb`, `transcript.jsonl`, and `conversation_summaries.db`
 * so the native conversation is preserved and visible in Antigravity Desktop / CLI.
 */
export async function sendAntigravityNativeMessage({
  conversationId,
  text,
  cwd = "",
  appDataDir = "",
  model = "",
  effort = "",
  mode = "",
  quotes = [],
  steer = false,
  onStream,
  onPermission,
  onElicitation,
  onDone,
}) {
  const agyBin = findAgyBinary();
  if (!agyBin) {
    return {
      ok: false,
      delivered: false,
      method: "agy-acp-resume",
      error: "未找到 agy CLI，无法直接向原生 Antigravity 对话注入消息",
    };
  }

  const loc = appDataDir
    ? NATIVE_SOURCES.find((s) => s.appDataDir === appDataDir) || {
        source: appDataDir === "antigravity-cli" ? "cli" : "desktop",
        dir: path.join(GEMINI_HOME, appDataDir),
        appDataDir,
      }
    : resolveAntigravitySessionLocation(conversationId);

  if (!loc) {
    return {
      ok: false,
      delivered: false,
      method: "mailbox-pickup",
      notFound: true,
      error: `未在原生目录找到 Antigravity 会话 ${conversationId}`,
    };
  }

  const existingLive = nativeLiveTurns.get(conversationId);
  if (existingLive?.running) {
    const activeEntry = nativePeers.get(conversationId);
    if (steer && activeEntry?.peer?.canSteer) {
      const steered = await activeEntry.peer.steer(text);
      if (steered.ok) {
        existingLive.statusText = "已同轮插话，正在调整方向…";
        onStream?.(existingLive);
        return {
          ok: true,
          delivered: true,
          steered: true,
          method: steered.method,
          appDataDir: loc.appDataDir,
          source: loc.source,
        };
      }
    }
    return {
      ok: false,
      delivered: false,
      conflict: true,
      method: "agy-acp-resume",
      error: "该原生 Antigravity 对话正在回复中，请等本轮结束或先点击停止",
    };
  }

  const dbMeta = readNativeDbStatus(conversationId, loc.dir);
  if (dbMeta.status === "CASCADE_RUN_STATUS_RUNNING") {
    return {
      ok: false,
      delivered: false,
      conflict: true,
      method: "agy-acp-resume",
      error: "该对话正在 Antigravity 原厂客户端执行中，请等原厂本轮结束后再发送，避免冲突",
    };
  }

  const effectiveCwd =
    (cwd && fs.existsSync(cwd) ? cwd : "") ||
    (dbMeta.cwd && fs.existsSync(dbMeta.cwd) ? dbMeta.cwd : "") ||
    process.cwd();

  const live = {
    userText: text,
    quotes: Array.isArray(quotes) ? quotes : [],
    text: "",
    thought: "",
    activities: [],
    statusText: "正在挂接原生 Antigravity 会话…",
    usage: null,
    startedAtMs: Date.now(),
    running: true,
    error: null,
  };
  nativeLiveTurns.set(conversationId, live);
  onStream?.(live);

  let entry = nativePeers.get(conversationId);
  if (entry && (entry.appDataDir !== loc.appDataDir || !entry.peer.ready || entry.peer.proc?.killed)) {
    try { entry.peer.stop(); } catch {}
    nativePeers.delete(conversationId);
    entry = null;
  }

  const callbacks = {
    onChunk: (chunk) => {
      live.text += chunk;
      live.statusText = "";
      onStream?.(live);
    },
    onThought: (chunk) => {
      live.thought += chunk;
      if (live.thought.length > 14000) live.thought = live.thought.slice(-14000);
      live.statusText = "Antigravity 正在思考…";
      onStream?.(live);
    },
    onActivity: (item) => {
      upsertActivity(live.activities, item);
      onStream?.(live);
    },
    onUsage: (u) => {
      const size = Number(u?.size || 1048576);
      const exact = readLatestAgyAcpContextUsage(conversationId, loc.appDataDir);
      const trueUsed = exact?.used || Number(u?.used || 0);
      live.usage = {
        inputTokens: exact?.inputTokens || Number(u?.inputTokens || 0),
        cacheReadTokens: exact?.cachedReadTokens || Number(u?.cachedReadTokens || 0),
        outputTokens: exact?.outputTokens || Number(u?.outputTokens || 0),
        contextTokens: trueUsed,
        contextWindow: size,
      };
      onStream?.(live);
    },
    onStatus: (st) => {
      if (st) live.statusText = st;
      onStream?.(live);
    },
    onElicitation: onElicitation
      ? (params) => onElicitation(params, { conversationId, appDataDir: loc.appDataDir })
      : undefined,
  };

  if (!entry) {
    const peer = new AgyAcpPeer({
      cwd: effectiveCwd,
      agyBin,
      appDataDir: loc.appDataDir,
      resumeSessionId: conversationId,
      allowNewFallback: false,
      inRoom: false,
      skipPermissions: mode === "dangerously-skip-permissions",
      ...callbacks,
      onPermission: onPermission
        ? (params) => onPermission(params, { conversationId, appDataDir: loc.appDataDir })
        : undefined,
      onExit: () => {
        const cur = nativePeers.get(conversationId);
        if (cur?.peer === peer) nativePeers.delete(conversationId);
      },
    });
    entry = { peer, appDataDir: loc.appDataDir, cwd: effectiveCwd, lastUsedMs: Date.now() };
    nativePeers.set(conversationId, entry);
  } else {
    entry.peer.setTurnCallbacks(callbacks);
    entry.lastUsedMs = Date.now();
  }

  try {
    await entry.peer.ensureStarted();
    live.statusText = "已挂接原厂会话，正在生成回复…";
    onStream?.(live);
    if (model || effort || mode) {
      await entry.peer.applyConfig({ model, effort, mode });
    }
    const reply = await entry.peer.prompt(text);
    entry.lastUsedMs = Date.now();
    const exact = readLatestAgyAcpContextUsage(conversationId, loc.appDataDir);
    if (exact?.used) {
      live.usage = {
        inputTokens: exact.inputTokens,
        cacheReadTokens: exact.cachedReadTokens,
        outputTokens: exact.outputTokens,
        contextTokens: exact.used,
        contextWindow: live.usage?.contextWindow || 1048576,
      };
    }
    live.text = reply || live.text;
    live.running = false;
    live.statusText = "";
    nativeLiveTurns.delete(conversationId);
    onDone?.({ ok: true, reply: live.text, usage: live.usage });
    return {
      ok: true,
      delivered: true,
      method: "agy-acp-resume",
      appDataDir: loc.appDataDir,
      source: loc.source,
      reply: live.text,
      usage: live.usage,
    };
  } catch (err) {
    live.running = false;
    live.error = err?.message || String(err);
    live.statusText = "";
    nativeLiveTurns.delete(conversationId);
    // Drop broken peer so next attempt reconnects cleanly
    try { entry.peer.stop(); } catch {}
    nativePeers.delete(conversationId);
    onDone?.({ ok: false, error: live.error });
    return {
      ok: false,
      delivered: false,
      method: "agy-acp-resume",
      appDataDir: loc.appDataDir,
      source: loc.source,
      error: live.error,
    };
  }
}

export async function compactAntigravityNativeSession({
  conversationId,
  cwd = "",
  appDataDir = "",
  note = "",
  onStream,
  onPermission,
  onDone,
}) {
  const cmd = note && note.trim() ? `/compact ${note.trim()}` : "/compact";
  const res = await sendAntigravityNativeMessage({
    conversationId,
    text: cmd,
    cwd,
    appDataDir,
    onStream,
    onPermission,
    onDone,
  });
  return {
    ...res,
    compacted: Boolean(res.ok),
  };
}

export function stopAntigravityNativeSession(conversationId) {
  const entry = nativePeers.get(conversationId);
  const live = nativeLiveTurns.get(conversationId);
  if (!entry && !live) return false;
  if (entry) {
    try { entry.peer.cancel(); } catch {}
    setTimeout(() => {
      if (nativeLiveTurns.get(conversationId)?.running) {
        try { entry.peer.stop(); } catch {}
        nativePeers.delete(conversationId);
        nativeLiveTurns.delete(conversationId);
      }
    }, 1500);
  }
  if (live) {
    live.running = false;
    live.statusText = "已中止";
    nativeLiveTurns.delete(conversationId);
  }
  return true;
}

/**
 * Read-only discovery of main Antigravity conversations from both
 * `~/.gemini/antigravity/conversation_summaries.db` (Desktop/IDE) and
 * `~/.gemini/antigravity-cli/conversation_summaries.db` (CLI).
 */
export function discoverAntigravitySessions(limit = 80, { search = "" } = {}) {
  const byId = new Map();
  const hasAgyCli = Boolean(findAgyBinary());

  for (const src of NATIVE_SOURCES) {
    const dbPath = path.join(src.dir, "conversation_summaries.db");
    if (!fs.existsSync(dbPath)) continue;

    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const q = String(search || "").trim();
      const whereParts = [
        "COALESCE(parent_conversation_id, '') = ''",
        "COALESCE(nesting_depth, 0) = 0",
        "COALESCE(killed, 0) = 0",
        "COALESCE(agent_name, '') = ''",
      ];
      const params = [];
      if (q) {
        const like = `%${q}%`;
        whereParts.push(
          "(COALESCE(title, '') LIKE ? OR COALESCE(preview, '') LIKE ? OR COALESCE(workspace_uris, '') LIKE ?)",
        );
        params.push(like, like, like);
      }
      params.push(limit);

      const rows = db
        .prepare(
          `SELECT conversation_id, title, preview, workspace_uris, status,
                  last_modified_time, not_fully_idle, project_id
           FROM conversation_summaries
           WHERE ${whereParts.join(" AND ")}
           ORDER BY last_modified_time DESC
           LIMIT ?`,
        )
        .all(...params);

      for (const r of rows) {
        if (byId.has(r.conversation_id)) continue;
        const rawTitle = (r.title || r.preview || "").replace(/\s+/g, " ").trim();
        const title =
          rawTitle.slice(0, 72) ||
          `Antigravity (${String(r.conversation_id).slice(0, 8)})`;
        const cwd = parseWorkspacePath(r.workspace_uris);
        const project = cwd ? path.basename(cwd) : "未归类项目";
        const live = nativeLiveTurns.get(r.conversation_id);
        const isRunning =
          Boolean(live?.running) || r.status === "CASCADE_RUN_STATUS_RUNNING";
        const { model, usage } = readLatestAgyUsage(r.conversation_id, src.dir);

        byId.set(r.conversation_id, {
          id: `antigravity:${r.conversation_id}`,
          client: "antigravity",
          sessionId: r.conversation_id,
          title,
          cwd,
          project,
          projectId: r.project_id || "",
          brainDir: path.join(src.dir, "brain", r.conversation_id),
          appDataDir: src.appDataDir,
          source: src.source,
          nativeInjectable: hasAgyCli,
          model,
          usage: live?.usage || usage,
          state: isRunning ? "running" : "idle",
          capabilities: hasAgyCli
            ? ["antigravity", "browser", "acp-resume"]
            : ["antigravity", "browser"],
          lastSeenMs: Math.max(parseIsoMs(r.last_modified_time), live?.startedAtMs || 0),
          discovered: true,
        });
      }
    } catch {
      // Ignore unreadable source DB and continue with remaining sources
    } finally {
      try {
        db?.close();
      } catch {}
    }
  }

  return Array.from(byId.values())
    .sort((a, b) => (b.lastSeenMs || 0) - (a.lastSeenMs || 0))
    .slice(0, limit);
}

/**
 * Extract native Antigravity @[Quote] blocks from <ADDITIONAL_METADATA> and clean
 * up redundant @[Quote] placeholders in the user request text.
 */
export function extractAntigravityQuotes(rawContent, userText) {
  const metaMatch = String(rawContent || "").match(
    /<ADDITIONAL_METADATA>([\s\S]*?)<\/ADDITIONAL_METADATA>/,
  );
  if (!metaMatch) return { text: userText, quotes: [] };

  const meta = metaMatch[1];
  const quotes = [];
  const headerRe = /^@\[([^\]]+)\]\s+is\s+a\s+\[([^\]]+)\]:\s*$/gm;
  const matches = [...meta.matchAll(headerRe)];
  for (let i = 0; i < matches.length; i++) {
    const label = matches[i][1];
    const kind = matches[i][2];
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : meta.length;
    const body = meta.slice(start, end).trim();
    if (!body) continue;
    if (/^quote$/i.test(label) || /text block/i.test(kind)) {
      quotes.push({
        text: body.slice(0, 4000),
        source: "原厂引用",
      });
    }
  }

  if (quotes.length === 0) return { text: userText, quotes: [] };

  let cleaned = userText.replace(/^(?:@\[Quote\]\s*)+/g, "");
  let idx = 0;
  cleaned = cleaned.replace(/@\[Quote\]/g, () => {
    idx += 1;
    return quotes.length > 1 ? `「引用 #${idx}」` : "「上述引用」";
  });
  cleaned = cleaned.trim();
  return { text: cleaned, quotes };
}

/**
 * Read the latest user/assistant turns from an Antigravity conversation's transcript.jsonl,
 * automatically locating Desktop or CLI data dirs and overlaying any active live ACP stream.
 */
export function readAntigravityTranscript(
  conversationId,
  maxTurns = 40,
  maxCharsPerTurn = 20000,
  { withMeta = false } = {},
) {
  const empty = withMeta ? { turns: [], total: 0, hasMore: false } : [];
  const loc = resolveAntigravitySessionLocation(conversationId);
  const baseDir = loc?.dir || AGY_DESKTOP_DIR;
  const logsDir = path.join(
    baseDir,
    "brain",
    conversationId,
    ".system_generated",
    "logs",
  );
  const fullPath = path.join(logsDir, "transcript_full.jsonl");
  const compactPath = path.join(logsDir, "transcript.jsonl");
  const transcriptPath = fs.existsSync(fullPath) ? fullPath : compactPath;

  const turns = [];
  if (fs.existsSync(transcriptPath)) {
    try {
      const raw = fs.readFileSync(transcriptPath, "utf8");
      const lines = raw.split("\n").filter(Boolean);
      let pendingThoughts = [];
      let pendingActivities = [];

      const pushToolCalls = (toolCalls) => {
        if (!Array.isArray(toolCalls)) return;
        for (const tc of toolCalls) {
          const name = tc?.name || tc?.tool || tc?.toolName || "tool";
          const args = tc?.arguments || tc?.args || {};
          const summary =
            args?.toolSummary ||
            args?.CommandLine?.slice(0, 60) ||
            (args?.Path ? path.basename(String(args.Path)) : "") ||
            "";
          const title = summary ? `${name}: ${summary}` : String(name);
          const kind = /command|shell|exec/i.test(name)
            ? "command"
            : /edit|write|patch/i.test(name)
              ? "file"
              : "tool";
          pendingActivities.push({
            id: tc?.id || `agy_act_${pendingActivities.length + 1}`,
            title: title.slice(0, 120),
            status: "completed",
            kind,
          });
        }
        if (pendingActivities.length > 30) {
          pendingActivities = pendingActivities.slice(-30);
        }
      };

      const flushPendingAsStreaming = () => {
        if (pendingThoughts.length === 0 && pendingActivities.length === 0) return;
        const thought = pendingThoughts.join("\n\n").slice(-10000);
        const lastAct = pendingActivities[pendingActivities.length - 1];
        turns.push({
          role: "assistant",
          text: "",
          thought,
          activities: pendingActivities,
          streaming: true,
          statusText: lastAct ? `正在执行：${lastAct.title}` : "Antigravity 正在思考…",
        });
        pendingThoughts = [];
        pendingActivities = [];
      };

      for (const line of lines) {
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        if (obj.type === "USER_INPUT" && typeof obj.content === "string") {
          pendingThoughts = [];
          pendingActivities = [];
          const m = obj.content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
          const rawUserText = (m ? m[1] : obj.content).trim();
          const { text: cleanedText, quotes } = extractAntigravityQuotes(obj.content, rawUserText);
          let text = cleanedText;
          const imgMatches = [...obj.content.matchAll(/^- (\/[^\s]+\.(?:png|jpg|jpeg|webp|gif))$/gim)];
          if (imgMatches.length > 0) {
            text += "\n\n" + imgMatches.map((im) => `![uploaded](${im[1]})`).join("\n");
          }
          if (!text && quotes.length === 0) continue;
          const turn = {
            role: "user",
            text:
              text.length > maxCharsPerTurn
                ? text.slice(0, maxCharsPerTurn) + "…(truncated)"
                : text,
          };
          if (quotes.length > 0) turn.quotes = quotes;
          turns.push(turn);
        } else if (obj.type === "PLANNER_RESPONSE") {
          if (typeof obj.thinking === "string" && obj.thinking.trim()) {
            pendingThoughts.push(obj.thinking.trim());
          }
          if (Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0) {
            pushToolCalls(obj.tool_calls);
          }
          if (typeof obj.content === "string" && obj.content.trim()) {
            const text = obj.content.trim();
            const turn = {
              role: "assistant",
              text:
                text.length > maxCharsPerTurn
                  ? text.slice(0, maxCharsPerTurn) + "…(truncated)"
                  : text,
            };
            if (pendingThoughts.length > 0) {
              turn.thought = pendingThoughts.join("\n\n").slice(-10000);
            }
            if (pendingActivities.length > 0) {
              turn.activities = pendingActivities;
            }
            pendingThoughts = [];
            pendingActivities = [];
            turns.push(turn);
          }
        }
      }
      flushPendingAsStreaming();
    } catch {
      return empty;
    }
  }

  // Overlay active ACP live streaming turn (gives token-by-token streaming before disk flush)
  const live = nativeLiveTurns.get(conversationId);
  if (live?.running) {
    // Drop synthetic trailing streaming turn built from partial disk thoughts if we have live ACP stream
    if (turns.length > 0 && turns[turns.length - 1].streaming) {
      turns.pop();
    }
    const lastTurn = turns[turns.length - 1];
    const trimmedUser = String(live.userText || "").trim();
    if (trimmedUser && (!lastTurn || lastTurn.role !== "user" || lastTurn.text.trim() !== trimmedUser)) {
      const userTurn = { role: "user", text: trimmedUser };
      if (live.quotes?.length) userTurn.quotes = live.quotes;
      turns.push(userTurn);
    }
    turns.push({
      role: "assistant",
      text: live.text || "",
      thought: live.thought || undefined,
      activities: live.activities?.length ? [...live.activities] : undefined,
      streaming: true,
      statusText: live.statusText || "Antigravity 正在回复…",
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
}

/**
 * Create a new local Antigravity conversation.
 * Prefers the documented ConversationService Connect HTTP+JSON endpoint when
 * ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN are present, and cleanly falls
 * back to `agy acp --process-per-session --app-data-dir <antigravity|antigravity-cli>`
 * so standalone / launchd-hosted bridges can also create native conversations.
 */
export async function startAntigravitySession({
  title = "",
  text = "",
  projectId = "",
  cwd = "",
  model = "",
  effort = "",
  mode = "",
  appDataDir = "",
  onStream,
  onPermission,
  onElicitation,
  onDone,
}) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;

  if (addr && csrf && appDataDir !== "antigravity-cli") {
    const payload = {};
    const pid = projectId || "";
    if (pid) payload.projectId = pid;
    if (model && model.trim()) payload.model = model.trim();
    if (title && title.trim()) payload.title = title.trim();
    if (text && text.trim()) payload.prompt = [{ text: text.trim() }];

    try {
      const res = await fetch(
        `http://${addr}/product.v1.ConversationService/CreateConversation`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": csrf,
          },
          body: JSON.stringify(payload),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const conv = data.conversation || data;
        const conversationId = conv.conversationId || conv.id || "";
        if (conversationId) {
          return {
            ok: true,
            conversationId,
            appDataDir: "antigravity",
            source: "desktop",
            title: conv.title || title || `Antigravity (${conversationId.slice(0, 8)})`,
          };
        }
      }
    } catch {
      // Fall through to agy acp creation below
    }
  }

  // Fallback: create directly in native data dir via `agy acp --process-per-session`
  const agyBin = findAgyBinary();
  if (!agyBin) {
    return {
      ok: false,
      error:
        "未找到 agy CLI 且缺少 ANTIGRAVITY_LS_ADDRESS 环境变量，无法新建 Antigravity 原厂对话。",
    };
  }

  const targetAppDataDir = appDataDir || path.basename(AGY_DESKTOP_DIR) || "antigravity";
  const effectiveCwd = cwd && fs.existsSync(cwd) ? cwd : process.cwd();
  const peer = new AgyAcpPeer({
    cwd: effectiveCwd,
    agyBin,
    appDataDir: targetAppDataDir,
    allowNewFallback: true,
    inRoom: false,
    skipPermissions: mode === "dangerously-skip-permissions",
  });

  try {
    await peer.ensureStarted();
    const conversationId = peer.sessionId;
    if (!conversationId) {
      peer.stop();
      return { ok: false, error: "agy acp 未返回有效的 conversationId" };
    }
    nativePeers.set(conversationId, {
      peer,
      appDataDir: targetAppDataDir,
      cwd: effectiveCwd,
      lastUsedMs: Date.now(),
    });
    if (text && text.trim()) {
      // Dispatch the opening prompt asynchronously so HTTP creation returns immediately
      // and the Workbench displays live streaming right away.
      void sendAntigravityNativeMessage({
        conversationId,
        text: text.trim(),
        cwd: effectiveCwd,
        appDataDir: targetAppDataDir,
        model,
        effort,
        mode,
        onStream,
        onPermission,
        onElicitation,
        onDone,
      });
    }
    return {
      ok: true,
      conversationId,
      appDataDir: targetAppDataDir,
      source: targetAppDataDir === "antigravity-cli" ? "cli" : "desktop",
      title: title || text.trim().slice(0, 60) || `Antigravity (${conversationId.slice(0, 8)})`,
    };
  } catch (err) {
    try { peer.stop(); } catch {}
    return { ok: false, error: err?.message || String(err) };
  }
}

/**
 * Best-effort sync of user annotations (title, archived, pinned) back to native
 * Antigravity ConversationService when LS env vars are present.
 */
export async function updateAntigravityConversation(conversationId, annotations = {}) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !csrf) {
    return { ok: true, syncedNative: false };
  }
  try {
    const res = await fetch(
      `http://${addr}/product.v1.ConversationService/UpdateConversation`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Connect-Protocol-Version": "1",
          "x-antigravity-csrf-token": csrf,
        },
        body: JSON.stringify({ conversationId, annotations }),
      },
    );
    return { ok: res.ok, syncedNative: res.ok };
  } catch {
    return { ok: true, syncedNative: false };
  }
}

/** Branch using native ACP, never copy transcript text into a fresh prompt. */
export async function forkAntigravitySession({ conversationId, cwd, appDataDir }) {
  const loc = resolveAntigravitySessionLocation(conversationId);
  if (!loc || isAntigravityNativeRunning(conversationId)) return { ok: false, error: '原厂会话不存在或仍在运行' };
  const meta = readNativeDbStatus(conversationId, loc.dir);
  if (meta.status === 'CASCADE_RUN_STATUS_RUNNING') return { ok: false, error: '请先停止原厂当前轮' };
  const peer = new AgyAcpPeer({
    cwd: cwd || meta.cwd || process.cwd(), agyBin: findAgyBinary(),
    appDataDir: appDataDir || loc.appDataDir, resumeSessionId: conversationId,
    allowNewFallback: false, inRoom: false,
  });
  try {
    await peer.ensureStarted();
    if (!peer.initResult?.agentCapabilities?.sessionCapabilities?.fork) return { ok: false, error: '当前 Agy 未声明原厂分叉能力' };
    const result = await peer.request('session/fork', { sessionId: conversationId, cwd: peer.cwd, mcpServers: [] }, 30000);
    if (!result.sessionId) return { ok: false, error: '原厂未返回分支会话 ID；请刷新确认状态' };
    return { ok: true, thread: { id: result.sessionId }, sessionKey: `antigravity:${result.sessionId}` };
  } catch (err) { return { ok: false, error: err.message || String(err) }; }
  finally { peer.stop(); }
}
