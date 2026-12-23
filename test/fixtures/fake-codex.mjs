#!/usr/bin/env node
// Fake `codex exec --json` for tests. Behaviour read live from FAKE_MODE_FILE
// (normal|slow|fail|reconnect|done). "done" appends [DONE] to the reply.
import fs from "node:fs";

const mode = () => {
  try {
    return fs.readFileSync(process.env.FAKE_MODE_FILE, "utf8").trim() || "normal";
  } catch {
    return "normal";
  }
};
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const args = process.argv.slice(2);
if (process.env.FAKE_ARGS_FILE) fs.appendFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify({ codexArgv: args }) + "\n");
const resumeIdx = args.indexOf("resume");
const threadId = resumeIdx >= 0 ? args[args.length - 2] : "fake-codex-thread";

let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", async () => {
  const md = mode();
  out({ type: "thread.started", thread_id: threadId });
  out({ type: "item.completed", item: { id: "item_0", type: "error", message: "Codex is ignoring 4 unrecognized configuration settings.", severity: "warning" } });
  out({ type: "turn.started" });
  if (md === "reconnect") {
    for (let i = 2; i <= 5; i++) out({ type: "error", message: `Reconnecting... ${i}/5 (request timed out)` });
    process.exit(1);
  }
  if (md === "fail") {
    out({ type: "turn.failed", error: { message: "codex exploded" } });
    process.exit(1);
  }
  if (md === "slow") await sleep(1500);
  const flat = input.replace(/\s+/g, " ").slice(0, 600);
  out({ type: "item.completed", item: { id: "item_1", type: "agent_message", text: `CODEX(${threadId}) got: ${flat}${md === "done" ? "\n\n[DONE]" : ""}` } });
  out({ type: "turn.completed", usage: {} });
});
