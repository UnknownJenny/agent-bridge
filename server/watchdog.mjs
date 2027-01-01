import { buildHandoffPackage } from "./handoff.mjs";
import { getGitFileDiff, getGitStatus } from "./git-diff.mjs";
import { AgyAcpPeer, findAgyBinary } from "./drivers/agy-acp.mjs";
import { runCodexTurn } from "./drivers/codex-exec.mjs";

const AUDIT_DIFF_MAX_CHARS = 4500;

/**
 * Convert a LiveRoom's message stream into normalized turns for the deterministic
 * 16 KB handoff packer (shared between Cross-Harness Handoff, Fresh Room Compaction,
 * and Independent Watchdog Audits).
 */
export function roomMessagesToTurns(messages = []) {
  const turns = [];
  for (const m of messages || []) {
    if (!m || m.sender === "system" || m.streaming) continue;
    const text = String(m.text || "").trim();
    if (!text && !(m.activities || []).length) continue;
    if (m.sender === "user") {
      turns.push({ role: "user", text });
    } else {
      const label = m.sender === "codex" ? "Codex" : "Antigravity";
      turns.push({
        role: "assistant",
        text: `[${label}]\n${text}`,
        activities: (m.activities || []).map((a) => `${a.title}${a.status === "failed" ? " (FAILED)" : ""}`),
      });
    }
  }
  return turns;
}

/**
 * Build a clean-context Watchdog Audit prompt (strictly bounded, zero drift pollution).
 * Gives an isolated read-only auditor:
 *   1. Original goal + recent turns (via 16 KB deterministic packer)
 *   2. Pinned Guardrails (`room.memory`)
 *   3. Current native Plan checklist
 *   4. Current workspace Git changes (status + diff excerpt)
 */
export function buildWatchdogAuditBrief(room, { auditor = "codex", focus = "" } = {}) {
  const worker = auditor === "codex" ? "antigravity" : "codex";
  const packed = buildHandoffPackage({
    sourcePeer: {
      id: room.id,
      client: worker,
      title: room.title,
      cwd: room.cwd,
    },
    rawTurns: roomMessagesToTurns(room.messages),
    targetClient: auditor,
    maxBytes: 9 * 1024,
  });

  const guardrails = String(room.memory || "").trim();
  const planItems = Array.isArray(room.plan?.items) ? room.plan.items : [];
  const planBlock = planItems.length
    ? planItems
        .map((it) => `- [${it.status === "completed" ? "x" : it.status === "in_progress" ? "~" : " "}] ${it.content}`)
        .join("\n")
    : "";

  let gitBlock = "";
  if (room.cwd) {
    try {
      const st = getGitStatus(room.cwd);
      if (st?.isGitRepo && st.files?.length > 0) {
        const fileList = st.files
          .slice(0, 20)
          .map((f) => `${f.status} ${f.path}`)
          .join("\n");
        let diffExcerpt = "";
        for (const f of st.files.slice(0, 5)) {
          const d = getGitFileDiff(room.cwd, f.path);
          if (d?.diff) {
            diffExcerpt += `\n--- ${f.path} ---\n${d.diff}`;
            if (diffExcerpt.length >= AUDIT_DIFF_MAX_CHARS) break;
          }
        }
        gitBlock = `当前工作区变更 (${st.files.length} 个文件):\n${fileList}${
          diffExcerpt ? `\n\n部分 Diff 摘要:\n${diffExcerpt.slice(0, AUDIT_DIFF_MAX_CHARS)}` : ""
        }`;
      }
    } catch {}
  }

  return [
    "你是独立的只读质检监工（Watchdog Auditor），拥有零污染的全新上下文。请严厉但精炼地核验执行方是否偏离原始目标或触碰置顶红线。",
    "不要修改任何文件，不要客套寒暄。",
    "",
    "请严格按以下格式输出（总字数控制在 280 字以内）：",
    "第一行必须且仅写：[VERDICT: PASS] 或 [VERDICT: WARN] 或 [VERDICT: BLOCK]",
    "随后分条列出：",
    "- **结论**：一句话总评",
    "- **红线与目标核验**：逐条对照是否满足/偏离",
    "- **建议动作**：若有偏离或未完项，指出最关键的 1-2 步",
    focus ? `\n本次人类特别关注的抽检重点：${focus}` : "",
    guardrails ? `\n<pinned_guardrails>\n${guardrails}\n</pinned_guardrails>` : "",
    planBlock ? `\n<current_plan>\n${planBlock}\n</current_plan>` : "",
    gitBlock ? `\n<workspace_diff>\n${gitBlock}\n</workspace_diff>` : "",
    "",
    packed.prompt,
  ]
    .filter(Boolean)
    .join("\n");
}

export function parseWatchdogVerdict(rawText = "") {
  const src = String(rawText || "").trim();
  let verdict = "WARN";
  const m = src.match(/\[VERDICT\s*[:：]\s*(PASS|WARN|BLOCK)\s*\]/i);
  if (m) verdict = m[1].toUpperCase();
  const summary = src
    .replace(/^[ \t]*\[VERDICT\s*[:：]\s*(?:PASS|WARN|BLOCK)\s*\][ \t]*\r?\n?/im, "")
    .trim();
  return { verdict, summary: summary || src };
}

/**
 * Execute an isolated, read-only, zero-history-pollution Watchdog Audit on the opposite agent.
 * Never mutates the room's main `agySessionId` or `codexThreadId`.
 */
export async function runWatchdogAudit(room, { auditor = "", focus = "", model = "" } = {}) {
  const lastAgent = [...(room.messages || [])]
    .reverse()
    .find((m) => (m.sender === "codex" || m.sender === "antigravity") && !m.streaming)?.sender;
  const resolvedAuditor =
    auditor === "codex" || auditor === "antigravity"
      ? auditor
      : lastAgent === "codex"
        ? "antigravity"
        : "codex";

  const prompt = buildWatchdogAuditBrief(room, { auditor: resolvedAuditor, focus });
  let rawReply = "";

  if (resolvedAuditor === "codex") {
    const res = await runCodexTurn({
      cwd: room.cwd || process.cwd(),
      threadId: null, // ALWAYS isolated clean context!
      model: model || room.codexModel || "",
      reasoningEffort: "medium",
      sandboxMode: "read-only",
      text: prompt,
    });
    rawReply = res.text || "";
  } else {
    const agyBin = findAgyBinary();
    if (!agyBin) {
      throw new Error("未检测到 agy CLI，无法用 Antigravity 抽检");
    }
    const peer = new AgyAcpPeer({
      cwd: room.cwd || process.cwd(),
      agyBin,
      resumeSessionId: null, // ALWAYS isolated clean context!
      allowNewFallback: true,
      inRoom: true,
      onPermission: () => false, // Read-only audit: deny mutations
      onElicitation: () => ({ action: "cancel" }),
    });
    try {
      await peer.ensureStarted();
      await peer.applyConfig({
        model: model || room.agyModel || "",
        effort: "medium",
        mode: "plan",
      });
      rawReply = await peer.prompt(prompt);
    } finally {
      peer.stop();
    }
  }

  const parsed = parseWatchdogVerdict(rawReply);
  return {
    verdict: parsed.verdict, // PASS | WARN | BLOCK
    auditor: resolvedAuditor,
    summary: parsed.summary,
    turnCount: room.turnCount || 0,
    createdAtMs: Date.now(),
  };
}

/**
 * Build a fresh-room compaction seed prompt (for "一键瘦身续跑") using the
 * deterministic 16 KB handoff packer while preserving pinned guardrails & plan.
 */
export function buildFreshRoomCompactionPrompt(
  room,
  { targetSpeaker = "antigravity", note = "" } = {},
) {
  const packed = buildHandoffPackage({
    sourcePeer: {
      id: room.id,
      client: room.firstSpeaker || "antigravity",
      title: room.title,
      cwd: room.cwd,
    },
    rawTurns: roomMessagesToTurns(room.messages),
    targetClient: targetSpeaker,
    note: String(note || "").trim(),
  });
  const extraNote = String(note || "").trim();
  return {
    prompt: `${packed.prompt}\n\n[上下文已自动瘦身续跑：以上是原对话「${room.title}」（共 ${room.turnCount || 0} 轮）的 16 KB 压缩交接上下文。${extraNote ? `\n人类本次补充说明：${extraNote}` : ""}\n请先用 3 行确认你已掌握当前进度与要求，然后等待或直接继续下一步任务。]`,
    byteLength: packed.byteLength,
    totalTurns: packed.totalTurns,
    includedTurns: packed.includedTurns,
  };
}
