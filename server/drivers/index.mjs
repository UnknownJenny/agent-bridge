import {
  compactAntigravityNativeSession,
  discoverAntigravitySessions,
  isAntigravityNativeRunning,
  readAntigravityTranscript,
  resolveAntigravitySessionLocation,
  sendAntigravityNativeMessage,
  shutdownAntigravityNativePeers,
  startAntigravitySession,
  stopAntigravityNativeSession,
  updateAntigravityConversation,
} from "../antigravity-driver.mjs";
import { antigravityHistoryRequest } from "../agy-sqlite-history.mjs";
import {
  archiveCodexThread,
  codexHistoryRequest,
  compactCodexThread,
  deleteCodexThread,
  discoverCodexThreads,
  enqueueCodexMessage,
  readCodexTranscript,
  startCodexThread,
  unarchiveCodexThread,
  wakeCodexDesktopThread,
} from "../codex-driver.mjs";
import { findAgyBinary } from "./agy-acp.mjs";

/**
 * Lightweight Harness Driver Registry.
 *
 * Adding a new harness (e.g. Claude Code, Pi, OpenCode) requires implementing ONE
 * flat driver object and calling `registerDriver(...)` here — zero `if (client === ...)`
 * branching across `index.mjs`, `native-history.mjs`, or `handoff`.
 */
const registry = new Map();

export function registerDriver(driver) {
  if (!driver?.id) throw new Error("Driver requires an id");
  registry.set(driver.id, driver);
  return driver;
}

export function getDriver(clientId) {
  return registry.get(String(clientId || "")) || null;
}

export function listDrivers() {
  return Array.from(registry.values());
}

/** Build mention alias lookup map dynamically from all registered drivers. */
export function buildMentionAliasMap() {
  const map = { both: "both", all: "both", 双端: "both", 所有人: "both" };
  for (const d of registry.values()) {
    map[d.id.toLowerCase()] = d.id;
    for (const alias of d.mentionAliases || []) {
      map[String(alias).toLowerCase()] = d.id;
    }
  }
  return map;
}

registerDriver({
  id: "codex",
  label: "Codex",
  mentionAliases: ["codex"],
  discover: (limit, opts) => discoverCodexThreads(limit, opts),
  readTranscript: (sessionId, maxTurns, maxChars, opts) =>
    readCodexTranscript(sessionId, maxTurns, maxChars, opts),
  isRunning: () => false,
  startSession: ({ cwd, title, text, model, effort, mode }) =>
    startCodexThread({ cwd, title, text, model, effort, sandbox: mode }),
  compact: (sessionId, { cwd } = {}) => compactCodexThread(sessionId, { cwd }),
  archive: (sessionId) => archiveCodexThread(sessionId),
  unarchive: (sessionId) => unarchiveCodexThread(sessionId),
  deleteSession: (sessionId) => deleteCodexThread(sessionId),
  history: {
    capabilities: { fork: true, turns: true, revert: true, forkAtTurn: true },
    request: (peer, action, options) =>
      codexHistoryRequest(peer.sessionId, action, { ...options, cwd: peer.cwd }),
  },
  deliverNative: async ({ msg, envelope, targetSessionId }) => {
    if (!targetSessionId || targetSessionId === "codex") return null;
    const res = await enqueueCodexMessage({
      threadId: targetSessionId,
      messageId: msg.id,
      text: envelope,
      images: Array.isArray(msg.images) ? msg.images : [],
    });
    if (res.delivered === true) {
      wakeCodexDesktopThread(targetSessionId);
      return { status: "queued_in_codex", delivery: res };
    }
    return {
      status: res.delivered === null ? "uncertain" : "mailbox_only",
      delivery: res,
    };
  },
});

registerDriver({
  id: "antigravity",
  label: "Antigravity",
  mentionAliases: ["agy", "gemini", "antigravity"],
  discover: (limit, opts) => discoverAntigravitySessions(limit, opts),
  readTranscript: (sessionId, maxTurns, maxChars, opts) =>
    readAntigravityTranscript(sessionId, maxTurns, maxChars, opts),
  isRunning: (sessionId) => isAntigravityNativeRunning(sessionId),
  startSession: ({
    cwd,
    title,
    text,
    projectId,
    model,
    effort,
    mode,
    appDataDir,
    onStream,
    onPermission,
    onElicitation,
    onDone,
  }) =>
    startAntigravitySession({
      cwd,
      title,
      text,
      projectId,
      model,
      effort,
      mode,
      appDataDir,
      onStream,
      onPermission,
      onElicitation,
      onDone,
    }),
  stopNative: (sessionId) => stopAntigravityNativeSession(sessionId),
  compact: (sessionId, opts) =>
    compactAntigravityNativeSession({ conversationId: sessionId, ...opts }),
  updateAnnotations: (sessionId, annotations) =>
    updateAntigravityConversation(sessionId, annotations),
  shutdown: () => shutdownAntigravityNativePeers(),
  history: {
    capabilities: { fork: true, turns: true, revert: true, forkAtTurn: true },
    request: (peer, action, options) => antigravityHistoryRequest(peer, action, options),
  },
  deliverNative: async ({
    msg,
    envelope,
    target,
    targetSessionId,
    onStream,
    onPermission,
    onElicitation,
    onAsyncDone,
  }) => {
    if (!targetSessionId || targetSessionId === "antigravity" || !findAgyBinary()) return null;
    const loc = resolveAntigravitySessionLocation(targetSessionId);
    if (!loc) return null;

    const isHumanDirect =
      msg.fromPeerId === "user:workbench" || msg.fromPeerId === "user:hud";
    const promptText = isHumanDirect ? msg.text : envelope;

    if (isAntigravityNativeRunning(targetSessionId)) {
      if (msg.steer) {
        const steeredRes = await sendAntigravityNativeMessage({
          conversationId: targetSessionId,
          text: promptText,
          cwd: target?.cwd || "",
          appDataDir: target?.appDataDir || loc.appDataDir,
          steer: true,
          onStream,
        });
        if (steeredRes.ok && steeredRes.steered) {
          return { status: "steered_to_agy", delivery: steeredRes };
        }
      }
      return {
        status: "delivery_conflict",
        delivery: {
          delivered: false,
          method: "agy-acp-resume",
          reason: "该原生 Antigravity 对话正在回复中，请等本轮结束或先停止后再发送。",
        },
      };
    }

    void sendAntigravityNativeMessage({
      conversationId: targetSessionId,
      text: promptText,
      cwd: target?.cwd || "",
      appDataDir: target?.appDataDir || loc.appDataDir,
      model: msg.model || "",
      effort: msg.effort || "",
      mode: msg.mode || "",
      quotes: Array.isArray(msg.quotes) ? msg.quotes : [],
      onStream,
      onPermission,
      onElicitation,
      onDone: (res) =>
        onAsyncDone?.({
          status: res.ok ? "delivered_to_agy" : "delivery_failed",
          delivery: {
            delivered: Boolean(res.ok),
            method: "agy-acp-resume",
            appDataDir: loc.appDataDir,
            source: loc.source,
            reason: res.ok
              ? "已通过 agy acp 注入原厂会话并同步保存。"
              : res.error || "原生 Antigravity 注入失败",
          },
          ok: Boolean(res.ok),
        }),
    });

    return {
      status: "delivering",
      delivery: {
        delivered: true,
        method: "agy-acp-resume",
        appDataDir: loc.appDataDir,
        source: loc.source,
        reason: `已通过 agy acp 挂接原厂会话（${loc.source === "cli" ? "CLI" : "Desktop"}），正在流式回复并同步回原厂。`,
      },
    };
  },
});
