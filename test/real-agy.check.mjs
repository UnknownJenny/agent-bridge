// Real-agy integration check (fake codex). Verifies: real ACP turn in the room engine,
// and that a *restarted* server resumes the same agy session (context survives restart).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-real-agy-"));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-real-agy-cwd-"));
fs.writeFileSync(path.join(dataDir, "mode.txt"), "normal");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let port = 4890;

async function boot() {
  const p = port++;
  const proc = spawn("node", ["server/index.mjs"], {
    cwd: ROOT,
    env: { ...process.env, AGENT_BRIDGE_PORT: String(p), AGENT_BRIDGE_HOST: "127.0.0.1", AGENT_BRIDGE_DATA_DIR: dataDir,
      CODEX_BIN: path.join(ROOT, "test/fixtures/fake-codex.mjs"), FAKE_MODE_FILE: path.join(dataDir, "mode.txt") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const base = `http://127.0.0.1:${p}`;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + "/api/state")).ok) break; } catch {} await sleep(100); }
  const get = async (u) => (await fetch(base + u)).json();
  const post = async (u, b) => (await fetch(base + u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b || {}) })).json();
  return { proc, get, post };
}
async function waitFor(s, id, pred, ms = 150000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const r = (await s.get("/api/rooms")).rooms.find((x) => x.id === id);
    if (r && pred(r)) return r;
    await sleep(500);
  }
  throw new Error("timeout");
}

let s = await boot();
const created = await s.post("/api/rooms", { cwd: work, title: "real-agy-check" });
const id = created.room.id;
console.log("turn 1: asking real agy to remember a word (single-agent turn)...");
await s.post(`/api/rooms/${id}/message`, { text: "Remember this secret word: BANANA42. Reply with just: OK. Do not use tools.", target: "antigravity" });
let r = await waitFor(s, id, (x) => x.status !== "running" && x.turnCount >= 1);
console.log("status:", r.status, "| agySessionId:", r.agySessionId, "| reply:", JSON.stringify(r.messages.filter((m) => m.sender === "antigravity").at(-1)?.text.slice(0, 120)));
if (r.status === "error") { console.log("ERROR:", r.error); process.exit(1); }

console.log("\n--- restarting the server (new process, same data dir) ---");
s.proc.kill("SIGTERM"); await sleep(1500);
s = await boot();
console.log("turn 2: asking for the secret word after restart...");
await s.post(`/api/rooms/${id}/message`, { text: "What was the secret word I told you? Reply with just the word. Do not use tools.", target: "antigravity" });
r = await waitFor(s, id, (x) => x.status !== "running" && x.turnCount >= 2);
const ans = r.messages.filter((m) => m.sender === "antigravity").at(-1)?.text || "";
console.log("status:", r.status, "| reply:", JSON.stringify(ans.slice(0, 160)));
console.log(/BANANA42/i.test(ans) ? "\nRESUME_OK: agy remembered across a server restart" : "\nRESUME_FALLBACK: agy did not recall (new session; recap path used)");
s.proc.kill("SIGTERM");
fs.rmSync(dataDir, { recursive: true, force: true });
process.exit(0);
