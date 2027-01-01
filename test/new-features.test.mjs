import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { parseAgyUsagePayload, parseCodexRateLimits } from "../server/quota.mjs";
import { getModelCatalog, updateAgyCatalogFromConfigOptions } from "../server/model-catalog.mjs";
import { buildHandoffPackage, HandoffStore, utf8Bytes } from "../server/handoff.mjs";
import { WatchMailboxManager } from "../server/watch-mailbox.mjs";
import {
  buildRoomContextPrefix,
  capRoomMessageText,
  parseRoomMentions,
  parseSilentDirective,
  resolveAgentRelayTarget,
  resolveRoomTurnRouting,
  ROOM_DELTA_MAX_BYTES,
  ROOM_SINGLE_MSG_MAX_BYTES,
} from "../server/room-context.mjs";
import { getDriver, listDrivers } from "../server/drivers/index.mjs";
import { listWorkspaceDir, readWorkspaceFile } from "../server/workspace-files.mjs";
import {
  buildFreshRoomCompactionPrompt,
  buildWatchdogAuditBrief,
  parseWatchdogVerdict,
} from "../server/watchdog.mjs";
import { PersonaStore } from "../server/personas.mjs";
import {
  discardGitFile,
  getGitFileDiff,
  getGitStatus,
  stageGitFile,
  unstageGitFile,
} from "../server/git-diff.mjs";
import {
  forkAntigravityNativeSession,
  listAntigravityNativeTurns,
  revertAntigravityNativeSession,
} from "../server/agy-sqlite-history.mjs";
import { AgyAcpPeer } from "../server/acp-room.mjs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ab-new-features-"));

try {
  // 1. Quota: disabled === true buckets are ignored
  {
    const parsed = parseAgyUsagePayload(
      {
        command: {
          data: {
            groups: [
              {
                name: "Gemini Models",
                buckets: [
                  { id: "gemini-weekly", window: "weekly", remaining_fraction: 0 },
                  { id: "gemini-5h", window: "5h", remaining_fraction: 1, disabled: true },
                ],
              },
            ],
          },
        },
      },
      Date.now(),
    );
    assert.equal(parsed.windows.length, 1);
    assert.equal(parsed.windows[0].id, "gemini-weekly");
    assert.equal(parsed.percent, 0);

    // Codex live app-server camelCase rateLimits parsing
    const cdxLive = parseCodexRateLimits(
      {
        primary: { usedPercent: 1, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 86400 },
      },
      { source: "live" },
    );
    assert.equal(cdxLive.percent, 99);
    assert.equal(cdxLive.source, "live");
    console.log("PASS 1: quota.mjs filters disabled === true buckets & parses live Codex rateLimits");
  }

  // 2. Model Catalog: 5 permission modes preserved across ACP configOptions refresh
  {
    updateAgyCatalogFromConfigOptions([
      {
        id: "mode",
        currentValue: "default",
        options: [
          { value: "default", name: "Default" },
          { value: "accept-edits", name: "Accept edits" },
          { value: "auto", name: "Auto" },
          { value: "plan", name: "Plan" },
        ],
      },
    ]);
    const modes = getModelCatalog().antigravity.modes.map((m) => m.value);
    assert.deepEqual(modes, [
      "default",
      "accept-edits",
      "auto",
      "plan",
      "dangerously-skip-permissions",
    ]);
    console.log("PASS 2: model-catalog preserves all 5 Antigravity permission modes");
  }

  // 3. Cross-Harness Handoff: 16 KB cap, Turn 1 anchor, asymmetric tail truncation, omitted index
  {
    const rawTurns = [];
    for (let i = 1; i <= 12; i++) {
      rawTurns.push({
        role: "user",
        text: `Turn ${i} requirement: ` + "A".repeat(1200),
      });
      rawTurns.push({
        role: "assistant",
        text: "B".repeat(1200) + ` FINAL_CONCLUSION_${i}`,
        activities: [{ title: `edit file_${i}.ts`, status: "completed" }],
      });
    }
    const pkg = buildHandoffPackage({
      sourcePeer: { id: "antigravity:abc", client: "antigravity", title: "Demo", cwd: "/tmp" },
      rawTurns,
      targetClient: "codex",
      boundaryTurn: 10,
      note: "请继续修测试",
    });
    assert.equal(pkg.totalTurns, 12);
    assert.equal(pkg.boundaryTurn, 10);
    assert.ok(pkg.byteLength <= 16_000, `Expected <= 16000 bytes, got ${pkg.byteLength}`);
    assert.ok(pkg.prompt.includes("Turn 1 requirement"), "Turn 1 anchor must survive");
    assert.ok(pkg.prompt.includes("FINAL_CONCLUSION_10"), "Boundary turn tail conclusion must survive");
    assert.ok(!pkg.prompt.includes("FINAL_CONCLUSION_11"), "Turns past boundary K must be excluded");
    assert.ok(pkg.omittedTurns.length > 0, "Middle turns should be summarized in omitted directory");
    assert.ok(pkg.prompt.includes("中间省略轮次目录"), "Should emit omitted turns directory");

    const store = new HandoffStore(tmpRoot);
    store.set("codex:new1", {
      sourcePeerId: "antigravity:abc",
      boundaryTurn: 10,
      totalTurns: 12,
      preview: "MUST_NOT_BE_STORED",
    });
    const loaded = new HandoffStore(tmpRoot).get("codex:new1");
    assert.equal(loaded?.boundaryTurn, 10);
    assert.equal("preview" in loaded, false, "HandoffStore must not duplicate preview on disk");
    console.log("PASS 3: Cross-Harness Handoff packer & zero-duplication persistence verified");
  }

  // 4. Async Watch + Mailbox: busy -> mailbox -> idle coalesced delivery + watch wake
  {
    const states = { "codex:worker": "running", "antigravity:lead": "idle" };
    const delivered = [];
    const wm = new WatchMailboxManager({
      dataDir: path.join(tmpRoot, "wm"),
      inspectPeer: async (pid) => ({ state: states[pid] || "notFound", title: pid }),
      deliverToPeer: async (pid, text) => {
        if (states[pid] === "running") return { ok: false, busy: true, notStarted: true };
        delivered.push({ pid, text });
        return { ok: true };
      },
    });
    const m1 = await wm.sendMailbox({
      fromPeerId: "antigravity:lead",
      toPeerId: "codex:worker",
      text: "First task update",
      watch: true,
    });
    assert.equal(m1.delivery, "mailbox");
    const m2 = await wm.sendMailbox({
      fromPeerId: "antigravity:lead",
      toPeerId: "codex:worker",
      text: "Second task update",
    });
    assert.equal(m2.delivery, "mailbox");
    assert.equal(m2.queuedCount, 2);

    // Worker becomes idle -> coalesced mailbox delivered in ONE turn, and post-delivery watch registered
    states["codex:worker"] = "idle";
    await wm.nudge("codex:worker");
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].pid, "codex:worker");
    assert.ok(delivered[0].text.includes("First task update"));
    assert.ok(delivered[0].text.includes("Second task update"));

    // Next tick sees worker idle -> watch notifies lead!
    await wm.tick();
    assert.equal(delivered.length, 2);
    assert.equal(delivered[1].pid, "antigravity:lead");
    assert.ok(delivered[1].text.includes("[agent-bridge watch]"));
    wm.shutdown();
    console.log("PASS 4: WatchMailboxManager coalescing & async watch verified");
  }

  // 5. Room Context Throttling, [[NO_REPLY]] silent protocol & Shared Memory versioning
  {
    assert.equal(parseSilentDirective("[[NO_REPLY]]").pureSilent, true);
    assert.equal(parseSilentDirective("```md\n[[NO_REPLY]]\n```").stopRelay, false);
    const partial = parseSilentDirective("已收到，无需继续接力。\n[[NO_REPLY]]");
    assert.equal(partial.pureSilent, false);
    assert.equal(partial.stopRelay, true);
    assert.equal(partial.cleanedText, "已收到，无需继续接力。");

    const huge = "H".repeat(3000) + "MIDDLE".repeat(1000) + "TAIL_END";
    const capped = capRoomMessageText(huge, ROOM_SINGLE_MSG_MAX_BYTES);
    assert.equal(capped.truncated, true);
    assert.ok(utf8Bytes(capped.text) <= ROOM_SINGLE_MSG_MAX_BYTES + 128);
    assert.ok(capped.text.includes("TAIL_END"));

    const room = {
      memory: "核心约束：不要修改公共 API 签名。",
      memoryVersion: 2,
      seenMemoryVersion: { antigravity: 1 },
      memoryNeedsReinject: {},
      messages: Array.from({ length: 10 }, (_, i) => ({
        id: `m${i}`,
        sender: "user",
        text: `Msg ${i}: ` + "X".repeat(3500),
      })),
    };
    const delta = buildRoomContextPrefix({ room, speaker: "antigravity" });
    assert.equal(delta.injectedMemoryVersion, 2);
    assert.ok(delta.prefix.includes('<room_memory version="2">'));
    assert.ok(delta.omittedCount > 0, "Should omit older messages over 16 KiB budget");
    assert.ok(utf8Bytes(delta.prefix) <= ROOM_DELTA_MAX_BYTES + 512);

    // Same version & not compacted -> memory is NOT re-injected
    room.seenMemoryVersion.antigravity = 2;
    const delta2 = buildRoomContextPrefix({ room, speaker: "antigravity" });
    assert.equal(delta2.injectedMemoryVersion, null);
    assert.ok(!delta2.prefix.includes("<room_memory"));

    // After /compact -> memory IS re-injected
    room.memoryNeedsReinject.antigravity = true;
    const delta3 = buildRoomContextPrefix({ room, speaker: "antigravity" });
    assert.equal(delta3.injectedMemoryVersion, 2);
    console.log("PASS 5: room-context throttling, [[NO_REPLY]] & shared memory verified");
  }

  // 6. Native Git Diff: status, diff, stage, unstage, discard & traversal guard
  {
    const repo = path.join(tmpRoot, "git-repo");
    fs.mkdirSync(repo, { recursive: true });
    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    fs.writeFileSync(path.join(repo, "hello.txt"), "line1\nline2\n");
    execFileSync("git", ["add", "hello.txt"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    fs.writeFileSync(path.join(repo, "hello.txt"), "line1\nline2-edited\nline3\n");
    fs.writeFileSync(path.join(repo, "newfile.txt"), "brand new\n");

    const st = await getGitStatus(repo);
    assert.equal(st.isRepo, true);
    assert.equal(st.files.length, 2);
    const diffMod = await getGitFileDiff(repo, "hello.txt", { staged: false });
    assert.ok(diffMod.diff.includes("+line2-edited"));
    const diffNew = await getGitFileDiff(repo, "newfile.txt", { staged: false });
    assert.equal(diffNew.untracked, true);
    assert.ok(diffNew.diff.includes("+brand new"));

    // Path traversal must throw
    await assert.rejects(() => getGitFileDiff(repo, "../../etc/passwd"));

    const stStaged = await stageGitFile(repo, "hello.txt");
    assert.equal(stStaged.files.find((f) => f.path === "hello.txt")?.staged, true);
    const stUnstaged = await unstageGitFile(repo, "hello.txt");
    assert.equal(stUnstaged.files.find((f) => f.path === "hello.txt")?.staged, false);
    const stDiscarded = await discardGitFile(repo, "hello.txt");
    assert.equal(stDiscarded.files.some((f) => f.path === "hello.txt"), false);
    console.log("PASS 6: git-diff status, diff, stage, unstage, discard & traversal guard verified");
  }

  // 7. Antigravity SQLite History: turns, WAL-safe fork-at-turn, and revert
  {
    const baseDir = path.join(tmpRoot, "agy-dir");
    fs.mkdirSync(path.join(baseDir, "conversations"), { recursive: true });
    const srcId = "conv-source-1";
    const dbPath = path.join(baseDir, "conversations", `${srcId}.db`);
    const db = new DatabaseSync(dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE trajectory_meta (cascade_id TEXT, trajectory_id TEXT);
      CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL, status INTEGER NOT NULL);
      INSERT INTO trajectory_meta VALUES ('${srcId}', 'traj-1');
      INSERT INTO steps VALUES (0, 14, 3), (1, 15, 3), (2, 14, 3), (3, 15, 3), (4, 14, 3), (5, 15, 3);
    `);
    db.close();

    const turnsRes = listAntigravityNativeTurns(srcId, { baseDir });
    assert.equal(turnsRes.ok, true);
    assert.equal(turnsRes.data.length, 3);
    assert.equal(turnsRes.data[0].id, "step:4"); // newest first

    const forkRes = await forkAntigravityNativeSession({
      conversationId: srcId,
      beforeTurnId: "step:4",
      baseDir,
    });
    assert.equal(forkRes.ok, true);
    const derivedPath = path.join(baseDir, "conversations", `${forkRes.thread.id}.db`);
    assert.ok(fs.existsSync(derivedPath));
    const derivedDb = new DatabaseSync(derivedPath, { readOnly: true });
    assert.equal(derivedDb.prepare("SELECT count(*) AS n FROM steps").get().n, 4);
    assert.equal(derivedDb.prepare("SELECT cascade_id FROM trajectory_meta").get().cascade_id, forkRes.thread.id);
    derivedDb.close();

    const revRes = await revertAntigravityNativeSession({
      conversationId: srcId,
      beforeTurnId: "step:2",
      confirm: true,
      baseDir,
    });
    assert.equal(revRes.ok, true);
    const srcCheck = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(srcCheck.prepare("SELECT count(*) AS n FROM steps").get().n, 2);
    srcCheck.close();
    console.log("PASS 7: agy-sqlite-history turns, WAL fork-at-turn & revert verified");
  }

  // 8. AgyAcpPeer: elicitation/create round-trip, mid-turn steer & skipPermissions CLI flag
  {
    const fakeAgy = path.join(tmpRoot, "fake-agy.mjs");
    fs.writeFileSync(
      fakeAgy,
      `#!/usr/bin/env node
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const args = process.argv.slice(2);
let firstPromptId = null;
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    const hasElicit = Boolean(msg.params?.clientCapabilities?.elicitation?.form);
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, hasElicit, args } }));
  } else if (msg.method === "session/new") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "fake-sess-1" } }));
  } else if (msg.method === "session/set_mode") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }));
  } else if (msg.method === "session/prompt") {
    const text = msg.params?.prompt?.[0]?.text || "";
    if (!firstPromptId) {
      firstPromptId = msg.id;
      // Emit an elicitation/create request to test form Q&A round-trip
      console.log(JSON.stringify({
        jsonrpc: "2.0",
        id: 999,
        method: "elicitation/create",
        params: { mode: "form", message: "Choose color", requestedSchema: { type: "object", properties: { color: { type: "string", enum: ["blue", "green"] } } } }
      }));
    } else {
      // Mid-turn steer arrived!
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: " [STEERED:" + text + "]" } } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: firstPromptId, result: { stopReason: "end_turn" } }));
      firstPromptId = null;
    }
  } else if (msg.id === 999) {
    const color = msg.result?.content?.color || "none";
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "COLOR=" + color } } } }));
  }
});
`,
      { mode: 0o755 },
    );

    let elicited = false;
    let peer;
    peer = new AgyAcpPeer({
      cwd: tmpRoot,
      agyBin: fakeAgy,
      skipPermissions: true,
      onElicitation: async (params) => {
        elicited = true;
        assert.equal(params.message, "Choose color");
        // Trigger a mid-turn steer right after elicitation resolves!
        setTimeout(() => {
          peer.steer("switch-fast").catch(() => {});
        }, 40);
        return { action: "accept", content: { color: "blue" } };
      },
    });
    const reply = await peer.prompt("Start work");
    assert.equal(elicited, true);
    assert.equal(peer.initResult.hasElicit, true);
    assert.ok(peer.initResult.args.includes("--dangerously-skip-permissions"));
    assert.ok(reply.includes("COLOR=blue"));
    assert.ok(reply.includes("[STEERED:switch-fast]"));
    peer.stop();
    console.log("PASS 8: AgyAcpPeer elicitation/create, mid-turn steer & skipPermissions verified");
  }

  // 9. Unified Room Routing (@ 协作 + 双端接力指定首棒 + 不自动翻转 + 代码块防误触) & DriverRegistry
  {
    assert.deepEqual(parseRoomMentions("dev@codex.com `@Codex` ```\n@Agy\n``` @Agy 请先看"), [
      "antigravity",
    ]);
    const roomAfterAgy = {
      firstSpeaker: "antigravity",
      turnCount: 2,
      messages: [{ sender: "antigravity", text: "ok" }],
    };
    // Dual-relay with @Agy -> keeps relayMode="both" AND firstSpeaker="antigravity"!
    const r1 = resolveRoomTurnRouting({
      userText: "@Agy 先出方案再让对方审",
      target: "both",
      room: roomAfterAgy,
    });
    assert.equal(r1.relayMode, "both");
    assert.equal(r1.firstSpeaker, "antigravity");

    // Dual-relay with NO @ -> stays with last speaker (antigravity), never unexpectedly flips!
    const r2 = resolveRoomTurnRouting({
      userText: "继续优化细节",
      target: "both",
      room: roomAfterAgy,
    });
    assert.equal(r2.firstSpeaker, "antigravity");

    // @ 协作 mode: allowAgentMentions=true -> relayMode="mention", allowAgentMentions=false -> hard-locked "single"!
    const r3 = resolveRoomTurnRouting({
      userText: "@Agy 评估这个方案",
      target: "mention",
      preferredSpeaker: "codex",
      allowAgentMentions: true,
      room: roomAfterAgy,
    });
    assert.equal(r3.relayMode, "mention");
    assert.equal(r3.firstSpeaker, "antigravity");

    const r4 = resolveRoomTurnRouting({
      userText: "帮我直接改完就行，不要叫别人",
      target: "mention",
      preferredSpeaker: "antigravity",
      allowAgentMentions: false,
      room: roomAfterAgy,
    });
    assert.equal(r4.relayMode, "single");
    assert.equal(r4.isSingle, true);
    assert.equal(r4.firstSpeaker, "antigravity");

    // Explicit human `@双端` still overrides even when allowAgentMentions=false
    const r5 = resolveRoomTurnRouting({
      userText: "@双端 一起讨论一下",
      target: "mention",
      preferredSpeaker: "antigravity",
      allowAgentMentions: false,
      room: roomAfterAgy,
    });
    assert.equal(r5.relayMode, "both");

    assert.equal(resolveAgentRelayTarget("我看完了，@Codex 请帮忙做安全审查", "antigravity"), "codex");
    assert.equal(resolveAgentRelayTarget("我看完了，代码块里的 `@Codex` 不算", "antigravity"), null);
    assert.equal(resolveAgentRelayTarget("@Agy 自言自语不唤醒自己", "antigravity"), null);

    // DriverRegistry sanity
    assert.ok(listDrivers().length >= 2);
    assert.equal(getDriver("codex")?.id, "codex");
    assert.equal(getDriver("antigravity")?.id, "antigravity");
    console.log("PASS 9: unified room @mention/dual routing & DriverRegistry verified");
  }

  // 10. Workspace File Tree & Inline Preview (traversal guard, lazy dir, binary check)
  {
    const ws = path.join(tmpRoot, "ws-tree");
    fs.mkdirSync(path.join(ws, "src"), { recursive: true });
    fs.mkdirSync(path.join(ws, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(path.join(ws, "README.md"), "# Hello\nWorld\n");
    fs.writeFileSync(path.join(ws, "src", "app.ts"), "export const x = 1;\n");
    fs.writeFileSync(path.join(ws, "bin.dat"), Buffer.from([0, 1, 2, 3]));

    const rootTree = listWorkspaceDir(ws, "");
    assert.equal(rootTree.ok, true);
    assert.equal(rootTree.entries[0].name, "src");
    assert.equal(rootTree.entries[0].isDir, true);
    assert.ok(!rootTree.entries.some((e) => e.name === "node_modules"), "node_modules hidden by default");

    const subTree = listWorkspaceDir(ws, "src");
    assert.equal(subTree.entries.length, 1);
    assert.equal(subTree.entries[0].path, "src/app.ts");

    const md = readWorkspaceFile(ws, "README.md");
    assert.equal(md.ok, true);
    assert.equal(md.isMarkdown, true);
    assert.ok(md.content.includes("# Hello"));

    const bin = readWorkspaceFile(ws, "bin.dat");
    assert.equal(bin.isBinary, true);
    assert.equal(bin.content, "");

    assert.throws(() => listWorkspaceDir(ws, "../.."));
    assert.throws(() => readWorkspaceFile(ws, "../../etc/passwd"));
    console.log("PASS 10: workspace-files lazy tree, inline preview & traversal guard verified");
  }

  // 11. Watchdog Audit Brief, Verdict Parsing & Fresh-Context Compaction
  {
    const sampleRoom = {
      id: "room_demo",
      title: "年终总结",
      cwd: tmpRoot,
      turnCount: 16,
      memory: "- 仅保存草稿，禁止提交\n- 不修改评分和环评人",
      plan: {
        items: [
          { content: "填写六栏文本", status: "completed" },
          { content: "确认岗位发展规划", status: "in_progress" },
        ],
      },
      messages: [
        { id: "m1", sender: "user", text: "帮我整理年终总结并仅保存草稿" },
        { id: "m2", sender: "codex", text: "六栏已保存，岗位发展规划待你勾选。" },
      ],
    };
    const brief = buildWatchdogAuditBrief(sampleRoom, { auditor: "antigravity" });
    assert.ok(brief.includes("仅保存草稿，禁止提交"));
    assert.ok(brief.includes("填写六栏文本"));
    assert.ok(brief.includes("[VERDICT: PASS]"));

    const parsed = parseWatchdogVerdict("[VERDICT: WARN]\n- **结论**：尚余 1 项待确认");
    assert.equal(parsed.verdict, "WARN");
    assert.ok(parsed.summary.includes("尚余 1 项待确认"));
    assert.ok(!parsed.summary.includes("[VERDICT:"));

    const compact = buildFreshRoomCompactionPrompt(sampleRoom, { targetSpeaker: "codex" });
    assert.ok(compact.byteLength > 0 && compact.byteLength <= 16 * 1024);
    assert.ok(compact.prompt.includes("瘦身续跑"));

    // Verify user-selectable memoryMode: "every_turn" re-injects even when seenMemoryVersion matches
    const everyTurnPrefix = buildRoomContextPrefix({
      room: {
        ...sampleRoom,
        memoryVersion: 2,
        memoryMode: "every_turn",
        seenMemoryVersion: { codex: 2 },
        memoryNeedsReinject: {},
      },
      speaker: "codex",
    });
    assert.ok(everyTurnPrefix.prefix.includes("仅保存草稿，禁止提交"), "every_turn mode must re-inject on every turn");
    console.log("PASS 11: watchdog audit brief, verdict parser, fresh compaction & every_turn memory verified");
  }

  // 12. PersonaStore CRUD & Per-Agent Identity incremental injection + teammate awareness
  {
    const storeDir = path.join(tmpRoot, "persona-store");
    const store = new PersonaStore(storeDir);
    const snap0 = store.snapshot();
    assert.ok(snap0.personas.length >= 5, "default personas seeded");
    assert.ok(snap0.teams.length >= 3, "default teams seeded");

    const custom = store.upsertPersona({
      name: "性能调优官",
      agent: "codex",
      summary: "定位热点并给压测数据",
      instructions: "专注找出 CPU/内存瓶颈，所有结论必须附基准数据。",
    });
    assert.ok(custom.id.startsWith("persona_"));

    const team = store.upsertTeam({
      name: "性能攻坚队",
      assignments: { antigravity: "persona_architect", codex: custom.id },
    });
    const resolved = store.resolveAssignments(team.assignments);
    assert.equal(resolved.identities.antigravity.name, "架构师");
    assert.equal(resolved.identities.codex.name, "性能调优官");

    const idCtx = buildRoomContextPrefix({
      room: {
        agentIdentities: resolved.identities,
        identityVersion: 1,
        seenIdentityVersion: {},
        identityNeedsReinject: {},
        messages: [],
      },
      speaker: "codex",
    });
    assert.equal(idCtx.injectedIdentityVersion, 1);
    assert.ok(idCtx.prefix.includes('<agent_identity role="性能调优官" version="1">'));
    assert.ok(idCtx.prefix.includes("你的搭档 Antigravity 当前身份为「架构师」"));

    // Already seen -> skipped until version changes or /compact sets identityNeedsReinject
    const idCtxSkip = buildRoomContextPrefix({
      room: {
        agentIdentities: resolved.identities,
        identityVersion: 1,
        seenIdentityVersion: { codex: 1 },
        identityNeedsReinject: {},
        messages: [],
      },
      speaker: "codex",
    });
    assert.equal(idCtxSkip.injectedIdentityVersion, null);
    assert.equal(idCtxSkip.prefix, "");

    assert.equal(store.deleteTeam(team.id), true);
    assert.equal(store.deletePersona(custom.id), true);
    console.log("PASS 12: PersonaStore CRUD & per-agent identity injection verified");
  }

  console.log("\nALL NEW FEATURE TESTS PASSED (12/12)!");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
