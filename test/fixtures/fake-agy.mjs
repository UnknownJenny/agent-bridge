#!/usr/bin/env node
// Fake `agy acp` for tests. Behaviour is read live from FAKE_MODE_FILE (normal|slow|fail|hang).
import fs from "node:fs";
import readline from "node:readline";

const mode = () => {
  try {
    return fs.readFileSync(process.env.FAKE_MODE_FILE, "utf8").trim() || "normal";
  } catch {
    return "normal";
  }
};
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.argv[2] !== "acp") process.exit(2);
// Record how we were launched so tests can assert the isolated data dir flag.
if (process.env.FAKE_ARGS_FILE) fs.appendFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify({ argv: process.argv.slice(2), inRoom: process.env.AGENT_BRIDGE_IN_ROOM }) + "\n");

let turn = 0;
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.method === "initialize") return out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (m.method === "session/new") return out({ jsonrpc: "2.0", id: m.id, result: { sessionId: "fake-agy-session" } });
  if (m.method === "session/resume") return out({ jsonrpc: "2.0", id: m.id, result: {} });
  if (m.method === "session/cancel") return process.exit(0);
  if (m.method === "session/prompt") {
    const md = mode();
    turn += 1;
    const prompt = (m.params.prompt || []).map((p) => p.text || "").join("\n");
    if (md === "hang") return; // never answer
    if (md === "slow") await sleep(1500);
    if (md === "permission") {
      out({ jsonrpc: "2.0", id: 9001, method: "session/request_permission", params: { toolCall: { title: "run ls" }, options: [{ optionId: "deny", kind: "reject_once", name: "Deny" }, { optionId: "allow", kind: "allow_once", name: "Allow" }] } });
      return;
    }
    out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-agy-session", update: { sessionUpdate: "tool_call", title: "reading files", status: "in_progress" } } });
    if (md === "fail") {
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-agy-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "⚠ agent executor error: model exploded" } } } });
    } else if (md === "title") {
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-agy-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "好的，已按你的要求分析完成。\n\n[TITLE: 支付对账异常排查]\n[DONE]" } } } });
    } else {
      const flat = prompt.replace(/\s+/g, " ").slice(0, 600);
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-agy-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `AGY#${turn} got: ` } } } });
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-agy-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: flat } } } });
    }
    return out({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });
  }
});
// Permission answers come back as responses with our fake id.
rl.on("line", (line) => {
  try {
    const m = JSON.parse(line);
    if (m.id === 9001 && m.result) {
      const chosen = m.result.outcome?.optionId || m.result.outcome?.outcome;
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-agy-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `PERMISSION=${chosen}` } } } });
      // the pending prompt id is 3 in these tests (initialize=1,new=2,prompt=3)
      out({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } });
    }
  } catch {}
});
