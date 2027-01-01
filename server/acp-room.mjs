import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getCodexContextWindow } from "./model-catalog.mjs";
import {
  compactCodexThread,
  readLatestCodexContextUsage,
} from "./codex-driver.mjs";
import { getAgyRuntimeInfo } from "./agy-runtime.mjs";
import {
  ROOM_MEMORY_MAX_BYTES,
  buildRoomContextPrefix,
  capRoomMessageText,
  parseSilentDirective,
  resolveAgentRelayTarget,
  resolveRoomTurnRouting,
} from "./room-context.mjs";
import {
  AGY_APP_DATA_DIR,
  AgyAcpPeer,
  IDLE_TIMEOUT_MS,
  WATCHDOG_TICK_MS,
  buildAgyProxyEnv,
  findAgyBinary,
  formatQuotesForPrompt,
  normalizeQuotes,
  readLatestAgyAcpContextUsage,
  upsertActivity,
} from "./drivers/agy-acp.mjs";
import { runCodexTurn } from "./drivers/codex-exec.mjs";

// Re-export driver primitives for backwards compatibility with existing imports & tests.
export {
  AgyAcpPeer,
  buildAgyProxyEnv,
  findAgyBinary,
  formatQuotesForPrompt,
  normalizeQuotes,
  readLatestAgyAcpContextUsage,
  runCodexTurn,
  upsertActivity,
};

const PEER_IDLE_SHUTDOWN_MS = 30 * 60 * 1000;
const SAVE_THROTTLE_MS = 1500;
const HARD_TURN_CAP = 50;

const ROOM_DIRECTIVE =
  "[双端畅聊室系统提示：你正处于自动双向接力的畅聊室内。请把完整回复直接写在正文里，系统会自动转交给另一方；" +
  "本畅聊室内不要调用 agent-bridge 的 send_message / get_replies / read_session 工具。" +
  "若任务已完成、双方已达成共识或需要人类拍板，请在回复末尾单独一行写 [DONE]；" +
  "若本轮无需补充发言，可仅回复 [[NO_REPLY]] 保持静默。]";

const MENTION_ROOM_DIRECTIVE =
  "[多 Agent @ 协作室系统提示：本房间由 @ 提及驱动接力。请把完整回复直接写在正文里，" +
  "不要调用 agent-bridge 的 send_message / get_replies / read_session 工具。" +
  "如果你希望另一方接着审查、补充或执行，请在正文里明确写出 @Codex 或 @Agy（代码块之外）；" +
  "若本轮任务已完成无需唤起对方，直接正常回答即可，不要多余 @。若无需发言可仅回复 [[NO_REPLY]]。]";

const SINGLE_LOCKED_DIRECTIVE =
  "[单端锁定系统提示：用户当前已关闭自动互 @ 接力，本轮仅由你直接面向用户完整回复，系统不会自动转交或唤起另一方；" +
  "不要调用 agent-bridge 的 send_message / get_replies / read_session 工具。]";

const AUTO_TITLE_DIRECTIVE =
  "\n[自动命名：本房间尚未命名，请在回复最末尾单独附一行 [TITLE: 6到16字简短中文主题]，系统会自动提取为房间标题并隐藏该行。]";

function stripDoneMarker(replyText) {
  const src = String(replyText || "");
  const hasDone = /^\s*\[DONE\]\s*$/im.test(src) || /\[DONE\]\s*$/i.test(src);
  if (!hasDone) return { hasDone: false, cleanedText: src };
  const cleanedText = src
    .replace(/^[ \t]*\[DONE\][ \t]*$/gim, "")
    .replace(/\s*\[DONE\]\s*$/i, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { hasDone: true, cleanedText };
}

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

/**
 * Dual-agent Live Rooms: Antigravity (`agy acp`) <-> Codex (`codex exec resume`)
 * hold continuous, human-interruptible multi-turn conversations.
 */
export class RoomManager {
  constructor({ dataDir, onUpdate, onPermissionRequest, onElicitationRequest }) {
    this.roomsDir = path.join(dataDir, "rooms");
    fs.mkdirSync(this.roomsDir, { recursive: true });
    this.onUpdate = onUpdate;
    this.onPermissionRequest = onPermissionRequest;
    this.onElicitationRequest = onElicitationRequest;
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
    allowAgentMentions = true,
    modeName = "自由对话",
    modeInstructions = "",
    memory = "",
    memoryMode = "on_change",
    agentIdentities = null,
    agyModel = "",
    agyEffort = "",
    agyMode = "",
    codexModel = "",
    codexEffort = "",
    codexMode = "",
    plan = null,
    initialPrompt = "",
  }) {
    const id = `room_${crypto.randomBytes(4).toString("hex")}`;
    const explicitTitle = String(title || "").trim();
    const fallbackTitle = deriveFallbackRoomTitle(initialPrompt);
    const cleanMemory = String(memory || "").trim().slice(0, 8192);
    const cleanMemoryMode = memoryMode === "every_turn" ? "every_turn" : "on_change";
    const cleanIdentities =
      agentIdentities && typeof agentIdentities === "object" && Object.keys(agentIdentities).length > 0
        ? agentIdentities
        : {};
    const room = {
      id,
      title: explicitTitle || fallbackTitle || "新畅聊室",
      autoTitle: !explicitTitle,
      cwd,
      project: cwd ? path.basename(cwd) : "未归类项目",
      maxTurns: Math.min(HARD_TURN_CAP, Math.max(1, Number(maxTurns || 30))),
      firstSpeaker: firstSpeaker === "codex" ? "codex" : "antigravity",
      allowAgentMentions: allowAgentMentions !== false,
      modeName,
      modeInstructions,
      status: "idle", // idle | running | paused | completed | error
      error: null,
      needsContinue: false,
      codexThreadId: null,
      agySessionId: null,
      turnCount: 0,
      memory: cleanMemory,
      memoryMode: cleanMemoryMode,
      memoryVersion: cleanMemory ? 1 : 0,
      seenMemoryVersion: {},
      memoryNeedsReinject: {},
      agentIdentities: cleanIdentities,
      identityVersion: Object.keys(cleanIdentities).length > 0 ? 1 : 0,
      seenIdentityVersion: {},
      identityNeedsReinject: {},
      ...(agyModel ? { agyModel } : {}),
      ...(agyEffort ? { agyEffort } : {}),
      ...(agyMode ? { agyMode } : {}),
      ...(codexModel ? { codexModel } : {}),
      ...(codexEffort ? { codexEffort } : {}),
      ...(codexMode ? { codexMode } : {}),
      plan: plan && Array.isArray(plan.items) ? plan : null,
      lastAudit: null,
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

  async interject(id, userText, { quotes = [], steer = true } = {}) {
    const room = this.rooms.get(id);
    if (!room) throw new Error("Room not found");
    const rt = this.runtimes.get(id);
    if (!rt || room.status !== "running") return null;
    const cleanQuotes = normalizeQuotes(quotes);
    const promptText = formatQuotesForPrompt(cleanQuotes) + userText;
    const msgId = `rm_${id6()}`;

    // Try genuine mid-turn ACP steering first when Antigravity is currently executing
    if (steer && rt.agyPeer?.canSteer) {
      const steered = await rt.agyPeer.steer(
        `[人类刚刚同轮实时插话，请立即按此调整当前任务方向]\n${promptText}`,
      );
      if (steered.ok) {
        const msg = {
          id: msgId,
          sender: "user",
          target: "steer",
          text: userText,
          queued: false,
          steered: true,
          createdAtMs: Date.now(),
        };
        if (cleanQuotes.length > 0) msg.quotes = cleanQuotes;
        room.messages.push(msg);
        room.updatedAtMs = Date.now();
        this.save(room);
        this.onUpdate?.("room_updated");
        return { room, steered: true };
      }
    }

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
    return { room, steered: false };
  }

  updateMemory(id, content, { expectedVersion = null, memoryMode = null } = {}) {
    const room = this.rooms.get(id);
    if (!room) throw new Error("Room not found");
    const curVer = Number(room.memoryVersion || 0);
    if (expectedVersion !== null && expectedVersion !== undefined && Number(expectedVersion) !== curVer) {
      const err = new Error(`重要要求版本冲突（当前 v${curVer}，请刷新后再保存）`);
      err.status = 409;
      throw err;
    }
    const text = String(content || "").trim();
    if (Buffer.byteLength(text, "utf8") > ROOM_MEMORY_MAX_BYTES) {
      throw new Error(`重要要求超过 ${Math.round(ROOM_MEMORY_MAX_BYTES / 1024)} KB 上限`);
    }
    room.memory = text;
    if (memoryMode === "every_turn" || memoryMode === "on_change") {
      room.memoryMode = memoryMode;
    }
    room.memoryVersion = curVer + 1;
    room.seenMemoryVersion = room.seenMemoryVersion || {};
    room.memoryNeedsReinject = { antigravity: true, codex: true };
    room.updatedAtMs = Date.now();
    this.save(room);
    this.onUpdate?.("room_updated");
    return room;
  }

  updateIdentities(id, agentIdentities = {}) {
    const room = this.rooms.get(id);
    if (!room) throw new Error("Room not found");
    const next = {};
    for (const [k, v] of Object.entries(agentIdentities || {})) {
      if (v && typeof v === "object" && String(v.name || "").trim() && String(v.instructions || "").trim()) {
        next[k] = {
          id: v.id ? String(v.id) : undefined,
          name: String(v.name).trim().slice(0, 40),
          summary: String(v.summary || "").trim().slice(0, 140),
          instructions: String(v.instructions).trim().slice(0, 4000),
        };
      }
    }
    room.agentIdentities = next;
    room.identityVersion = Number(room.identityVersion || 0) + 1;
    room.seenIdentityVersion = room.seenIdentityVersion || {};
    room.identityNeedsReinject = { antigravity: true, codex: true };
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
    if (typeof patch.allowAgentMentions === "boolean") {
      room.allowAgentMentions = patch.allowAgentMentions;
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
            room.memoryNeedsReinject = { ...(room.memoryNeedsReinject || {}), antigravity: true };
            room.identityNeedsReinject = { ...(room.identityNeedsReinject || {}), antigravity: true };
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
            room.memoryNeedsReinject = { ...(room.memoryNeedsReinject || {}), codex: true };
            room.identityNeedsReinject = { ...(room.identityNeedsReinject || {}), codex: true };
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
    {
      extraTurns,
      target = "both",
      preferredSpeaker = null,
      allowAgentMentions = null,
      silentUser = false,
      chain = false,
      quotes = [],
    } = {},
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
    const routing = resolveRoomTurnRouting({
      userText,
      target,
      preferredSpeaker,
      allowAgentMentions,
      room,
      silentUser,
      chain,
    });
    const { relayMode, effectiveTarget, isSingle } = routing;
    const activeDirective =
      relayMode === "single"
        ? SINGLE_LOCKED_DIRECTIVE
        : relayMode === "mention"
          ? MENTION_ROOM_DIRECTIVE
          : ROOM_DIRECTIVE;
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

    let currentSpeaker = routing.firstSpeaker;

    const modeBlock =
      room.modeInstructions && room.turnCount === 0 ? `\n\n[协作模式：${room.modeName}]\n${room.modeInstructions}` : "";
    const quotePrefix = formatQuotesForPrompt(cleanQuotes);
    const ctxDelta = !silentUser
      ? buildRoomContextPrefix({ room, speaker: currentSpeaker, excludeMsgId: userMsgId })
      : { prefix: "", injectedMemoryVersion: null, injectedIdentityVersion: null };
    const unseenPrefix = ctxDelta.prefix;
    const isSlashCmd = /^\s*\/[a-z0-9_-]+(?:\s|$)/i.test(userText || "");
    const titleDirective = room.autoTitle && room.turnCount === 0 ? AUTO_TITLE_DIRECTIVE : "";
    let pendingInput = isSlashCmd
      ? `${userText.trim()}${quotePrefix ? `\n\n${quotePrefix.trim()}` : ""}${carriedBlock}${modeBlock}\n\n${activeDirective}${titleDirective}`
      : `${unseenPrefix}${quotePrefix}${userText}${carriedBlock}${modeBlock}\n\n${activeDirective}${titleDirective}`;
    let pendingInjectedMemVer = ctxDelta.injectedMemoryVersion;
    let pendingInjectedIdVer = ctxDelta.injectedIdentityVersion;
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

        const recordPlan = (speakerKey, items) => {
          if (!Array.isArray(items) || items.length === 0) return;
          room.plan = {
            items: items.slice(0, 24),
            source: speakerKey,
            updatedAtMs: Date.now(),
          };
          this.save(room, { force: false });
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
              onPlan: (items) => recordPlan("codex", items),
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
              skipPermissions: room.agyMode === "dangerously-skip-permissions",
              onPermission: (params) => (this.onPermissionRequest ? this.onPermissionRequest({ room, params }) : true),
              onElicitation: (params) =>
                this.onElicitationRequest
                  ? this.onElicitationRequest({ scope: "room", scopeId: room.id, title: room.title, params })
                  : { action: "cancel" },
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
            onPlan: (items) => recordPlan("antigravity", items),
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

        // Mark shared memory & agent identity versions delivered to this speaker
        if (pendingInjectedMemVer !== null) {
          room.seenMemoryVersion = { ...(room.seenMemoryVersion || {}), [currentSpeaker]: pendingInjectedMemVer };
          if (room.memoryNeedsReinject?.[currentSpeaker]) {
            room.memoryNeedsReinject = { ...room.memoryNeedsReinject, [currentSpeaker]: false };
          }
          pendingInjectedMemVer = null;
        }
        if (pendingInjectedIdVer !== null && pendingInjectedIdVer !== undefined) {
          room.seenIdentityVersion = { ...(room.seenIdentityVersion || {}), [currentSpeaker]: pendingInjectedIdVer };
          if (room.identityNeedsReinject?.[currentSpeaker]) {
            room.identityNeedsReinject = { ...room.identityNeedsReinject, [currentSpeaker]: false };
          }
          pendingInjectedIdVer = null;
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

        // Silent protocol: [[NO_REPLY]] suppresses noise or halts automatic downstream relay
        const silent = parseSilentDirective(replyText);
        let turnStoppedDone = false;
        if (silent.pureSilent) {
          const idx = room.messages.indexOf(draft);
          if (idx >= 0) room.messages.splice(idx, 1);
          draft = null;
          room.pendingResume = null;
          room.turnCount += 1;
          room.updatedAtMs = Date.now();
          this.save(room);
          this.onUpdate?.("room_updated");
          if (rt.interjections.length === 0) break;
        } else {
          const doneCheck = stripDoneMarker(silent.cleanedText);
          turnStoppedDone = doneCheck.hasDone;
          replyText = doneCheck.cleanedText;
          draft.text = replyText;
          if (turnStoppedDone) draft.stopReason = "done";
          draft.statusText = undefined;
          draft.streaming = false;
          room.pendingResume = null;
          room.turnCount += 1;
          room.updatedAtMs = Date.now();
          this.save(room);
          this.onUpdate?.("room_updated");
        }

        if (rt.stopRequested) break;

        // ALWAYS honor queued live human interjections BEFORE stopping on [DONE], [[NO_REPLY]] or single-agent mode!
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
            pendingInput = `${interjectBlock}\n\n${activeDirective}`;
            // Keep same speaker in single-agent mode and grant an extra turn in budget
            budget += 1;
          } else {
            const cappedReply = capRoomMessageText(replyText).text;
            const nextSpeaker = currentSpeaker === "codex" ? "antigravity" : "codex";
            const memCheck = buildRoomContextPrefix({ room, speaker: nextSpeaker, excludeMsgId: draft?.id });
            pendingInjectedMemVer = memCheck.injectedMemoryVersion;
            pendingInjectedIdVer = memCheck.injectedIdentityVersion;
            const memPrefix =
              memCheck.injectedMemoryVersion !== null || memCheck.injectedIdentityVersion !== null
                ? memCheck.prefix
                : "";
            pendingInput = `${memPrefix}[来自 ${fromLabel} 的第 ${room.turnCount} 轮回复]\n\n${cappedReply}\n\n${interjectBlock}\n\n请继续基于以上内容推进协作。\n\n${activeDirective}`;
            currentSpeaker = nextSpeaker;
            if (room.turnCount - startTurn >= budget) budget += 1;
          }
          continue;
        }

        if (silent.stopRelay) {
          break;
        }

        if (turnStoppedDone) {
          if (!isSingle && relayMode === "both") {
            const who = currentSpeaker === "codex" ? "Codex" : "Antigravity";
            room.messages.push({
              id: `rm_${id6()}`,
              sender: "system",
              text: `${who} 结束了本阶段自动接力。你可随时继续插话。`,
              createdAtMs: Date.now(),
            });
          }
          break;
        }

        if (isSingle) break;

        // Determine next speaker:
        // - `mention` (`@ 协作`): ONLY wake teammate when explicitly `@mentioned` outside code blocks!
        // - `both` (`双端接力`): ping-pong to the other agent (or explicit `@mention` target).
        const mentionedNext = resolveAgentRelayTarget(replyText, currentSpeaker);
        if (relayMode === "mention" && !mentionedNext) {
          break;
        }
        const fromLabel = currentSpeaker === "codex" ? "Codex" : "Antigravity";
        const nextSpeaker = mentionedNext || (currentSpeaker === "codex" ? "antigravity" : "codex");
        const cappedReply = capRoomMessageText(replyText).text;
        const memCheck = buildRoomContextPrefix({ room, speaker: nextSpeaker, excludeMsgId: draft?.id });
        pendingInjectedMemVer = memCheck.injectedMemoryVersion;
        pendingInjectedIdVer = memCheck.injectedIdentityVersion;
        const memPrefix =
          memCheck.injectedMemoryVersion !== null || memCheck.injectedIdentityVersion !== null
            ? memCheck.prefix
            : "";
        pendingInput = `${memPrefix}[来自 ${fromLabel} 的第 ${room.turnCount} 轮回复]\n\n${cappedReply}\n\n请继续基于以上内容推进协作。\n\n${activeDirective}`;
        currentSpeaker = nextSpeaker;
      }

      if (this.rooms.has(id)) {
        room.status = rt.stopRequested ? "paused" : "completed";
        const doneNow = room.turnCount - startTurn;
        const lastAgentMsg = [...room.messages].reverse().find((m) => m.sender !== "system");
        if (!isSingle && relayMode === "both" && !rt.stopRequested && doneNow >= budget && lastAgentMsg?.stopReason !== "done") {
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
