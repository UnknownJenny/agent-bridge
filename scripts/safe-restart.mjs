#!/usr/bin/env node
/**
 * Safe restart guard for local.agent-bridge.server:
 * Refuses to restart while any Live Room is `running`, unless `--wait` is passed
 * (waits politely for running rooms to settle) or `--force` is explicitly given.
 */
import { execSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.AGENT_BRIDGE_PORT || 4789);
const NO_WAIT = process.argv.includes("--no-wait");
const FORCE = process.argv.includes("--force");

async function getRunningRooms() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/rooms`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.rooms || []).filter((r) => r.status === "running");
  } catch {
    return [];
  }
}

async function main() {
  let running = await getRunningRooms();
  if (running.length > 0 && !FORCE) {
    if (NO_WAIT) {
      console.error(
        `[safe-restart] 拒绝重启：当前有 ${running.length} 个畅聊室正在运行：\n` +
          running.map((r) => `  - ${r.title} (${r.id})`).join("\n") +
          `\n请等畅聊室完成/暂停后再重启，或去掉 --no-wait 自动等待它们结束。`,
      );
      process.exit(2);
    }
    console.log(
      `[safe-restart] 检测到 ${running.length} 个运行中的畅聊室（${running.map((r) => r.title).join("、")}），自动等待它们自然完成后再重启...`,
    );
    while (running.length > 0) {
      await new Promise((r) => setTimeout(r, 3000));
      running = await getRunningRooms();
    }
  }

  const uid = process.getuid();
  const plist = path.join(os.homedir(), "Library", "LaunchAgents", "local.agent-bridge.server.plist");
  try {
    execSync(`launchctl bootout gui/${uid}/local.agent-bridge.server`, { stdio: "ignore" });
  } catch {}
  await new Promise((r) => setTimeout(r, 300));
  execSync(`launchctl bootstrap gui/${uid} "${plist}"`, { stdio: "inherit" });
  console.log("[safe-restart] local.agent-bridge.server 已安全重启。");
}

main();
