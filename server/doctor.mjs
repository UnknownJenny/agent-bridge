import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { buildAgyProxyEnv, findAgyBinary } from "./acp-room.mjs";
import { probeAgyRuntime } from "./agy-runtime.mjs";

const CODEX_BIN = process.env.CODEX_BIN || "codex";

function run(cmd, args, { timeoutMs = 15000, input, cwd } = {}) {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let settled = false;
    const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    const finish = (code, timedOut = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, out, err, timedOut });
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {}
      finish(null, true);
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d.toString("utf8")));
    child.stderr.on("data", (d) => (err += d.toString("utf8")));
    child.on("error", (e) => {
      err += String(e.message);
      finish(-1);
    });
    child.on("close", (code) => finish(code));
    child.stdin.on("error", () => {});
    if (input) child.stdin.write(input);
    child.stdin.end();
  });
}

async function timed(id, name, fn) {
  const t0 = Date.now();
  try {
    const r = await fn();
    return { id, name, ms: Date.now() - t0, ...r };
  } catch (e) {
    return { id, name, ms: Date.now() - t0, ok: false, detail: e.message || String(e) };
  }
}

/** Real ping through `agy acp` using the isolated data dir (what Live Rooms use). */
function pingAgyAcp(agyBin) {
  return new Promise((resolve) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-doctor-agy-"));
    const child = spawn(
      agyBin,
      ["acp", "--process-per-session", "--disable-telemetry", "--app-data-dir", "antigravity-agent-bridge"],
      {
        cwd,
        env: { ...buildAgyProxyEnv(), AGY_CLI_DISABLE_AUTO_UPDATE: "true", AGENT_BRIDGE_IN_ROOM: "1" },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let nextId = 1;
    let text = "";
    let settled = false;
    const done = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill("SIGTERM");
      } catch {}
      resolve(res);
    };
    const timer = setTimeout(() => done({ ok: false, detail: "90 秒内没有完成一次最简单的问答（agy 未登录或网络不通？可先在终端运行 `agy` 确认）" }), 90000);
    const send = (method, params) => {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }) + "\n");
    };
    child.on("error", (e) => done({ ok: false, detail: e.message }));
    child.stderr.on("data", () => {});
    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m.method === "session/update" && m.params?.update?.sessionUpdate === "agent_message_chunk") {
        text += m.params.update.content?.text || "";
      }
      if (m.error) return done({ ok: false, detail: m.error.message || JSON.stringify(m.error) });
      if (m.id === 1 && m.result) send("session/new", { cwd, mcpServers: [] });
      else if (m.id === 2 && m.result?.sessionId) {
        send("session/prompt", {
          sessionId: m.result.sessionId,
          prompt: [{ type: "text", text: "Reply with exactly the single word PONG. Do not use tools." }],
        });
      } else if (m.id === 3) {
        done(/PONG/i.test(text) ? { ok: true, detail: "agy acp 问答正常" } : { ok: false, detail: `回答异常：${text.slice(0, 120) || "(空)"}` });
      }
    });
    send("initialize", { protocolVersion: 1, clientInfo: { name: "agent-bridge-doctor", version: "0.1.0" }, clientCapabilities: {} });
  });
}

/** Real ping through headless `codex exec` (what Live Rooms use for the Codex side). */
function pingCodexExec() {
  return new Promise((resolve) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-doctor-codex-"));
    const child = spawn(
      CODEX_BIN,
      ["exec", "--skip-git-repo-check", "--json", "-c", "mcp_servers.agent-bridge.enabled=false", "-C", cwd, "-"],
      { cwd, stdio: ["pipe", "pipe", "pipe"] },
    );
    let text = "";
    let reconnects = 0;
    let settled = false;
    const done = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill("SIGTERM");
      } catch {}
      resolve(res);
    };
    const timer = setTimeout(
      () =>
        done({
          ok: false,
          detail:
            reconnects > 0
              ? `无头 codex 反复提示「Reconnecting」(${reconnects} 次)：它连不上模型后端。桌面版 Codex 可能走了代理/内网配置，请把同样的代理环境变量加到启动服务的环境里（或告诉我用桌面队列方案兜底）。`
              : "120 秒内没有完成最简单的问答",
        }),
      120000,
    );
    child.on("error", (e) => done({ ok: false, detail: e.message }));
    child.stderr.on("data", () => {});
    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        return;
      }
      if (o.type === "error" && /^Reconnecting/i.test(o.message || "")) reconnects += 1;
      if (o.type === "item.completed" && o.item?.type === "agent_message") text += o.item.text || "";
      if (o.type === "turn.completed") {
        done(/PONG/i.test(text) ? { ok: true, detail: "codex exec 问答正常" } : { ok: false, detail: `回答异常：${text.slice(0, 120) || "(空)"}` });
      }
      if (o.type === "turn.failed") done({ ok: false, detail: o.error?.message || "turn.failed" });
    });
    child.on("close", () => done({ ok: false, detail: text ? "codex 提前退出" : "codex 没有任何回答就退出了" }));
    child.stdin.on("error", () => {});
    child.stdin.write("Reply with exactly the single word PONG.");
    child.stdin.end();
  });
}

export async function runDoctor({ deep = true } = {}) {
  const checks = [];

  checks.push(
    await timed("node", "Node.js 运行环境", async () => ({
      ok: Number(process.versions.node.split(".")[0]) >= 22,
      detail: `v${process.versions.node}（需要 ≥ 22，因为用到内置 node:sqlite）`,
    })),
  );

  const agyBin = findAgyBinary();
  checks.push(
    await timed("agy-bin", "agy 命令行与 ACP 能力", async () => {
      if (!agyBin) return { ok: false, detail: "未找到 agy。安装：curl -fsSL https://antigravity.google/cli/install.sh | bash" };
      const rt = await probeAgyRuntime({ agyBin, env: buildAgyProxyEnv(), includeAcp: true });
      const sessCaps = rt.capabilities?.sessionCapabilities || [];
      const capSummary = sessCaps.length > 0 ? ` · ACP: ${sessCaps.join("/")}` : "";
      const upgradeNote =
        rt.addedCapabilities?.length > 0
          ? ` · 新能力: ${rt.addedCapabilities.join(", ")}`
          : "";
      return {
        ok: Boolean(rt.version),
        detail: `${agyBin}  v${rt.version || "?"}${capSummary}${upgradeNote}`.trim(),
      };
    }),
  );

  checks.push(
    await timed("codex-bin", "Codex 命令行与登录", async () => {
      const v = await run(CODEX_BIN, ["--version"], { timeoutMs: 15000 });
      if (v.code !== 0) return { ok: false, detail: `无法运行 ${CODEX_BIN}：${(v.err || v.out).slice(0, 120)}` };
      const login = await run(CODEX_BIN, ["login", "status"], { timeoutMs: 15000 });
      return { ok: login.code === 0, detail: `${v.out.trim().split("\n")[0]} · ${(login.out + login.err).trim().split("\n")[0]}` };
    }),
  );

  if (deep) {
    if (agyBin) checks.push(await timed("agy-ping", "agy acp 真实问答（隔离数据目录）", () => pingAgyAcp(agyBin)));
    checks.push(await timed("codex-ping", "codex exec 真实问答（畅聊室 Codex 侧）", () => pingCodexExec()));
  }

  return { ok: checks.every((c) => c.ok), deep, checks };
}

// CLI: `npm run doctor`
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log("Agent Bridge 环境自检（会各发一句 PONG，消耗极少量额度）...\n");
  const r = await runDoctor({ deep: true });
  for (const c of r.checks) {
    console.log(`${c.ok ? "✅" : "❌"} ${c.name}  (${(c.ms / 1000).toFixed(1)}s)\n   ${c.detail}`);
  }
  console.log(r.ok ? "\n全部通过。" : "\n有项目未通过，请按上面提示处理。");
  process.exit(r.ok ? 0 : 1);
}
