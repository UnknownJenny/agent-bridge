import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 4799;
const TEST_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bridge-test-"));
const BASE = `http://127.0.0.1:${TEST_PORT}`;

async function waitForServer(url, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/state`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Server did not start in time");
}

async function run() {
  const srv = spawn("node", ["server/index.mjs"], {
    cwd: ROOT,
    env: {
      ...process.env,
      AGENT_BRIDGE_PORT: String(TEST_PORT),
      AGENT_BRIDGE_DATA_DIR: TEST_DATA,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    // 1. Server boots & loads modes
    const initState = await waitForServer(BASE);
    assert.ok(initState.modes.length >= 5, "Should load 5 default modes");
    assert.equal(initState.activeModeId, "free");
    console.log("PASS 1: Server booted & loaded", initState.modes.length, "modes");

    // 2. Switch to delegate mode (requires approval)
    const modeRes = await fetch(`${BASE}/api/mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modeId: "delegate" }),
    }).then((r) => r.json());
    assert.equal(modeRes.activeModeId, "delegate");

    // 3. Send message from agy -> peer (should pause for approval)
    const sent = await fetch(`${BASE}/api/messages/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "antigravity:conv-1",
        to: "antigravity:conv-2",
        text: "请帮我跑一下验证",
      }),
    }).then((r) => r.json());
    assert.equal(sent.status, "pending_approval");
    assert.equal(sent.waitsForUser, true);
    assert.ok(fs.existsSync(sent.artifactsDir), "Artifacts dir created");
    console.log("PASS 2: Delegate mode held message for HUD approval:", sent.id);

    // 4. Approve from HUD with edited text
    const approved = await fetch(`${BASE}/api/approvals/${sent.id}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        decision: "approve",
        editedText: "请帮我跑一下验证（已由人工确认）",
      }),
    }).then((r) => r.json());
    assert.equal(approved.ok, true);
    assert.equal(approved.message.status, "waiting_pickup");
    console.log("PASS 3: HUD approval released message");

    // 5. Long-poll get_replies while peer replies asynchronously
    const waitPromise = fetch(
      `${BASE}/api/messages/replies?forPeer=antigravity:conv-1&replyTo=${sent.id}&wait=5`,
    ).then((r) => r.json());

    setTimeout(() => {
      fetch(`${BASE}/api/messages/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          from: "antigravity:conv-2",
          replyTo: sent.id,
          text: "已完成验证，结果 83810205",
          bypassApproval: true,
        }),
      });
    }, 250);

    const replyData = await waitPromise;
    assert.equal(replyData.state, "replied");
    assert.equal(replyData.replies.length, 1);
    assert.match(replyData.replies[0].text, /83810205/);
    console.log("PASS 4: Long-polling get_replies received reply instantly");

    // 6. Verify MCP relay stdio protocol & tools/list + list_modes
    const mcp = spawn("node", ["mcp-relay/index.mjs"], {
      cwd: ROOT,
      env: { ...process.env, AGENT_BRIDGE_URL: BASE, AGENT_BRIDGE_CLIENT: "antigravity" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const rl = readline.createInterface({ input: mcp.stdout });
    const responses = new Map();
    const waiters = new Map();
    rl.on("line", (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined) {
          responses.set(msg.id, msg);
          waiters.get(msg.id)?.(msg);
        }
      } catch {}
    });
    const rpc = (id, method, params = {}) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`RPC ${method} timeout`)), 5000);
        waiters.set(id, (msg) => {
          clearTimeout(t);
          resolve(msg);
        });
        mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });

    const init = await rpc(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "smoke", version: "0.1.0" },
    });
    assert.ok(init.result?.serverInfo?.name === "agent-bridge");
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

    const toolsRes = await rpc(2, "tools/list", {});
    const toolNames = toolsRes.result.tools.map((t) => t.name);
    assert.deepEqual(
      toolNames.sort(),
      [
        "get_replies",
        "list_modes",
        "list_peers",
        "list_watches",
        "read_session",
        "register_peer",
        "send_message",
        "unwatch_peer",
        "watch_peer",
      ],
    );

    const callRes = await rpc(3, "tools/call", {
      name: "list_modes",
      arguments: {},
      _meta: { "antigravity.google/conversation_id": "conv-smoke-1" },
    });
    assert.ok(!callRes.result.isError);
    assert.match(callRes.result.content[0].text, /delegate/);
    mcp.kill();
    console.log("PASS 5: MCP relay stdio handshake & tools/call verified");

    console.log("\nALL SMOKE TESTS PASSED!");
  } finally {
    srv.kill("SIGTERM");
    fs.rmSync(TEST_DATA, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("SMOKE TEST FAILED:", err);
  process.exit(1);
});
