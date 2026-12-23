import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  AgyAcpPeer,
  findAgyBinary,
  formatQuotesForPrompt,
  normalizeQuotes,
  runCodexTurn,
  upsertActivity,
} from "./acp-room.mjs";
import { getCodexContextWindow } from "./model-catalog.mjs";
import { compactCodexThread } from "./codex-driver.mjs";

const SAVE_THROTTLE_MS = 1200;
const PEER_IDLE_SHUTDOWN_MS = 20 * 60 * 1000;
const id6 = () => crypto.randomBytes(3).toString("hex");

const SIDE_DIRECTIVE =
  "[侧边追问系统提示：你正在主对话的右侧边栏里单独回答用户的追问。请直接、聚焦、清晰地解答用户针对引用片段的疑问，不要调用 agent-bridge 的跨会话发消息工具。]";

/**
 * Isolated Side Threads (形态 A: 划词 / 针对某条消息的侧边追问抽屉).
 * Uses the exact same `agy acp` and `codex exec` streaming engines as Live Rooms,
 * while keeping its own isolated session IDs so it NEVER pollutes the main conversation.
 */
export class SideThreadManager {
  constructor({ dataDir, onUpdate, onPermissionRequest }) {
    this.dir = path.join(dataDir, "side-threads");
    fs.mkdirSync(this.dir, { recursive: true });
    this.onUpdate = onUpdate;
    this.onPermissionRequest = onPermissionRequest;
    this.threads = new Map();
    this.runtimes = new Map(); // id -> { agyPeer, activeChild, stopRequested, running, idleTimer }
    this.lastSave = new Map();
    this.loadAll();
  }

  loadAll() {
    for (const file of fs.readdirSync(this.dir)) {
      if (!file.endsWith(".json")) continue;
      try {
        const t = JSON.parse(fs.readFileSync(path.join(this.dir, file), "utf8"));
        if (!t?.id) continue;
        let dirty = false;
        if (t.status === "running") {
          t.status = "idle";
          dirty = true;
        }
        for (const m of t.messages || []) {
          if (m.streaming) {
            m.streaming = false;
            m.failed = true;
            m.text = m.text && !/^(思考中…|正在|Codex 正在|等待权限)/.test(m.text)
              ? `${m.text}\n\n（服务重启导致本轮中断）`
              : "（服务重启导致本轮中断，可继续追问）";
            dirty = true;
          }
        }
        this.threads.set(t.id, t);
        if (dirty) this.save(t);
      } catch {}
    }
  }

  save(thread, { force = true } = {}) {
    if (!this.threads.has(thread.id)) return;
    const now = Date.now();
    if (!force && now - (this.lastSave.get(thread.id) || 0) < SAVE_THROTTLE_MS) return;
    this.lastSave.set(thread.id, now);
    const target = path.join(this.dir, `${thread.id}.json`);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(thread, null, 2), "utf8");
    fs.renameSync(tmp, target);
  }

  listThreads(parentKey = null) {
    let arr = Array.from(this.threads.values());
    if (parentKey) arr = arr.filter((t) => t.parentKey === parentKey);
    return arr.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
  }

  getThread(id) {
    return this.threads.get(id) || null;
  }

  createThread({
    parentKey,
    parentTitle = "",
    cwd = process.cwd(),
    agent = "antigravity",
    anchorQuote = null,
    parentContext = "",
    initialText = "",
    title = "",
    model = "",
    effort = "",
    mode = "",
  }) {
    const id = `st_${id6()}`;
    const normAgent = agent === "codex" ? "codex" : "antigravity";
    const normAnchor = anchorQuote?.text
      ? {
          text: String(anchorQuote.text).trim().slice(0, 4000),
          source: String(anchorQuote.source || "").trim().slice(0, 80),
          sender: String(anchorQuote.sender || "").trim().slice(0, 32),
          turnStep: Number.isFinite(Number(anchorQuote.turnStep))
            ? Number(anchorQuote.turnStep)
            : null,
        }
      : null;

    const derivedTitle =
      String(title || "").trim() ||
      (normAnchor?.text
        ? normAnchor.text.replace(/\s+/g, " ").slice(0, 32)
        : String(initialText || "").replace(/\s+/g, " ").slice(0, 32)) ||
      "侧边追问";

    const now = Date.now();
    const thread = {
      id,
      parentKey: String(parentKey || "global"),
      parentTitle: String(parentTitle || "").slice(0, 100),
      cwd: String(cwd || process.cwd()),
      agent: normAgent,
      agyModel: normAgent === "antigravity" ? String(model || "").trim() : "",
      agyEffort: normAgent === "antigravity" ? String(effort || "").trim() : "",
      agyMode: normAgent === "antigravity" ? String(mode || "").trim() : "",
      codexModel: normAgent === "codex" ? String(model || "").trim() : "",
      codexEffort: normAgent === "codex" ? String(effort || "").trim() : "",
      codexMode: normAgent === "codex" ? String(mode || "").trim() : "",
      title: derivedTitle,
      anchorQuote: normAnchor,
      parentContext: String(parentContext || "").slice(0, 3500),
      status: "idle",
      error: null,
      agySessionId: null,
      codexThreadId: null,
      messages: [],
      createdAtMs: now,
      updatedAtMs: now,
    };

    this.threads.set(id, thread);
    this.save(thread);
    this.onUpdate?.("side_thread_created");

    if (initialText && initialText.trim()) {
      this.sendMessage(id, initialText.trim(), {
        agent: normAgent,
        model: String(model || "").trim(),
        effort: String(effort || "").trim(),
        mode: String(mode || "").trim(),
      }).catch(() => {});
    }
    return thread;
  }

  stopThread(id) {
    const thread = this.threads.get(id);
    if (!thread) return null;
    const rt = this.runtimes.get(id);
    if (rt) {
      rt.stopRequested = true;
      try {
        rt.activeChild?.kill("SIGTERM");
      } catch {}
      rt.agyPeer?.cancel();
    }
    if (!rt?.running) {
      thread.status = "idle";
      thread.updatedAtMs = Date.now();
      this.save(thread);
    }
    this.onUpdate?.("side_thread_updated");
    return thread;
  }

  deleteThread(id) {
    const thread = this.threads.get(id);
    if (!thread) return false;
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
    this.threads.delete(id);
    this.lastSave.delete(id);
    const src = path.join(this.dir, `${id}.json`);
    try {
      if (fs.existsSync(src)) {
        const trashDir = path.join(this.dir, ".trash");
        fs.mkdirSync(trashDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        fs.renameSync(src, path.join(trashDir, `${id}_${stamp}.json`));
      }
    } catch {}
    this.onUpdate?.("side_thread_deleted");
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
      rt = { agyPeer: null, activeChild: null, stopRequested: false, running: false, idleTimer: null };
      this.runtimes.set(id, rt);
    }
    return rt;
  }

  #buildSeedContext(thread) {
    const parts = [SIDE_DIRECTIVE];
    if (thread.parentTitle) {
      parts.push(`[主对话标题] ${thread.parentTitle}`);
    }
    if (thread.anchorQuote?.text) {
      const src = thread.anchorQuote.source ? `（${thread.anchorQuote.source}）` : "";
      const quoted = thread.anchorQuote.text
        .split(/\r?\n/)
        .map((l) => `> ${l}`)
        .join("\n");
      parts.push(`[本次侧边追问所锚定的核心片段${src}]\n${quoted}`);
    }
    if (thread.parentContext) {
      parts.push(`[主对话近期摘要，仅作只读背景参考]\n${thread.parentContext}`);
    }
    return parts.join("\n\n");
  }

  #recapSideMessages(thread) {
    const prev = (thread.messages || [])
      .filter((m) => !m.streaming && m.role !== "system")
      .slice(0, -1) // exclude the latest user prompt we're currently sending
      .slice(-8);
    if (prev.length === 0) return "";
    const lines = prev.map((m) => {
      const who = m.role === "user" ? "用户" : m.agent === "codex" ? "Codex" : "Antigravity";
      return `【${who}】${String(m.text || "").slice(0, 1000)}`;
    });
    return `[本侧边追问此前对话记录]\n${lines.join("\n\n")}`;
  }

  async compactThread(id, { note = "" } = {}) {
    const thread = this.threads.get(id);
    if (!thread) throw new Error("Side thread not found");
    if (thread.status === "running") {
      throw new Error("该侧边追问正在回复中，请稍候或先停止后再压缩");
    }

    const rt = this.#runtime(id);
    clearTimeout(rt.idleTimer);
    rt.running = true;
    thread.status = "running";
    thread.error = null;
    const statusMsg = {
      id: `sm_${id6()}`,
      role: "system",
      text: "正在压缩侧边追问上下文…",
      createdAtMs: Date.now(),
    };
    thread.messages.push(statusMsg);
    thread.updatedAtMs = Date.now();
    this.save(thread);
    this.onUpdate?.("side_thread_updated");

    try {
      if (thread.agent === "codex") {
        if (!thread.codexThreadId) {
          statusMsg.text = "Codex 侧边追问尚未开启会话，无需压缩。";
        } else {
          const res = await compactCodexThread(thread.codexThreadId, { cwd: thread.cwd });
          if (res.ok) {
            if (res.usage) {
              thread.usage = thread.usage || {};
              thread.usage.codex = {
                used: Number(res.usage.used || 0),
                size: Number(res.usage.size || getCodexContextWindow(thread.codexModel)),
                inputTokens: Number(res.usage.inputTokens || 0),
                outputTokens: Number(res.usage.outputTokens || 0),
                cachedReadTokens: Number(res.usage.cachedReadTokens || 0),
                updatedAtMs: Date.now(),
              };
            }
            statusMsg.text = "Codex 侧边追问上下文已压缩。";
          } else {
            statusMsg.text = `Codex 压缩失败：${res.error || "未知错误"}`;
          }
        }
      } else {
        const agyBin = findAgyBinary();
        if (!thread.agySessionId && !rt.agyPeer) {
          statusMsg.text = "Antigravity 侧边追问尚未开启会话，无需压缩。";
        } else if (!agyBin) {
          statusMsg.text = "未找到 agy CLI，无法压缩上下文。";
        } else {
          try {
            if (!rt.agyPeer) {
              rt.agyPeer = new AgyAcpPeer({
                cwd: thread.cwd,
                agyBin,
                resumeSessionId: thread.agySessionId,
                onPermission: (params) =>
                  this.onPermissionRequest ? this.onPermissionRequest({ sideThread: thread, params }) : true,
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
              onUsage: (u) => {
                thread.usage = thread.usage || {};
                thread.usage.antigravity = {
                  used: Number(u.used || 0),
                  size: Number(u.size || 1048576),
                  inputTokens: Number(u.inputTokens || 0),
                  outputTokens: Number(u.outputTokens || 0),
                  cachedReadTokens: Number(u.cachedReadTokens || 0),
                  thoughtTokens: Number(u.thoughtTokens || 0),
                  updatedAtMs: Date.now(),
                };
              },
              onStatus: () => {},
            });
            await peer.ensureStarted();
            thread.agySessionId = peer.sessionId;
            await peer.prompt(note.trim() ? `/compact ${note.trim()}` : "/compact");
            statusMsg.text = "Antigravity 侧边追问上下文已压缩。";
          } catch (err) {
            statusMsg.text = `Antigravity 压缩失败：${err?.message || err}`;
          }
        }
      }
      thread.status = "idle";
    } finally {
      rt.running = false;
      clearTimeout(rt.idleTimer);
      rt.idleTimer = setTimeout(() => {
        rt.agyPeer?.stop();
        rt.agyPeer = null;
      }, PEER_IDLE_SHUTDOWN_MS);
      rt.idleTimer.unref?.();
      if (this.threads.has(id)) {
        thread.updatedAtMs = Date.now();
        this.save(thread);
        this.onUpdate?.("side_thread_updated");
      }
    }
    return thread;
  }

  async sendMessage(id, userText, { agent, quotes = [], model = "", effort = "", mode = "" } = {}) {
    const thread = this.threads.get(id);
    if (!thread) throw new Error("Side thread not found");
    if (thread.status === "running") throw new Error("该侧边追问正在回复中，请稍候或先停止");

    const trimmedCmd = String(userText || "").trim();
    if (/^\/compact(?:\s+([\s\S]*))?$/i.test(trimmedCmd)) {
      const note = trimmedCmd.replace(/^\/compact\s*/i, "").trim();
      return this.compactThread(id, { note });
    }

    const speaker = agent === "codex" || agent === "antigravity" ? agent : thread.agent;
    thread.agent = speaker;
    if (speaker === "antigravity") {
      if (model) thread.agyModel = model.trim();
      if (effort) thread.agyEffort = effort.trim();
      if (mode) thread.agyMode = mode.trim();
    } else {
      if (model) thread.codexModel = model.trim();
      if (effort) thread.codexEffort = effort.trim();
      if (mode) thread.codexMode = mode.trim();
    }

    const agyBin = findAgyBinary();
    const rt = this.#runtime(id);
    clearTimeout(rt.idleTimer);
    rt.stopRequested = false;
    rt.running = true;

    const cleanQuotes = normalizeQuotes(quotes);
    const userMsg = {
      id: `sm_${id6()}`,
      role: "user",
      text: userText,
      createdAtMs: Date.now(),
    };
    if (cleanQuotes.length > 0) userMsg.quotes = cleanQuotes;
    thread.messages.push(userMsg);
    thread.status = "running";
    thread.error = null;
    thread.updatedAtMs = Date.now();
    this.save(thread);
    this.onUpdate?.("side_thread_updated");

    const draft = {
      id: `sm_${id6()}`,
      role: "assistant",
      agent: speaker,
      text: "",
      thought: "",
      statusText:
        speaker === "codex"
          ? "Codex 正在思考与分析…"
          : "Antigravity 正在思考与分析…",
      activities: [],
      streaming: true,
      createdAtMs: Date.now(),
    };
    thread.messages.push(draft);
    this.save(thread);
    this.onUpdate?.("room_stream");

    const setStatus = (line) => {
      draft.statusText = line;
      this.onUpdate?.("room_stream");
    };
    const recordUsage = (speakerKey, u) => {
      if (!u) return;
      if (!thread.usage || typeof thread.usage !== "object") thread.usage = {};
      const prev = thread.usage[speakerKey] || {};
      thread.usage[speakerKey] = {
        ...prev,
        ...u,
        size: u.size || prev.size || (speakerKey === "codex" ? getCodexContextWindow(thread.codexModel) : 1048576),
        updatedAtMs: Date.now(),
      };
      this.onUpdate?.("room_stream");
    };

    try {
      if (speaker === "antigravity" && !agyBin) {
        throw new Error("本机未检测到官方 `agy` CLI，无法调用 Antigravity 侧边追问");
      }

      const quoteBlock = formatQuotesForPrompt(cleanQuotes);
      const isFreshForSpeaker =
        speaker === "codex" ? !thread.codexThreadId : !thread.agySessionId;

      const promptParts = [];
      if (isFreshForSpeaker) {
        promptParts.push(this.#buildSeedContext(thread));
        const recap = this.#recapSideMessages(thread);
        if (recap) promptParts.push(recap);
      }
      promptParts.push(`${quoteBlock}${userText}`);
      const fullPrompt = promptParts.join("\n\n");

      let replyText = "";
      if (speaker === "codex") {
        const invokeCodex = (tid) =>
          runCodexTurn({
            cwd: thread.cwd,
            threadId: tid,
            model: thread.codexModel || "",
            reasoningEffort: thread.codexEffort || "",
            sandboxMode: thread.codexMode || "",
            text: tid ? `${quoteBlock}${userText}` : fullPrompt,
            onProcess: (c) => {
              rt.activeChild = c;
            },
            onStatus: setStatus,
            onThought: (fullThought) => {
              draft.thought = String(fullThought || "").slice(-12000);
              this.save(thread, { force: false });
              this.onUpdate?.("room_stream");
            },
            onActivity: (act) => {
              upsertActivity(draft.activities, act);
              this.save(thread, { force: false });
              this.onUpdate?.("room_stream");
            },
            onUsage: (u) => recordUsage("codex", u),
            onChunk: (partial) => {
              draft.text = partial;
              this.save(thread, { force: false });
              this.onUpdate?.("room_stream");
            },
          });
        let res;
        try {
          res = await invokeCodex(thread.codexThreadId);
        } catch (codexErr) {
          if (
            thread.codexThreadId &&
            !rt.stopRequested &&
            /active writer|thread-store conflict|thread\/resume failed/i.test(codexErr?.message || "")
          ) {
            thread.codexThreadId = null;
            setStatus("Codex 线程冲突，已自动切新线程继续…");
            res = await invokeCodex(null);
          } else {
            throw codexErr;
          }
        }
        rt.activeChild = null;
        thread.codexThreadId = res.threadId || thread.codexThreadId;
        if (res.usage) recordUsage("codex", res.usage);
        replyText = res.text;
      } else {
        const freshPeer = !rt.agyPeer;
        if (freshPeer) {
          rt.agyPeer = new AgyAcpPeer({
            cwd: thread.cwd,
            agyBin,
            resumeSessionId: thread.agySessionId,
            onPermission: (params) =>
              this.onPermissionRequest ? this.onPermissionRequest({ room: thread, params }) : true,
            onExit: () => {
              if (rt.agyPeer && !rt.agyPeer.ready) rt.agyPeer = null;
            },
          });
        }
        const peer = rt.agyPeer;
        peer.setTurnCallbacks({
          onChunk: (chunk) => {
            draft.text += chunk;
            this.save(thread, { force: false });
            this.onUpdate?.("room_stream");
          },
          onThought: (chunk) => {
            draft.thought = ((draft.thought || "") + chunk).slice(-12000);
            this.save(thread, { force: false });
            this.onUpdate?.("room_stream");
          },
          onActivity: (act) => {
            upsertActivity(draft.activities, act);
            this.save(thread, { force: false });
            this.onUpdate?.("room_stream");
          },
          onUsage: (u) => recordUsage("antigravity", u),
          onStatus: setStatus,
        });
        await peer.ensureStarted();
        await peer.applyConfig({
          model: thread.agyModel,
          effort: thread.agyEffort,
          mode: thread.agyMode,
        });
        thread.agySessionId = peer.sessionId;
        const needsSeed = freshPeer && !peer.resumed;
        replyText = await peer.prompt(needsSeed ? fullPrompt : `${quoteBlock}${userText}`);
      }

      draft.text = replyText;
      draft.statusText = undefined;
      draft.streaming = false;
      thread.status = "idle";
      thread.updatedAtMs = Date.now();
    } catch (err) {
      const reason = err?.message || String(err);
      rt.activeChild = null;
      const placeholderRe = /^(思考中…|正在|Codex 正在|等待权限)/;
      if (rt.stopRequested) {
        draft.streaming = false;
        draft.failed = true;
        const partial = draft.text && !placeholderRe.test(draft.text) ? draft.text : "";
        draft.text = partial ? `${partial}\n\n（已被你停止）` : "（已被你停止）";
        rt.agyPeer?.stop();
        rt.agyPeer = null;
        thread.status = "idle";
      } else {
        if (/agy acp/.test(reason) || /Antigravity/.test(reason)) {
          rt.agyPeer?.stop();
          rt.agyPeer = null;
        }
        draft.streaming = false;
        draft.failed = true;
        const partial = draft.text && !placeholderRe.test(draft.text) ? draft.text : "";
        draft.text = partial ? `${partial}\n\n（本轮中断：${reason}）` : `（本轮失败：${reason}）`;
        thread.status = "error";
        thread.error = reason;
      }
    } finally {
      rt.activeChild = null;
      rt.running = false;
      if (draft.streaming) draft.streaming = false;
      clearTimeout(rt.idleTimer);
      rt.idleTimer = setTimeout(() => {
        rt.agyPeer?.stop();
        rt.agyPeer = null;
      }, PEER_IDLE_SHUTDOWN_MS);
      rt.idleTimer.unref?.();
      if (this.threads.has(id)) {
        thread.updatedAtMs = Date.now();
        this.save(thread);
        this.onUpdate?.("side_thread_updated");
      }
    }
    return thread;
  }
}
