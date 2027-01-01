import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { getCodexContextWindow } from "../model-catalog.mjs";
import { IDLE_TIMEOUT_MS, WATCHDOG_TICK_MS } from "./agy-acp.mjs";

const CODEX_BIN = process.env.CODEX_BIN || "codex";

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
  onPlan,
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
    const messages = [];
    const reasoningItems = new Map();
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
          } else if (item.type === "todo_list" && Array.isArray(item.items)) {
            const normalized = item.items
              .map((t) => ({
                content: String(t?.text || t?.content || t?.title || "").trim(),
                status:
                  t?.completed === true || t?.status === "completed" || t?.status === "done"
                    ? "completed"
                    : t?.status === "in_progress"
                      ? "in_progress"
                      : "pending",
              }))
              .filter((e) => e.content)
              .slice(0, 24);
            if (normalized.length > 0) onPlan?.(normalized);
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
