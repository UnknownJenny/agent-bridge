import { cutHeadUtf8, cutTailUtf8, utf8Bytes } from "./handoff.mjs";

export const ROOM_DELTA_MAX_BYTES = 16_384;
export const ROOM_SINGLE_MSG_MAX_BYTES = 4_096;
export const ROOM_MEMORY_MAX_BYTES = 32_768;

export const NO_REPLY_TOKEN = "[[NO_REPLY]]";

const DEFAULT_MENTION_ALIASES = {
  codex: "codex",
  gemini: "antigravity",
  agy: "antigravity",
  antigravity: "antigravity",
  both: "both",
  all: "both",
  双端: "both",
  所有人: "both",
};

/**
 * Strip fenced/inline Markdown code spans before scanning for mentions or directives
 * so code examples (`@Codex`, `[[NO_REPLY]]`) never accidentally wake an agent.
 */
export function stripCodeBlocks(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ");
}

/**
 * Code-block-aware `@mention` parser (supports ASCII `@` and fullwidth `＠`,
 * CJK prose without spaces, and ignores email addresses like `dev@codex.com`).
 */
export function parseRoomMentions(text, aliases = DEFAULT_MENTION_ALIASES) {
  const clean = stripCodeBlocks(text);
  const keys = Object.keys(aliases).sort((a, b) => b.length - a.length);
  if (keys.length === 0) return [];
  const escaped = keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  // Avoid matching inside emails / package names (`foo@codex` or `@codex.com`)
  const re = new RegExp(
    `(?<![a-zA-Z0-9._-])[@＠](${escaped})(?=$|[\\s,，:：。.!！?？)）\\]】;；、])`,
    "gi",
  );
  const found = [];
  let m;
  while ((m = re.exec(clean)) !== null) {
    const mapped = aliases[m[1].toLowerCase()] || aliases[m[1]];
    if (mapped) found.push(mapped);
  }
  return found;
}

/**
 * Unified, intuitive Live Room routing (inspired by CodexHost Group Chat):
 *
 * - `mode === "mention"` (`@ 协作`):
 *     Human `@Agy` / `@Codex` wakes that exact agent first; no `@` continues with
 *     the last speaker (or `room.firstSpeaker` on Turn 0 — NEVER unexpectedly swaps!).
 *     Agent replies can wake the other agent by explicitly `@mention`ing them outside code blocks.
 * - `mode === "both"` (`双端接力`):
 *     Human `@Agy` / `@Codex` sets the FIRST speaker while KEEPING dual-agent relay active
 *     (no longer silently downgrading to single-agent!). No `@` continues with last speaker
 *     (or `room.firstSpeaker` on Turn 0).
 * - `mode === "antigravity" | "codex"` (`只对 Agy` / `只对 Codex`):
 *     Locked single-agent turn (protects the other agent's quota). Explicit human `@Other`
 *     can still address the other agent for a single turn.
 */
export function resolveRoomTurnRouting({
  userText,
  target = "both",
  preferredSpeaker = null,
  allowAgentMentions = true,
  room,
  silentUser = false,
  chain = false,
  aliases = DEFAULT_MENTION_ALIASES,
}) {
  const tokens = !silentUser ? parseRoomMentions(userText, aliases) : [];
  const uniq = Array.from(new Set(tokens));
  const explicitAgents = tokens.filter((t) => t !== "both");
  const hasBothToken = uniq.includes("both") || new Set(explicitAgents).size >= 2;
  const effectiveAllowRelay =
    allowAgentMentions !== undefined && allowAgentMentions !== null
      ? Boolean(allowAgentMentions)
      : room?.allowAgentMentions !== false;

  const lastSpeaker = (() => {
    const last = [...(room?.messages || [])]
      .reverse()
      .find((m) => (m.sender === "codex" || m.sender === "antigravity") && !m.failed);
    return last?.sender || room?.firstSpeaker || "antigravity";
  })();

  const defaultSpeaker =
    preferredSpeaker === "codex" || preferredSpeaker === "antigravity"
      ? preferredSpeaker
      : room?.turnCount === 0
        ? room.firstSpeaker
        : lastSpeaker;

  let relayMode; // "both" | "mention" | "single"
  let effectiveTarget = target;
  let firstSpeaker;

  if (chain && (target === "antigravity" || target === "codex")) {
    relayMode = "both";
    effectiveTarget = "both";
    firstSpeaker = target;
  } else if (target === "mention") {
    // Unified @-collaboration model:
    // - Explicit human `@双端` / `@all` / `@Agy @Codex` -> dual relay (`both`)
    // - `allowAgentMentions === false` -> hard single-turn lock (`single`), never wakes teammate
    // - `allowAgentMentions === true` -> `@mention`-driven relay (`mention`)
    relayMode = hasBothToken ? "both" : effectiveAllowRelay ? "mention" : "single";
    effectiveTarget = relayMode === "single" ? (explicitAgents[0] || defaultSpeaker) : "mention";
    firstSpeaker = explicitAgents[0] || defaultSpeaker;
  } else if (target === "both") {
    relayMode = "both";
    effectiveTarget = "both";
    firstSpeaker = explicitAgents[0] || defaultSpeaker;
  } else {
    // Explicit single-agent target ("antigravity" or "codex")
    if (hasBothToken) {
      relayMode = "both";
      effectiveTarget = "both";
      firstSpeaker = explicitAgents[0] || target;
    } else if (explicitAgents.length === 1) {
      relayMode = "single";
      effectiveTarget = explicitAgents[0];
      firstSpeaker = explicitAgents[0];
    } else {
      relayMode = "single";
      effectiveTarget = target;
      firstSpeaker = target;
    }
  }

  return {
    relayMode,
    effectiveTarget,
    firstSpeaker: firstSpeaker === "codex" ? "codex" : "antigravity",
    isSingle: relayMode === "single",
  };
}

/**
 * In `@ 协作` (`mention`) mode, check whether an agent's reply explicitly `@mentions`
 * a teammate (outside code blocks, ignoring self-mentions) to trigger the next hop.
 */
export function resolveAgentRelayTarget(replyText, selfSpeaker, aliases = DEFAULT_MENTION_ALIASES) {
  const tokens = parseRoomMentions(replyText, aliases);
  for (const t of tokens) {
    if (t !== "both" && t !== selfSpeaker) return t;
  }
  return null;
}

/**
 * Parse `[[NO_REPLY]]` silent protocol from an agent reply:
 * - `pureSilent`: entire reply is just `[[NO_REPLY]]` -> suppress posting while advancing cursor
 * - `stopRelay`: reply contains a standalone `[[NO_REPLY]]` line outside code -> publish cleaned text, do not trigger downstream relay
 */
export function parseSilentDirective(replyText) {
  const raw = String(replyText || "").trim();
  if (!raw) return { pureSilent: false, stopRelay: false, cleanedText: raw };
  if (/^\[\[NO_REPLY\]\]$/i.test(raw)) {
    return { pureSilent: true, stopRelay: true, cleanedText: "" };
  }
  const withoutCode = stripCodeBlocks(raw);
  const hasDirective = /^[ \t]*\[\[NO_REPLY\]\][ \t]*$/im.test(withoutCode);
  if (!hasDirective) {
    return { pureSilent: false, stopRelay: false, cleanedText: raw };
  }
  const cleanedText = raw
    .replace(/^[ \t]*\[\[NO_REPLY\]\][ \t]*$/gim, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return {
    pureSilent: cleanedText.length === 0,
    stopRelay: true,
    cleanedText,
  };
}

/**
 * Truncate a single room message to `singleMsgMaxBytes` (4 KiB default) while keeping
 * both opening context and trailing conclusions/directives.
 */
export function capRoomMessageText(text, maxBytes = ROOM_SINGLE_MSG_MAX_BYTES) {
  const s = String(text || "").trim();
  if (utf8Bytes(s) <= maxBytes) return { text: s, truncated: false };
  const notice = "\n…(单条消息超过 4 KB 预算，中间部分已省略)…\n";
  const half = Math.max(256, Math.floor((maxBytes - utf8Bytes(notice)) / 2));
  const head = cutHeadUtf8(s, half, "");
  const tail = cutTailUtf8(s, half, "");
  return { text: `${head}${notice}${tail}`, truncated: true };
}

/**
 * Build a lightweight, cursor-based delta + shared memory block for a Live Room speaker.
 *
 * - Injects `<room_memory version="N">` ONLY when:
 *     1) speaker has never seen the current `memoryVersion`, OR
 *     2) speaker just underwent `/compact` (`memoryNeedsReinject[speaker] === true`).
 * - Packs unread messages since `speaker` last spoke within `maxBytes` (16 KiB default),
 *   capping each individual message at `singleMsgMaxBytes` (4 KiB) and prepending a compact
 *   omission notice if older unread messages had to be skipped.
 */
export function buildRoomContextPrefix({
  room,
  speaker,
  excludeMsgId = null,
  maxBytes = ROOM_DELTA_MAX_BYTES,
  singleMsgMaxBytes = ROOM_SINGLE_MSG_MAX_BYTES,
}) {
  const sections = [];
  let budget = maxBytes;

  // 0. Per-Agent Identity / Role Card (incremental versioned injection + post-compact recovery)
  const identities = room?.agentIdentities && typeof room.agentIdentities === "object" ? room.agentIdentities : null;
  const ownId = identities?.[speaker];
  const idVersion = Number(room?.identityVersion || 0);
  const seenIdVersions = room?.seenIdentityVersion || {};
  const needsIdReinject = Boolean(room?.identityNeedsReinject?.[speaker]);
  const shouldInjectIdentity =
    Boolean(ownId && String(ownId.instructions || "").trim()) &&
    (seenIdVersions[speaker] !== idVersion || needsIdReinject);

  let injectedIdentityVersion = null;
  if (shouldInjectIdentity) {
    const otherKey = speaker === "codex" ? "antigravity" : "codex";
    const otherLabel = otherKey === "codex" ? "Codex" : "Antigravity";
    const otherId = identities?.[otherKey];
    const partnerLine =
      otherId && otherId.name
        ? `\n你的搭档 ${otherLabel} 当前身份为「${otherId.name}」${otherId.summary ? `（${otherId.summary}）` : ""}，协作时请各司其职。`
        : "";
    const cappedInst = cutHeadUtf8(
      String(ownId.instructions || "").trim(),
      Math.min(2_048, Math.floor(budget * 0.25)),
      "\n…(身份说明已截断)",
    );
    const idBlock = `<agent_identity role="${String(ownId.name || "自定义角色").replace(/"/g, "'")}" version="${idVersion}">\n${cappedInst}${partnerLine}\n</agent_identity>`;
    sections.push(idBlock);
    budget = Math.max(1024, budget - utf8Bytes(idBlock) - 8);
    injectedIdentityVersion = idVersion;
  }

  // 1. Versioned shared room memory / pinned requirements
  //    - `on_change` (default): inject only on version bump or after `/compact`
  //    - `every_turn`: re-inject every turn (capped concisely at 2 KB) so long threads never forget
  const memoryText = String(room?.memory || "").trim();
  const memVersion = Number(room?.memoryVersion || 0);
  const seenVersions = room?.seenMemoryVersion || {};
  const needsReinject = Boolean(room?.memoryNeedsReinject?.[speaker]);
  const everyTurn = room?.memoryMode === "every_turn";
  const shouldInjectMemory =
    memoryText.length > 0 && (everyTurn || seenVersions[speaker] !== memVersion || needsReinject);

  let injectedMemoryVersion = null;
  if (shouldInjectMemory) {
    const memCap = everyTurn ? Math.min(2_048, Math.floor(budget * 0.25)) : Math.min(4_096, Math.floor(budget * 0.35));
    const cappedMem = cutHeadUtf8(
      memoryText,
      memCap,
      "\n…(重要要求已截断)",
    );
    const block = `<room_memory version="${memVersion}">\n${cappedMem}\n</room_memory>`;
    sections.push(block);
    budget = Math.max(1024, budget - utf8Bytes(block) - 8);
    injectedMemoryVersion = memVersion;
  }

  // 2. Unread messages from other senders since `speaker` last spoke
  const msgs = Array.isArray(room?.messages) ? room.messages : [];
  let lastOwnIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.sender === speaker && !m.streaming && !m.failed) {
      lastOwnIdx = i;
      break;
    }
  }
  const unread = msgs
    .slice(lastOwnIdx + 1)
    .filter(
      (m) =>
        m.id !== excludeMsgId &&
        m.sender !== "system" &&
        !m.streaming &&
        !m.silent &&
        String(m.text || "").trim().length > 0,
    );

  let omittedCount = 0;
  if (unread.length > 0) {
    const packed = [];
    for (let i = unread.length - 1; i >= 0; i--) {
      const m = unread[i];
      const who =
        m.sender === "user" ? "用户" : m.sender === "codex" ? "Codex" : "Antigravity";
      const { text } = capRoomMessageText(m.text, singleMsgMaxBytes);
      const entry = `【${who}】${text}`;
      const cost = utf8Bytes(entry) + 4;
      if (packed.length > 0 && cost > budget) {
        omittedCount = i + 1;
        break;
      }
      if (packed.length === 0 && cost > budget) {
        packed.unshift(`【${who}】${cutTailUtf8(text, Math.max(512, budget - 32))}`);
        omittedCount = i;
        break;
      }
      packed.unshift(entry);
      budget -= cost;
    }
    const omitLine =
      omittedCount > 0 ? `(另有 ${omittedCount} 条较早的未读消息因 16 KB 上下文预算已省略)\n` : "";
    sections.push(`[畅聊室期间新增对话，供你同步上下文]\n${omitLine}${packed.join("\n\n")}`);
  }

  return {
    prefix: sections.length > 0 ? `${sections.join("\n\n")}\n\n` : "",
    injectedMemoryVersion,
    injectedIdentityVersion,
    omittedCount,
  };
}
