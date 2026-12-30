import { buildHandoffPackage, extractHandoffPreviewFromTurns } from "../handoff.mjs";
import { getDriver } from "../drivers/index.mjs";
import {
  discardGitFile,
  getGitFileDiff,
  getGitStatus,
  stageGitFile,
  unstageGitFile,
} from "../git-diff.mjs";
import { listWorkspaceDir, readWorkspaceFile } from "../workspace-files.mjs";

/**
 * Self-contained route handler for extension surfaces:
 *   - Room shared memory (`/api/rooms/:id/memory`)
 *   - Interactive ACP elicitations (`/api/elicitations/:id/respond`)
 *   - Cross-Harness Handoff + on-demand preview (`/api/sessions/:id/handoff`, `/api/handoffs/:key/preview`)
 *   - Async Watch & Mailbox (`/api/watches*`, `/api/mailbox/send`)
 *   - Native Git Diff (`/api/git/*`)
 *
 * Returns `true` if the request was handled, `false` to fall through.
 */
export async function handleExtensionRoutes(req, res, url, ctx) {
  const {
    readJsonBody,
    sendJson,
    roomManager,
    handoffStore,
    watchMailboxManager,
    pendingElicitations,
    resolveTargetPeer,
    readPeerTranscript,
    resolveSessionCwd,
    expandHomePath,
    handleAcpPermissionRequest,
    handleAcpElicitationRequest,
    invalidatePeersCache,
    emitUpdate,
  } = ctx;

  // Room shared memory
  const roomMemoryMatch = url.pathname.match(/^\/api\/rooms\/([^/]+)\/memory$/);
  if (req.method === "POST" && roomMemoryMatch) {
    const roomId = decodeURIComponent(roomMemoryMatch[1]);
    const body = await readJsonBody(req);
    try {
      const room = roomManager.updateMemory(roomId, body.content ?? "", {
        expectedVersion: body.expectedVersion ?? null,
      });
      sendJson(res, 200, { ok: true, room });
    } catch (err) {
      sendJson(res, err?.status || 400, { error: err?.message || String(err) });
    }
    return true;
  }

  // Interactive ACP elicitation response (`elicitation/create`)
  const elicitRespondMatch = url.pathname.match(/^\/api\/elicitations\/([^/]+)\/respond$/);
  if (req.method === "POST" && elicitRespondMatch) {
    const elicitId = decodeURIComponent(elicitRespondMatch[1]);
    const entry = pendingElicitations.get(elicitId);
    if (!entry) {
      sendJson(res, 404, { error: "提问已过期或已处理" });
      return true;
    }
    const body = await readJsonBody(req);
    const action =
      body.action === "accept" || body.action === "decline" || body.action === "cancel"
        ? body.action
        : "cancel";
    pendingElicitations.delete(elicitId);
    entry.resolve(
      action === "accept" ? { action: "accept", content: body.content || {} } : { action },
    );
    emitUpdate("elicitation_resolved");
    sendJson(res, 200, { ok: true, id: elicitId, action });
    return true;
  }

  // On-demand Handoff preview (zero duplicate storage in handoffs.json or SSE broadcasts!)
  const handoffPreviewMatch = url.pathname.match(/^\/api\/handoffs\/([^/]+)\/preview$/);
  if (req.method === "GET" && handoffPreviewMatch) {
    const targetKey = decodeURIComponent(handoffPreviewMatch[1]);
    const meta = handoffStore.get(targetKey);
    if (!meta) {
      sendJson(res, 404, { error: "未找到交接记录" });
      return true;
    }
    let preview = "";
    // 1. Prefer reading directly from the target session's first native user turn
    const targetData = readPeerTranscript(targetKey, 3, { withMeta: false });
    if (targetData?.turns?.length) {
      preview = extractHandoffPreviewFromTurns(targetData.turns);
    }
    // 2. Deterministic fallback: re-derive from sourcePeerId + boundaryTurn if target turn isn't flushed yet
    if (!preview && meta.sourcePeerId) {
      const srcData = readPeerTranscript(meta.sourcePeerId, 0, { withMeta: false });
      if (srcData?.peer) {
        const rebuilt = buildHandoffPackage({
          sourcePeer: srcData.peer,
          rawTurns: srcData.turns,
          targetClient: meta.targetClient,
          targetModel: meta.targetModel || "",
          boundaryTurn: meta.boundaryTurn,
        });
        preview = rebuilt.contextXml || rebuilt.prompt;
      }
    }
    sendJson(res, 200, { ok: true, targetSessionKey: targetKey, preview });
    return true;
  }

  // Cross-Harness Handoff (driver-registry dispatched, zero client if/else!)
  const handoffMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/handoff$/);
  if (req.method === "POST" && handoffMatch) {
    const sourcePeerQuery = decodeURIComponent(handoffMatch[1]);
    const body = await readJsonBody(req);
    const { peer: sourcePeer, turns: rawTurns } = readPeerTranscript(sourcePeerQuery, 0, {
      withMeta: false,
    });
    if (!sourcePeer) {
      sendJson(res, 404, { error: `源会话不存在: ${sourcePeerQuery}` });
      return true;
    }
    const targetClient =
      body.targetClient && getDriver(body.targetClient)
        ? body.targetClient
        : sourcePeer.client === "codex"
          ? "antigravity"
          : "codex";
    const targetDriver = getDriver(targetClient);
    if (!targetDriver?.startSession) {
      sendJson(res, 400, { error: `目标引擎不支持创建会话: ${targetClient}` });
      return true;
    }

    const pkg = buildHandoffPackage({
      sourcePeer,
      rawTurns,
      targetClient,
      targetModel: String(body.model || "").trim(),
      boundaryTurn: body.boundaryTurn ?? null,
      note: String(body.note || "").trim(),
    });
    const targetCwd = resolveSessionCwd(body.cwd || sourcePeer.cwd || "");
    const handoffTitle = `${sourcePeer.title || sourcePeer.sessionId.slice(0, 8)} · 交接`;

    const created = await targetDriver.startSession({
      cwd: targetCwd,
      title: handoffTitle,
      text: pkg.prompt,
      model: String(body.model || "").trim(),
      effort: String(body.effort || "").trim(),
      mode: String(body.mode || "").trim(),
      onStream: () => {
        invalidatePeersCache();
        emitUpdate("room_stream");
      },
      onPermission: (params, pCtx) =>
        handleAcpPermissionRequest({
          room: {
            id: `native:${pCtx?.conversationId || "handoff"}`,
            title: handoffTitle,
            cwd: targetCwd,
            turnCount: 0,
          },
          params,
        }),
      onElicitation: (params, eCtx) =>
        handleAcpElicitationRequest({
          scope: "peer",
          scopeId: `${targetClient}:${eCtx?.conversationId || "handoff"}`,
          title: handoffTitle,
          params,
        }),
      onDone: () => {
        invalidatePeersCache();
        emitUpdate("delivered");
      },
    });

    if (!created?.ok) {
      sendJson(res, 500, { error: created?.error || "创建交接目标会话失败" });
      return true;
    }
    const newSessionId = created.threadId || created.conversationId;
    const targetSessionKey = `${targetClient}:${newSessionId}`;
    const record = {
      sourcePeerId: sourcePeer.id,
      sourceClient: sourcePeer.client,
      sourceTitle: sourcePeer.title,
      targetClient,
      targetModel: String(body.model || "").trim(),
      totalTurns: pkg.totalTurns,
      boundaryTurn: pkg.boundaryTurn,
      includedTurns: pkg.includedTurns,
      omittedTurns: pkg.omittedTurns,
      byteLength: pkg.byteLength,
    };
    handoffStore.set(targetSessionKey, record);
    invalidatePeersCache();
    emitUpdate("handoff_created");
    sendJson(res, 200, {
      ok: true,
      sessionKey: targetSessionKey,
      sessionId: newSessionId,
      targetClient,
      handoff: record,
    });
    return true;
  }

  // Async Watch & Mailbox API
  if (req.method === "GET" && url.pathname === "/api/watches") {
    const notifyPeerId = url.searchParams.get("notifyPeerId") || null;
    sendJson(res, 200, { ok: true, ...watchMailboxManager.listSnapshot({ notifyPeerId }) });
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/watches/register") {
    const body = await readJsonBody(req);
    const target = resolveTargetPeer(body.targetPeerId);
    const targetId = target?.id || String(body.targetPeerId || "").trim();
    const result = await watchMailboxManager.registerWatch({
      targetPeerId: targetId,
      notifyPeerId: String(body.notifyPeerId || "").trim(),
      timeoutMs: body.timeoutMs,
    });
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/watches/unwatch") {
    const body = await readJsonBody(req);
    const target = body.targetPeerId ? resolveTargetPeer(body.targetPeerId) : null;
    const result = watchMailboxManager.unwatch({
      watchId: body.watchId || null,
      notifyPeerId: body.notifyPeerId || null,
      targetPeerId: target?.id || body.targetPeerId || null,
    });
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/mailbox/send") {
    const body = await readJsonBody(req);
    const target = resolveTargetPeer(body.to);
    const toPeerId = target?.id || String(body.to || "").trim();
    const result = await watchMailboxManager.sendMailbox({
      fromPeerId: String(body.from || "user:workbench"),
      toPeerId,
      text: String(body.text || ""),
      watch: Boolean(body.watch),
      timeoutMs: body.timeoutMs,
    });
    sendJson(res, result.ok ? 200 : 400, result);
    return true;
  }

  // Native Git Diff inspection & stage/unstage/discard endpoints
  if (req.method === "GET" && url.pathname === "/api/git/status") {
    const cwd = expandHomePath(url.searchParams.get("cwd") || "");
    if (!cwd) {
      sendJson(res, 400, { error: "cwd is required" });
      return true;
    }
    sendJson(res, 200, await getGitStatus(cwd));
    return true;
  }

  if (req.method === "GET" && url.pathname === "/api/git/diff") {
    const cwd = expandHomePath(url.searchParams.get("cwd") || "");
    const relPath = url.searchParams.get("path") || "";
    const staged = url.searchParams.get("staged") === "1";
    if (!cwd || !relPath) {
      sendJson(res, 400, { error: "cwd and path are required" });
      return true;
    }
    const data = await getGitFileDiff(cwd, relPath, { staged });
    sendJson(res, data.ok ? 200 : 400, data);
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/git/stage") {
    const body = await readJsonBody(req);
    sendJson(res, 200, await stageGitFile(expandHomePath(body.cwd || ""), body.path || ""));
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/git/unstage") {
    const body = await readJsonBody(req);
    sendJson(res, 200, await unstageGitFile(expandHomePath(body.cwd || ""), body.path || ""));
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/git/discard") {
    const body = await readJsonBody(req);
    sendJson(res, 200, await discardGitFile(expandHomePath(body.cwd || ""), body.path || ""));
    return true;
  }

  // Lightweight Workspace File Tree & Inline Preview (IDE-style right panel)
  if (req.method === "GET" && url.pathname === "/api/workspace/tree") {
    const cwd = expandHomePath(url.searchParams.get("cwd") || "");
    const dir = url.searchParams.get("dir") || "";
    const showHidden = url.searchParams.get("hidden") === "1";
    if (!cwd) {
      sendJson(res, 400, { error: "cwd is required" });
      return true;
    }
    try {
      const data = listWorkspaceDir(cwd, dir, { showHidden });
      sendJson(res, data.ok ? 200 : 400, data);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || String(err) });
    }
    return true;
  }

  if (req.method === "GET" && url.pathname === "/api/workspace/file") {
    const cwd = expandHomePath(url.searchParams.get("cwd") || "");
    const relPath = url.searchParams.get("path") || "";
    if (!cwd || !relPath) {
      sendJson(res, 400, { error: "cwd and path are required" });
      return true;
    }
    try {
      const data = readWorkspaceFile(cwd, relPath);
      sendJson(res, data.ok ? 200 : 400, data);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || String(err) });
    }
    return true;
  }

  return false;
}
