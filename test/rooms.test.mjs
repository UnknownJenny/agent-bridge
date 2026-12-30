import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const FAKE_AGY = path.join(__dirname, "fixtures", "fake-agy.mjs");
const FAKE_CODEX = path.join(__dirname, "fixtures", "fake-codex.mjs");

let portCounter = 4810;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer(extraEnv = {}, prepare) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-rooms-test-"));
  const modeFile = path.join(dataDir, "mode.txt");
  const argsFile = path.join(dataDir, "args.log");
  fs.writeFileSync(modeFile, "normal");
  prepare?.(dataDir);
  const port = portCounter++;
  const proc = spawn("node", ["server/index.mjs"], {
    cwd: ROOT,
    env: {
      ...process.env,
      AGENT_BRIDGE_PORT: String(port),
      AGENT_BRIDGE_HOST: "127.0.0.1",
      AGENT_BRIDGE_DATA_DIR: dataDir,
      AGY_BIN: FAKE_AGY,
      CODEX_BIN: FAKE_CODEX,
      FAKE_MODE_FILE: modeFile,
      FAKE_ARGS_FILE: argsFile,
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  proc.stdout.on("data", (d) => (log += d));
  proc.stderr.on("data", (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${base}/api/state`)).ok) break;
    } catch {}
    await sleep(100);
  }
  const api = async (p, opts = {}) => {
    const r = await fetch(base + p, { headers: { "Content-Type": "application/json" }, ...opts });
    return { status: r.status, body: await r.json() };
  };
  const post = (p, body = {}) => api(p, { method: "POST", body: JSON.stringify(body) });
  const rooms = async () => (await api("/api/rooms")).body.rooms;
  const room = async (id) => (await rooms()).find((r) => r.id === id);
  const waitRoom = async (id, pred, label, timeoutMs = 15000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const r = await room(id);
      if (r && pred(r)) return r;
      await sleep(100);
    }
    const r = await room(id);
    throw new Error(`timeout waiting for: ${label}\nroom=${JSON.stringify(r, null, 1)?.slice(0, 1500)}\nserver log:\n${log.slice(-800)}`);
  };
  const stop = () => {
    try {
      proc.kill("SIGTERM");
    } catch {}
    try {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {}
  };
  return { base, dataDir, modeFile, argsFile, api, post, rooms, room, waitRoom, stop, log: () => log };
}

const setMode = (s, m) => fs.writeFileSync(s.modeFile, m);
const texts = (r, sender) => r.messages.filter((m) => m.sender === sender).map((m) => m.text);
const results = [];
const test = async (name, fn) => {
  try {
    await fn();
    results.push([name, true]);
    console.log(`PASS  ${name}`);
  } catch (e) {
    results.push([name, false]);
    console.log(`FAIL  ${name}\n${e.stack || e}\n`);
  }
};

await test("1. relay: agy -> codex, codex [DONE] ends loop; agy launched with isolated data dir", async () => {
  const s = await startServer();
  try {
    setMode(s, "done"); // fake codex appends [DONE]
    const { body } = await s.post("/api/rooms", { cwd: os.tmpdir(), text: "hello-room", firstSpeaker: "antigravity" });
    const r = await s.waitRoom(body.room.id, (x) => x.status === "completed", "completed");
    assert.equal(r.turnCount, 2);
    assert.match(texts(r, "antigravity")[0], /AGY#1 got: .*hello-room/);
    assert.match(texts(r, "codex")[0], /CODEX\(.*\) got: .*AGY#1 got/, "agy reply must be handed to codex");
    const codexReply = r.messages.find((m) => m.sender === "codex");
    assert.equal(codexReply?.stopReason, "done", "structured stopReason recorded on codex turn");
    assert.ok(!/\[DONE\]\s*$/.test(codexReply?.text || ""), "trailing [DONE] marker stripped from displayed text");
    assert.ok(r.messages.some((m) => m.sender === "system" && /自动接力/.test(m.text)), "relay end system note");
    assert.ok(r.messages.every((m) => !m.streaming), "no stuck streaming drafts");
    assert.equal(r.codexThreadId, "fake-codex-thread");
    const launched = fs.readFileSync(s.argsFile, "utf8");
    assert.match(launched, /"acp","--app-data-dir","antigravity-agent-bridge"/, "isolated agy data dir");
    assert.match(launched, /"--process-per-session"/, "process-per-session isolation enabled");
    assert.match(launched, /"inRoom":"1"/, "room guard env passed to agy");
    assert.match(launched, /mcp_servers\.agent-bridge\.enabled=false/, "codex agent-bridge MCP disabled in room");
  } finally {
    s.stop();
  }
});

await test("2. live interjection is merged into the very next handoff", async () => {
  const s = await startServer();
  try {
    setMode(s, "slow");
    const { body } = await s.post("/api/rooms", { cwd: os.tmpdir(), text: "start-task", firstSpeaker: "antigravity" });
    const id = body.room.id;
    await s.waitRoom(id, (x) => x.status === "running", "running");
    const inj = await s.post(`/api/rooms/${id}/message`, { text: "INTERJECT-XYZ" });
    assert.equal(inj.body.interjected, true);
    setMode(s, "done");
    const r = await s.waitRoom(id, (x) => x.status === "completed", "completed", 20000);
    assert.match(texts(r, "codex")[0], /INTERJECT-XYZ/, "codex must see the human interjection");
  } finally {
    s.stop();
  }
});

await test("3. pause is not an error; draft is finalized; 继续接力 resumes", async () => {
  const s = await startServer();
  try {
    setMode(s, "slow");
    const { body } = await s.post("/api/rooms", { cwd: os.tmpdir(), text: "long-task", firstSpeaker: "antigravity" });
    const id = body.room.id;
    await s.waitRoom(id, (x) => x.status === "running", "running");
    await s.post(`/api/rooms/${id}/stop`);
    const r = await s.waitRoom(id, (x) => x.status === "paused", "paused", 10000);
    assert.equal(r.error, null, "pause must not set an error");
    assert.ok(r.messages.every((m) => !m.streaming), "no stuck streaming drafts after pause");
    assert.ok(!r.messages.some((m) => m.sender === "system" && /运行中断/.test(m.text)), "no failure banner on pause");
    setMode(s, "done");
    const first = (await s.room(id)).messages.find((m) => m.sender === "antigravity" && !m.failed);
    if (first) {
      const cont = await s.post(`/api/rooms/${id}/continue`);
      assert.equal(cont.body.ok, true);
      await s.waitRoom(id, (x) => x.status === "completed" || x.status === "paused", "continued", 15000);
    }
  } finally {
    s.stop();
  }
});

await test("4. agy failure: keeps partial, no stuck 思考中, error is clear, retry works", async () => {
  const s = await startServer();
  try {
    setMode(s, "fail");
    const { body } = await s.post("/api/rooms", { cwd: os.tmpdir(), text: "boom-task", firstSpeaker: "antigravity" });
    const id = body.room.id;
    const r = await s.waitRoom(id, (x) => x.status === "error", "error");
    assert.match(r.error, /模型调用失败/);
    assert.ok(r.messages.every((m) => !m.streaming), "no stuck streaming draft");
    assert.ok(r.messages.find((m) => m.sender === "antigravity")?.failed, "draft flagged failed");
    assert.equal(r.needsContinue, true);
    setMode(s, "done");
    const retry = await s.post(`/api/rooms/${id}/message`, { text: "try again", target: "both" });
    assert.equal(retry.body.ok, true);
    const ok = await s.waitRoom(id, (x) => x.status === "completed", "recovered", 15000);
    assert.ok(texts(ok, "codex").length >= 1);
  } finally {
    s.stop();
  }
});

await test("5. codex 'Reconnecting' is shown as a clear error pointing to doctor (not hang)", async () => {
  const s = await startServer();
  try {
    setMode(s, "reconnect");
    const { body } = await s.post("/api/rooms", { cwd: os.tmpdir(), text: "x", firstSpeaker: "codex" });
    const r = await s.waitRoom(body.room.id, (x) => x.status === "error", "error");
    assert.match(r.error, /doctor/);
    assert.ok(r.messages.every((m) => !m.streaming));
  } finally {
    s.stop();
  }
});

await test("6. silent hang is cut by the idle watchdog (not by an absolute timer)", async () => {
  const s = await startServer({ AGENT_BRIDGE_IDLE_TIMEOUT_MS: "1500" });
  try {
    setMode(s, "hang");
    const { body } = await s.post("/api/rooms", { cwd: os.tmpdir(), text: "hang", firstSpeaker: "antigravity" });
    const r = await s.waitRoom(body.room.id, (x) => x.status === "error", "idle timeout", 20000);
    assert.match(r.error, /无任何响应/);
  } finally {
    s.stop();
  }
});

await test("7. restart recovery: stuck 'running/typing' rooms are repaired on boot", async () => {
  const s = await startServer({}, (dir) => {
    fs.mkdirSync(path.join(dir, "rooms"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "rooms", "room_crash.json"),
      JSON.stringify({
        id: "room_crash", title: "crashed", cwd: os.tmpdir(), project: "t", maxTurns: 30, firstSpeaker: "antigravity",
        status: "running", error: null, codexThreadId: null, agySessionId: null, turnCount: 1,
        messages: [
          { id: "a", sender: "user", text: "q", createdAtMs: 1 },
          { id: "b", sender: "antigravity", text: "partial answer so far", streaming: true, createdAtMs: 2 },
        ],
        createdAtMs: 1, updatedAtMs: 2,
      }),
    );
  });
  try {
    const r = await s.room("room_crash");
    assert.equal(r.status, "paused");
    assert.equal(r.needsContinue, true);
    const draft = r.messages.find((m) => m.id === "b");
    assert.equal(draft.streaming, false);
    assert.match(draft.text, /partial answer so far/, "partial content preserved");
  } finally {
    s.stop();
  }
});

await test("8. deleting a running room kills it and never resurrects the file", async () => {
  const s = await startServer();
  try {
    setMode(s, "slow");
    const { body } = await s.post("/api/rooms", { cwd: os.tmpdir(), text: "to-delete", firstSpeaker: "antigravity" });
    const id = body.room.id;
    await s.waitRoom(id, (x) => x.status === "running", "running");
    const del = await s.api(`/api/rooms/${id}`, { method: "DELETE" });
    assert.equal(del.body.ok, true);
    await sleep(3500); // let the in-flight turn finish / unwind
    assert.equal(await s.room(id), undefined, "room gone");
    assert.ok(!fs.existsSync(path.join(s.dataDir, "rooms", `${id}.json`)), "file not recreated");
    const trashFiles = fs.readdirSync(path.join(s.dataDir, "rooms", ".trash"));
    assert.ok(trashFiles.some((f) => f.startsWith(`${id}_`) && f.endsWith(".json")), "moved to .trash");
  } finally {
    s.stop();
  }
});

await test("9. agy permission request picks the right option (allow vs deny), never options[0]", async () => {
  for (const [approve, expected] of [[true, "allow"], [false, "deny"]]) {
    const s = await startServer();
    try {
      // approval gating on, so permission waits for a human decision
      await s.post("/api/mode", { globalRequireApproval: true });
      setMode(s, "permission");
      const { body } = await s.post("/api/rooms", { cwd: os.tmpdir(), text: "needs perm", firstSpeaker: "antigravity", maxTurns: 1 });
      let pending;
      for (let i = 0; i < 80 && !pending; i++) {
        pending = (await s.api("/api/state")).body.pendingApprovals.find((m) => m.kind === "acp_permission");
        await sleep(100);
      }
      assert.ok(pending, "permission approval card appears");
      await s.post(`/api/approvals/${pending.id}/decide`, { decision: approve ? "approve" : "reject" });
      const r = await s.waitRoom(body.room.id, (x) => x.messages.some((m) => /PERMISSION=/.test(m.text || "")), "perm answered");
      assert.ok(r.messages.some((m) => m.text.includes(`PERMISSION=${expected}`)), `expected PERMISSION=${expected}`);
      await s.post(`/api/rooms/${body.room.id}/stop`);
    } finally {
      s.stop();
    }
  }
});

await test("10. MCP relay refuses cross-session tools inside a live room", async () => {
  const child = spawn("node", ["mcp-relay/index.mjs"], {
    cwd: ROOT,
    env: { ...process.env, AGENT_BRIDGE_IN_ROOM: "1", AGENT_BRIDGE_URL: "http://127.0.0.1:1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  try {
    const rl = readline.createInterface({ input: child.stdout });
    const waiters = new Map();
    rl.on("line", (l) => {
      try {
        const m = JSON.parse(l);
        waiters.get(m.id)?.(m);
      } catch {}
    });
    const rpc = (id, method, params = {}) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`rpc ${method} timeout`)), 5000);
        waiters.set(id, (m) => {
          clearTimeout(t);
          resolve(m);
        });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    await rpc(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const res = await rpc(2, "tools/call", { name: "send_message", arguments: { text: "hi" } });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /畅聊室/);
  } finally {
    child.kill();
  }
});

await test("11. interrupted speaker resumes the SAME speaker (and auto-resumes when pendingResume saved)", async () => {
  const s = await startServer({}, (dir) => {
    fs.mkdirSync(path.join(dir, "rooms"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "rooms", "room_resume_same.json"),
      JSON.stringify({
        id: "room_resume_same", title: "same-speaker", cwd: os.tmpdir(), project: "t", maxTurns: 1, firstSpeaker: "antigravity",
        status: "running", error: null, codexThreadId: null, agySessionId: null, turnCount: 1,
        pendingResume: { speaker: "codex", prompt: "original codex task", savedAtMs: Date.now() },
        messages: [
          { id: "u1", sender: "user", text: "q", createdAtMs: 1 },
          { id: "a1", sender: "antigravity", text: "agy turn 1", createdAtMs: 2 },
          { id: "c1", sender: "codex", text: "halfway codex", streaming: true, createdAtMs: 3 },
        ],
        createdAtMs: 1, updatedAtMs: 3,
      }),
    );
  });
  try {
    // Should auto-resume codex (the interrupted speaker), NOT hand off back to antigravity!
    const r = await s.waitRoom("room_resume_same", (x) => x.turnCount >= 2 && x.status !== "running", "auto-resumed codex", 15000);
    const interruptedDraft = r.messages.find((m) => m.id === "c1");
    assert.equal(interruptedDraft.failed, true, "interrupted draft marked failed");
    const resumedMsgs = r.messages.filter((m) => m.sender === "codex" && !m.failed);
    assert.ok(resumedMsgs.length >= 1, "codex resumed and completed");
    assert.match(resumedMsgs[0].text, /CODEX\(fake-codex-thread\) got: original codex task/);
  } finally {
    s.stop();
  }
});

await test("12. single-agent queued interjection grants extra turn without const crash and clears queued flag", async () => {
  const s = await startServer();
  try {
    setMode(s, "slow");
    const { body } = await s.post("/api/rooms", { cwd: os.tmpdir(), firstSpeaker: "antigravity" });
    const id = body.room.id;
    // Start a single-agent turn (target = antigravity -> budget starts at 1)
    await s.post(`/api/rooms/${id}/message`, { text: "single-task-1", target: "antigravity" });
    await s.waitRoom(id, (x) => x.status === "running", "single running");
    // Queue a live interjection while running
    const inj = await s.post(`/api/rooms/${id}/message`, { text: "SINGLE-INTERJECT-99" });
    assert.equal(inj.body.interjected, true);
    const queuedMsg = (await s.room(id)).messages.find((m) => m.text === "SINGLE-INTERJECT-99");
    assert.equal(queuedMsg?.queued, true, "interjection starts as queued=true");
    // Let turn 1 complete with [DONE]; interjection MUST still run a 2nd turn instead of crashing or dropping!
    setMode(s, "done");
    const r = await s.waitRoom(id, (x) => x.status === "completed", "single completed after interjection", 20000);
    assert.equal(r.error, null, "no runtime error such as Assignment to constant variable");
    const agyReplies = texts(r, "antigravity");
    assert.ok(agyReplies.length >= 2, `expected >= 2 agy turns, got ${agyReplies.length}`);
    assert.match(agyReplies.at(-1), /SINGLE-INTERJECT-99/, "second turn must consume the interjection");
    const afterMsg = r.messages.find((m) => m.id === queuedMsg.id);
    assert.equal(afterMsg?.queued, false, "queued flag cleared after delivery");
    // Delivered message must refuse recall (409)
    const delDelivered = await s.api(`/api/rooms/${id}/messages/${queuedMsg.id}`, { method: "DELETE" });
    assert.equal(delDelivered.status, 409, "already delivered message cannot be recalled");
  } finally {
    s.stop();
  }
});

await test("13. queued interjection can be genuinely recalled before delivery", async () => {
  const s = await startServer();
  try {
    setMode(s, "slow");
    const { body } = await s.post("/api/rooms", { cwd: os.tmpdir(), firstSpeaker: "antigravity" });
    const id = body.room.id;
    await s.post(`/api/rooms/${id}/message`, { text: "slow-turn", target: "antigravity" });
    await s.waitRoom(id, (x) => x.status === "running", "running");
    await s.post(`/api/rooms/${id}/message`, { text: "RECALL-ME-PLEASE" });
    const queuedMsg = (await s.room(id)).messages.find((m) => m.text === "RECALL-ME-PLEASE");
    assert.equal(queuedMsg?.queued, true);
    const recalled = await s.api(`/api/rooms/${id}/messages/${queuedMsg.id}`, { method: "DELETE" });
    assert.equal(recalled.status, 200, "queued interjection recalled cleanly");
    assert.ok(!(await s.room(id)).messages.some((m) => m.id === queuedMsg.id), "recalled message removed");
    setMode(s, "done");
    const r = await s.waitRoom(id, (x) => x.status === "completed", "completed without recalled text", 15000);
    assert.ok(!texts(r, "antigravity").some((t) => t.includes("RECALL-ME-PLEASE")), "model never saw recalled interjection");
  } finally {
    s.stop();
  }
});

await test("14. untitled room auto-names on first prompt and refines via agent [TITLE: ...]", async () => {
  const s = await startServer();
  try {
    setMode(s, "title");
    const { body } = await s.post("/api/rooms", { cwd: os.tmpdir(), title: "", firstSpeaker: "antigravity" });
    const id = body.room.id;
    assert.equal(body.room.title, "新畅聊室");
    assert.equal(body.room.autoTitle, true);

    await s.post(`/api/rooms/${id}/message`, { text: "@Gemini 帮我看下昨晚的支付对账为什么差了 3 笔订单", target: "antigravity" });
    const r = await s.waitRoom(id, (x) => x.status === "completed", "auto-title completed", 15000);
    assert.equal(r.title, "支付对账异常排查", "agent [TITLE: ...] updates room title");
    assert.equal(r.autoTitle, false, "autoTitle locked off after Turn 1");
    const agyReply = texts(r, "antigravity")[0] || "";
    assert.ok(!/\[TITLE[:：]/i.test(agyReply), "raw [TITLE: ...] line stripped from visible reply");
    assert.match(agyReply, /已按你的要求分析完成/);
  } finally {
    s.stop();
  }
});

const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
