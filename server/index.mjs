import { nativeHistoryRequest } from "./native-history.mjs";
import { HandoffStore } from "./handoff.mjs";
import { PersonaStore } from "./personas.mjs";
import { WatchMailboxManager } from "./watch-mailbox.mjs";
import { getDriver, listDrivers } from "./drivers/index.mjs";
import { handleExtensionRoutes } from "./routes/extensions.mjs";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";
import {
  RoomManager,
  buildAgyProxyEnv,
  findAgyBinary,
  formatQuotesForPrompt,
  normalizeQuotes,
} from "./acp-room.mjs";
import {
  getAgyRuntimeInfo,
  probeAgyRuntime,
  runAgyCliUpdate,
} from "./agy-runtime.mjs";
import { getQuotaSnapshot, refreshAllQuotas } from "./quota.mjs";
import { SideThreadManager } from "./side-thread.mjs";
import { TunnelManager } from "./tunnel.mjs";
import { getModelCatalog } from "./model-catalog.mjs";
import { runDoctor } from "./doctor.mjs";
import {
  compactAntigravityNativeSession,
  discoverAntigravitySessions,
  isAntigravityNativeRunning,
  readAntigravityTranscript,
  resolveAntigravitySessionLocation,
  sendAntigravityNativeMessage,
  shutdownAntigravityNativePeers,
  startAntigravitySession,
  stopAntigravityNativeSession,
  updateAntigravityConversation,
} from "./antigravity-driver.mjs";
import {
  archiveCodexThread,
  compactCodexThread,
  deleteCodexThread,
  discoverCodexThreads,
  enqueueCodexMessage,
  readCodexTranscript,
  startCodexThread,
  unarchiveCodexThread,
  wakeCodexDesktopThread,
} from "./codex-driver.mjs";
import { getMode, loadModes } from "./modes.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.AGENT_BRIDGE_PORT || 4789);
const HOST = process.env.AGENT_BRIDGE_HOST || "0.0.0.0";
const DATA_DIR =
  process.env.AGENT_BRIDGE_DATA_DIR || path.join(os.homedir(), ".agent-bridge");
const ARTIFACTS_ROOT = path.join(DATA_DIR, "artifacts");
const UPLOADS_ROOT = path.join(DATA_DIR, "uploads");
const MESSAGES_FILE = path.join(DATA_DIR, "messages.jsonl");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const TOKEN_FILE = path.join(DATA_DIR, "remote-token.txt");
const DEFAULT_WORKSPACE_DIR = path.join(DATA_DIR, "workspaces");

function expandHomePath(p) {
  const raw = String(p || "").trim();
  if (!raw) return "";
  if (raw === "~") return os.homedir();
  if (raw.startsWith("~/")) return path.join(os.homedir(), raw.slice(2));
  return raw;
}

function getDefaultWorkspaceDir() {
  const custom = expandHomePath(configState?.defaultWorkspaceDir || "");
  return custom || DEFAULT_WORKSPACE_DIR;
}

function resolveSessionCwd(rawCwd) {
  const explicit = expandHomePath(rawCwd);
  if (explicit) return explicit;
  const dir = getDefaultWorkspaceDir();
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {}
  return dir;
}
const NEXT_OUT_DIR = path.resolve(__dirname, "../web/out");
const STATIC_MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(ARTIFACTS_ROOT, { recursive: true });
fs.mkdirSync(UPLOADS_ROOT, { recursive: true });

function loadOrCreateRemoteToken() {
  if (process.env.AGENT_BRIDGE_TOKEN) return process.env.AGENT_BRIDGE_TOKEN.trim();
  try {
    if (fs.existsSync(TOKEN_FILE)) {
      const t = fs.readFileSync(TOKEN_FILE, "utf8").trim();
      if (t) return t;
    }
  } catch {}
  const fresh = crypto.randomBytes(4).toString("hex");
  fs.writeFileSync(TOKEN_FILE, fresh + "\n", { mode: 0o600 });
  return fresh;
}

const REMOTE_TOKEN = loadOrCreateRemoteToken();

function safeTokenEqual(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a), "utf8");
  const bufB = Buffer.from(String(b), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Detect requests arriving through a reverse proxy / Cloudflare Tunnel.
 * Critically, `cloudflared` connects over 127.0.0.1, so we MUST check proxy
 * headers and Host so tunneled traffic is NEVER treated as trusted loopback!
 */
function isProxiedReq(req) {
  if (
    req.headers["cf-connecting-ip"] ||
    req.headers["cf-ray"] ||
    req.headers["x-forwarded-for"] ||
    req.headers["x-forwarded-host"]
  ) {
    return true;
  }
  const host = String(req.headers.host || "").toLowerCase();
  if (host && !/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)) {
    // Allow direct LAN IP access (e.g. 192.168.x.x:4789 or 100.x.x.x:4789) to use LAN auth,
    // while treating non-local hostnames (like *.trycloudflare.com) as proxied public access.
    if (!/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/.test(host)) {
      return true;
    }
  }
  return false;
}

function isLoopbackReq(req) {
  if (isProxiedReq(req)) return false;
  const addr = req.socket?.remoteAddress || "";
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function getClientIp(req) {
  const cf = req.headers["cf-connecting-ip"];
  if (typeof cf === "string" && cf.trim()) return cf.trim();
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
}

// Simple per-IP rate limiter for failed auth attempts (8 fails / 5 min)
const authFailTracker = new Map(); // ip -> { count, resetAt }
function isRateLimited(ip) {
  const rec = authFailTracker.get(ip);
  if (!rec) return false;
  if (Date.now() > rec.resetAt) {
    authFailTracker.delete(ip);
    return false;
  }
  return rec.count >= 8;
}
function recordAuthFailure(ip) {
  const now = Date.now();
  const rec = authFailTracker.get(ip);
  if (!rec || now > rec.resetAt) {
    authFailTracker.set(ip, { count: 1, resetAt: now + 5 * 60 * 1000 });
  } else {
    rec.count += 1;
  }
}
function clearAuthFailures(ip) {
  authFailTracker.delete(ip);
}

function getRemoteAddresses() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const [name, addrs] of Object.entries(nets)) {
    for (const a of addrs || []) {
      if (a.family === "IPv4" && !a.internal) {
        ips.push({ iface: name, ip: a.address });
      }
    }
  }
  return ips;
}

function extractRequestToken(req, url) {
  const queryToken = url.searchParams.get("token");
  const headerToken = req.headers["x-bridge-token"];
  const cookieHeader = req.headers.cookie || "";
  const cookieMatch = cookieHeader.match(/(?:^|;\s*)bridge_token=([^;]+)/);
  return String(
    queryToken || headerToken || (cookieMatch ? decodeURIComponent(cookieMatch[1]) : ""),
  ).trim();
}

function checkRemoteAuth(req, url) {
  if (isLoopbackReq(req)) return { ok: true, mode: "local", matchedToken: null };
  const ip = getClientIp(req);
  if (isRateLimited(ip)) return { ok: false, rateLimited: true, mode: "blocked" };

  const token = extractRequestToken(req, url);
  const proxied = isProxiedReq(req);

  if (proxied) {
    // Public tunnel traffic MUST present the active 128-bit ephemeral tunnel token
    const tunnelToken = tunnelManager.getToken();
    if (tunnelToken && safeTokenEqual(token, tunnelToken)) {
      clearAuthFailures(ip);
      return { ok: true, mode: "tunnel", matchedToken: tunnelToken };
    }
    if (token) recordAuthFailure(ip);
    return { ok: false, mode: "tunnel" };
  }

  // Direct LAN / Tailscale access accepts LAN token (or active tunnel token)
  const tunnelToken = tunnelManager.getToken();
  if (safeTokenEqual(token, REMOTE_TOKEN)) {
    clearAuthFailures(ip);
    return { ok: true, mode: "lan", matchedToken: REMOTE_TOKEN };
  }
  if (tunnelToken && safeTokenEqual(token, tunnelToken)) {
    clearAuthFailures(ip);
    return { ok: true, mode: "tunnel", matchedToken: tunnelToken };
  }
  if (token) recordAuthFailure(ip);
  return { ok: false, mode: "lan" };
}

const ALLOWED_IMAGE_ROOTS = [
  path.join(os.homedir(), ".gemini", "antigravity"),
  path.join(os.homedir(), ".gemini", "antigravity-agent-bridge"),
  path.join(os.homedir(), ".codex"),
  DATA_DIR,
];
const IMAGE_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

const bus = new EventEmitter();
bus.setMaxListeners(100);

// In-memory state (hydrated from disk)
const registeredPeers = new Map(); // id -> peer
const messages = []; // newest at end
const readByPeer = new Map(); // messageId -> Set(peerId)
const sseClients = new Set();

const DEFAULT_WORKSPACE_PREFS = {
  hiddenProjects: [],
  pinnedProjects: [],
  pinnedItems: [],
  archivedItems: [],
  customTitles: {},
};

let configState = {
  activeModeId: "free",
  globalRequireApproval: false,
  workspacePrefs: { ...DEFAULT_WORKSPACE_PREFS },
};

function normalizeWorkspacePrefs(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const uniqStr = (arr) =>
    Array.isArray(arr)
      ? Array.from(new Set(arr.map((x) => String(x || "").trim()).filter(Boolean)))
      : [];
  const customTitles = {};
  if (src.customTitles && typeof src.customTitles === "object") {
    for (const [k, v] of Object.entries(src.customTitles)) {
      const clean = String(v || "").trim().slice(0, 100);
      if (k && clean) customTitles[k] = clean;
    }
  }
  return {
    hiddenProjects: uniqStr(src.hiddenProjects),
    pinnedProjects: uniqStr(src.pinnedProjects),
    pinnedItems: uniqStr(src.pinnedItems),
    archivedItems: uniqStr(src.archivedItems),
    customTitles,
  };
}

function loadPersistedState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const saved = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
      if (saved && typeof saved === "object") {
        configState = {
          activeModeId: saved.activeModeId || "free",
          globalRequireApproval: Boolean(saved.globalRequireApproval),
          hudDisplayMode:
            saved.hudDisplayMode === "notch" ||
            saved.hudDisplayMode === "floating" ||
            saved.hudDisplayMode === "menubar"
              ? saved.hudDisplayMode
              : "notch",
          defaultWorkspaceDir:
            typeof saved.defaultWorkspaceDir === "string" ? saved.defaultWorkspaceDir.trim() : "",
          workspacePrefs: normalizeWorkspacePrefs(saved.workspacePrefs),
        };
      }
    }
  } catch {}

  try {
    if (fs.existsSync(MESSAGES_FILE)) {
      const lines = fs
        .readFileSync(MESSAGES_FILE, "utf8")
        .split("\n")
        .filter(Boolean)
        .slice(-200);
      for (const line of lines) {
        try {
          messages.push(JSON.parse(line));
        } catch {}
      }
    }
  } catch {}
}

function persistConfig() {
  fs.writeFileSync(STATE_FILE, JSON.stringify(configState, null, 2), "utf8");
}

function rewriteMessagesJournal() {
  const recent = messages.slice(-200);
  fs.writeFileSync(
    MESSAGES_FILE,
    recent.map((m) => JSON.stringify(m)).join("\n") + (recent.length ? "\n" : ""),
    "utf8",
  );
}

loadPersistedState();

const pendingPermissionResolvers = new Map(); // msgId -> resolve(boolean)
const pendingElicitations = new Map(); // id -> { record, resolve }

const handleAcpElicitationRequest = async ({ scope, scopeId, title, params }) => {
  const id = makeId("elicit");
  const record = {
    id,
    scope: scope || "room",
    scopeId: scopeId || "",
    title: title || "交互提问",
    message: String(params?.message || params?.title || "请选择或填写以继续"),
    mode: params?.mode || "form",
    requestedSchema: params?.requestedSchema || null,
    createdAtMs: nowMs(),
  };
  return await new Promise((resolve) => {
    pendingElicitations.set(id, { record, resolve });
    emitUpdate("elicitation_requested");
  });
};

const handleAcpPermissionRequest = async ({ room, params }) => {
  if (!configState.globalRequireApproval) return true;
  const id = makeId("perm");
  const toolTitle =
    params?.toolCall?.title ||
    params?.toolCall?.kind ||
    params?.toolCall?.toolCallId ||
    "工具调用";
  const toolDetail = JSON.stringify(params?.toolCall || params, null, 2).slice(0, 800);
  const msg = {
    id,
    kind: "acp_permission",
    fromPeerId: `antigravity:${room.id}`,
    toPeerId: `room:${room.title}`,
    text: `[工具权限申请] ${toolTitle}\n\n${toolDetail}`,
    replyTo: null,
    modeId: "acp",
    modeName: "ACP 权限审批",
    turn: room.turnCount || 0,
    artifactsDir: room.cwd,
    createdAtMs: nowMs(),
    status: "pending_approval",
    approvalReason: "全局审批已开启：Antigravity (ACP) 申请执行工具",
    delivery: null,
  };
  messages.push(msg);
  emitUpdate("approval_requested");
  return await new Promise((resolve) => {
    pendingPermissionResolvers.set(id, resolve);
  });
};

const roomManager = new RoomManager({
  dataDir: DATA_DIR,
  onUpdate: (reason) => emitUpdate(reason),
  onPermissionRequest: handleAcpPermissionRequest,
  onElicitationRequest: handleAcpElicitationRequest,
});

const sideThreadManager = new SideThreadManager({
  dataDir: DATA_DIR,
  onUpdate: (reason) => emitUpdate(reason),
  onPermissionRequest: handleAcpPermissionRequest,
});

const handoffStore = new HandoffStore(DATA_DIR);
const personaStore = new PersonaStore(DATA_DIR);

const watchMailboxManager = new WatchMailboxManager({
  dataDir: DATA_DIR,
  inspectPeer: async (peerId) => {
    const resolved = resolveTargetPeer(peerId);
    if (!resolved) return { state: "notFound", title: peerId };
    // Check pending elicitations targeting this peer first (`needsInput`)
    const pendingQ = Array.from(pendingElicitations.values())
      .map((e) => e.record)
      .filter((r) => r.scope === "peer" && r.scopeId === resolved.id);
    if (pendingQ.length > 0) {
      return { state: "needsInput", title: resolved.title, pendingQuestions: pendingQ };
    }
    if (resolved.client === "antigravity" && isAntigravityNativeRunning(resolved.sessionId)) {
      return { state: "running", title: resolved.title };
    }
    if (resolved.state === "running" || resolved.state === "typing") {
      return { state: "running", title: resolved.title };
    }
    return { state: "idle", title: resolved.title };
  },
  deliverToPeer: async (peerId, text, { fromPeerId } = {}) => {
    const resolved = resolveTargetPeer(peerId);
    if (!resolved) return { ok: false, error: `Peer not found: ${peerId}` };
    const mode = getMode(configState.activeModeId);
    const id = makeId("msg");
    const artifactsDir = path.join(ARTIFACTS_ROOT, id);
    fs.mkdirSync(artifactsDir, { recursive: true });
    const msg = {
      id,
      fromPeerId: fromPeerId || "system:watch-mailbox",
      toPeerId: resolved.id,
      text,
      images: [],
      replyTo: null,
      modeId: mode.id,
      modeName: mode.name,
      requireReply: false,
      turn: 1,
      artifactsDir,
      createdAtMs: nowMs(),
      status: "accepted",
      approvalReason: null,
      delivery: null,
    };
    messages.push(msg);
    await deliverMessage(msg);
    if (msg.status === "delivery_conflict") {
      return { ok: false, busy: true, notStarted: true, error: msg.delivery?.reason || "THREAD_BUSY" };
    }
    if (msg.status === "uncertain") {
      return { ok: false, uncertain: true, error: msg.delivery?.reason || "delivery_uncertain" };
    }
    if (msg.delivery?.delivered === false) {
      return { ok: false, notStarted: true, error: msg.delivery?.reason || "delivery_failed" };
    }
    return { ok: true, msgId: msg.id };
  },
  onUpdate: (reason) => emitUpdate(reason),
});

const tunnelManager = new TunnelManager({
  port: PORT,
  onUpdate: (reason) => emitUpdate(reason),
});

// Standalone macOS anti-idle-sleep controller (`caffeinate -i -w <pid>`) — works for LAN, VPN & Public Tunnel alike!
let caffeinateProc = null;
function getKeepAwakeStatus() {
  return {
    supported: process.platform === "darwin",
    enabled: Boolean(caffeinateProc && !caffeinateProc.killed),
  };
}
function setKeepAwake(enabled) {
  if (process.platform !== "darwin") {
    return getKeepAwakeStatus();
  }
  if (enabled) {
    if (!caffeinateProc || caffeinateProc.killed) {
      const bin = fs.existsSync("/usr/bin/caffeinate") ? "/usr/bin/caffeinate" : "caffeinate";
      caffeinateProc = spawn(bin, ["-i", "-w", String(process.pid)], { stdio: "ignore" });
      caffeinateProc.on("error", () => {
        caffeinateProc = null;
      });
      caffeinateProc.on("exit", () => {
        caffeinateProc = null;
      });
    }
  } else if (caffeinateProc) {
    try {
      caffeinateProc.kill("SIGTERM");
    } catch {}
    caffeinateProc = null;
  }
  emitUpdate("keep_awake_changed");
  return getKeepAwakeStatus();
}

function nowMs() {
  return Date.now();
}

function makeId(prefix = "msg") {
  return `${prefix}_${crypto.randomBytes(4).toString("hex")}`;
}

let peersCache = { at: 0, value: [] };
function collectManagedCodexThreadIds() {
  const ids = new Set();
  for (const r of roomManager.listRooms()) {
    if (r.codexThreadId) ids.add(r.codexThreadId);
  }
  for (const t of sideThreadManager.listThreads()) {
    if (t.codexThreadId) ids.add(t.codexThreadId);
  }
  return ids;
}

function listAllPeers() {
  // Discovery reads SQLite + files; cache briefly so streaming bursts don't hammer disk.
  if (Date.now() - peersCache.at < 3000) return peersCache.value;
  const map = new Map();
  const excludeThreadIds = collectManagedCodexThreadIds();
  // 1. Discover sessions uniformly via registered Harness drivers (zero client if/else!)
  for (const driver of listDrivers()) {
    if (typeof driver.discover !== "function") continue;
    for (const p of driver.discover(80, { excludeThreadIds })) {
      map.set(p.id, p);
    }
  }
  // 2. Overlay explicitly registered / active peers
  for (const [id, peer] of registeredPeers.entries()) {
    const existing = map.get(id);
    map.set(id, {
      ...existing,
      ...peer,
      title: existing?.title || peer.title,
      cwd: peer.cwd || existing?.cwd || "",
      project: existing?.project || (peer.cwd ? path.basename(peer.cwd) : "未归类项目"),
      discovered: false,
    });
  }
  const customTitles = configState.workspacePrefs?.customTitles || {};
  const value = Array.from(map.values())
    .map((p) => {
      const override = customTitles[`peer:${p.id}`];
      return override ? { ...p, title: override } : p;
    })
    .sort((a, b) => (b.lastSeenMs || 0) - (a.lastSeenMs || 0));
  peersCache = { at: Date.now(), value };
  return value;
}

function buildStateSnapshot() {
  const modes = loadModes();
  const activeMode = getMode(configState.activeModeId);
  const peers = listAllPeers();
  // Keep the journal array bounded in memory.
  if (messages.length > 600) messages.splice(0, messages.length - 400);
  const recentMessages = messages.slice(-50).reverse();
  const pendingApprovals = messages
    .filter((m) => m.status === "pending_approval")
    .reverse();
  const pendingElicitRoomIds = new Set(
    Array.from(pendingElicitations.values())
      .filter((e) => e.record?.scope === "room")
      .map((e) => e.record.scopeId),
  );
  const pendingApprovalRoomIds = new Set(
    pendingApprovals
      .filter((m) => m.kind === "acp_permission" && typeof m.fromPeerId === "string" && m.fromPeerId.startsWith("antigravity:"))
      .map((m) => m.fromPeerId.slice("antigravity:".length)),
  );
  // Cap per-room payload so the 4s state push stays small even for very long rooms.
  const rooms = roomManager.listRooms().map((r) => {
    const archivePath = path.join(DATA_DIR, "rooms", `${r.id}.json`);
    const waitingHuman = pendingElicitRoomIds.has(r.id) || pendingApprovalRoomIds.has(r.id);
    return r.messages.length > 80
      ? { ...r, archivePath, waitingHuman, messages: r.messages.slice(-80), truncated: r.messages.length - 80 }
      : { ...r, archivePath, waitingHuman };
  });

  const sideThreads = sideThreadManager.listThreads().slice(0, 40).map((t) => ({
    ...t,
    parentContext: undefined,
    messages: (t.messages || []).slice(-60),
  }));

  return {
    nowMs: nowMs(),
    activeModeId: activeMode.id,
    activeMode,
    globalRequireApproval: configState.globalRequireApproval,
    hudDisplayMode: configState.hudDisplayMode || "notch",
    defaultWorkspaceDir: getDefaultWorkspaceDir(),
    workspacePrefs: configState.workspacePrefs,
    modes,
    peers,
    rooms,
    sideThreads,
    modelCatalog: getModelCatalog(),
    quota: getQuotaSnapshot({
      allowBackgroundAgyRefresh: sseClients.size > 0,
      onAgyUpdated: () => emitUpdate("quota_updated"),
    }),
    acpCapabilities: roomManager.capabilities(),
    pendingApprovals,
    pendingElicitations: Array.from(pendingElicitations.values()).map((e) => e.record),
    handoffs: handoffStore.all(),
    ...personaStore.snapshot(),
    watchMailbox: watchMailboxManager.listSnapshot(),
    recentMessages,
    artifactsRoot: ARTIFACTS_ROOT,
  };
}

function broadcast(eventName, payload) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

let streamTimer = null;
function emitUpdate(reason = "update") {
  // Token-by-token streaming fires hundreds of times a second: coalesce to ~7/s.
  if (reason === "room_stream") {
    if (streamTimer) return;
    streamTimer = setTimeout(() => {
      streamTimer = null;
      emitUpdate("room_stream_flush");
    }, 150);
    return;
  }
  if (sseClients.size === 0) {
    bus.emit("update", { reason });
    return;
  }
  const snapshot = buildStateSnapshot();
  broadcast("state", { reason, ...snapshot });
  bus.emit("update", { reason });
}

function formatEnvelope(msg, mode) {
  const lines = [];
  lines.push(
    `[Agent Bridge | from=${msg.fromPeerId} | msg_id=${msg.id} | mode=${mode.name}(${mode.id})]`,
  );
  if (msg.replyTo) {
    lines.push(`[Replying to: ${msg.replyTo}]`);
  }
  lines.push(`[Shared artifacts dir: ${msg.artifactsDir}]`);
  lines.push("");
  lines.push(msg.text);
  if (mode.instructions && !msg.replyTo) {
    lines.push("");
    lines.push("---");
    lines.push(mode.instructions);
  }
  if (msg.requireReply) {
    lines.push("");
    lines.push(
      `完成后请调用 Agent Bridge 的 \`send_message\` 工具，传入 \`reply_to: "${msg.id}"\` 将结果回复给发送方。`,
    );
  }
  return lines.join("\n");
}

function countChainTurns(replyToId) {
  let turns = 1;
  let curId = replyToId;
  const seen = new Set();
  while (curId && !seen.has(curId)) {
    seen.add(curId);
    const parent = messages.find((m) => m.id === curId);
    if (!parent) break;
    turns += 1;
    curId = parent.replyTo;
  }
  return turns;
}

function resolveTargetPeer(to) {
  const peers = listAllPeers();
  if (!to) return null;
  // Exact match by id or sessionId
  const exact = peers.find((p) => p.id === to || p.sessionId === to);
  if (exact) return exact;
  // Allow opening older historical sessions (e.g. found via /api/peers/search) directly by explicit client:id
  const explicit = String(to).match(/^(codex|antigravity):(.+)$/i);
  if (explicit) {
    const client = explicit[1].toLowerCase();
    const sessionId = explicit[2];
    return {
      id: `${client}:${sessionId}`,
      client,
      sessionId,
      title: `${client === "codex" ? "Codex" : "Antigravity"} (${sessionId.slice(0, 8)})`,
      cwd: "",
      project: "历史会话",
      state: "idle",
      discovered: true,
    };
  }
  // Friendly client shorthand ("codex" or "antigravity" / "agy")
  const norm = to.toLowerCase() === "agy" ? "antigravity" : to.toLowerCase();
  const byClient = peers.find((p) => p.client === norm);
  if (byClient) return byClient;
  // Fuzzy match by title or project substring
  const q = to.toLowerCase();
  return (
    peers.find(
      (p) =>
        (p.title || "").toLowerCase().includes(q) ||
        (p.project || "").toLowerCase().includes(q),
    ) || null
  );
}

function readPeerTranscript(peerIdOrQuery, maxTurns = 40, { withMeta = false } = {}) {
  const peer = resolveTargetPeer(peerIdOrQuery);
  if (!peer) return withMeta ? { peer: null, turns: [], total: 0, hasMore: false } : { peer: null, turns: [] };
  const driver = getDriver(peer.client);
  if (!driver?.readTranscript) {
    return withMeta ? { peer, turns: [], total: 0, hasMore: false } : { peer, turns: [] };
  }
  const result = driver.readTranscript(peer.sessionId, maxTurns, 20000, { withMeta });
  if (withMeta) {
    return { peer, turns: result.turns, total: result.total, hasMore: result.hasMore };
  }
  return { peer, turns: result };
}

function buildMentionContextBlock(mentionIds, excludePeerId) {
  if (!Array.isArray(mentionIds) || mentionIds.length === 0) return "";
  const sections = [];
  for (const rawId of mentionIds) {
    const resolved = resolveTargetPeer(rawId);
    if (!resolved || resolved.id === excludePeerId) continue;
    const { turns } = readPeerTranscript(resolved.id, 3);
    const lines = [
      `### @${resolved.title} (${resolved.client} · ${resolved.project || "-"} · id=${resolved.id})`,
    ];
    if (turns.length === 0) {
      lines.push("(暂无可读取的最近对话记录)");
    } else {
      for (const t of turns) {
        const label = t.role === "user" ? "用户" : resolved.client === "codex" ? "Codex" : "Antigravity";
        lines.push(`- **${label}**: ${t.text.slice(0, 700)}`);
      }
    }
    sections.push(lines.join("\n"));
  }
  if (sections.length === 0) return "";
  return [
    "",
    "---",
    "[以下为本次 @ 引用对话的最新上下文摘要，供你直接对齐背景]",
    ...sections,
  ].join("\n");
}

async function deliverMessage(msg) {
  const mode = getMode(msg.modeId);
  const envelope = formatEnvelope(msg, mode);
  msg.renderedText = envelope;

  if (msg.toPeerId === "user:workbench" || msg.toPeerId === "user:hud") {
    msg.status = "replied_to_workbench";
    msg.delivery = {
      delivered: true,
      method: "workbench",
      reason: "Reply received and displayed in Agent Bridge Workbench.",
    };
  } else {
    const target = resolveTargetPeer(msg.toPeerId);
    const prefix = msg.toPeerId.includes(":") ? msg.toPeerId.split(":")[0] : "";
    const targetClient = target?.client || prefix || "antigravity";
    const targetSessionId =
      target?.sessionId ||
      (msg.toPeerId.includes(":") ? msg.toPeerId.slice(msg.toPeerId.indexOf(":") + 1) : msg.toPeerId);
    const driver = getDriver(targetClient);

    let outcome = null;
    if (driver?.deliverNative) {
      msg.status = "delivering";
      emitUpdate("delivering");
      outcome = await driver.deliverNative({
        msg,
        envelope,
        target,
        targetSessionId,
        onStream: () => {
          peersCache = { at: 0, value: [] };
          emitUpdate("room_stream");
        },
        onPermission: (params, ctx) =>
          handleAcpPermissionRequest({
            room: {
              id: `native:${ctx?.conversationId || targetSessionId}`,
              title: target?.title || `${driver.label} (${String(targetSessionId).slice(0, 8)})`,
              cwd: target?.cwd || process.cwd(),
              turnCount: 0,
            },
            params,
          }),
        onElicitation: (params, ctx) =>
          handleAcpElicitationRequest({
            scope: "peer",
            scopeId: `${targetClient}:${ctx?.conversationId || targetSessionId}`,
            title: target?.title || `${driver.label} (${String(targetSessionId).slice(0, 8)})`,
            params,
          }),
        onAsyncDone: (res) => {
          msg.status = res.status;
          msg.delivery = res.delivery;
          msg.deliveredAtMs = nowMs();
          peersCache = { at: 0, value: [] };
          rewriteMessagesJournal();
          emitUpdate(res.ok ? "delivered" : "delivery_failed");
          watchMailboxManager.nudge(`${targetClient}:${targetSessionId}`).catch(() => {});
        },
      });
    }

    if (outcome) {
      msg.status = outcome.status;
      msg.delivery = outcome.delivery;
      peersCache = { at: 0, value: [] };
    } else {
      msg.status = "waiting_pickup";
      msg.delivery = {
        delivered: true,
        method: "mailbox-pickup",
        reason: "Stored in Agent Bridge mailbox; recipient reads via get_replies.",
      };
    }
  }

  msg.deliveredAtMs = nowMs();
  rewriteMessagesJournal();
  emitUpdate("delivered");
  bus.emit("message", msg);
  return msg;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk.toString("utf8");
      if (raw.length > 15 * 1024 * 1024) {
        reject(new Error("Body too large"));
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`Invalid JSON: ${err.message}`));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, no-cache, must-revalidate",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  try {
    // Allow token bootstrap on GET /?token=... by setting an HttpOnly cookie
    const isHtmlRoot =
      req.method === "GET" && (url.pathname === "/" || url.pathname === "/hud");
    const auth = checkRemoteAuth(req, url);
    if (!auth.ok) {
      if (auth.rateLimited) {
        sendJson(res, 429, { error: "尝试次数过多，请 5 分钟后再试" });
        return;
      }
      if (isHtmlRoot) {
        const isTunnel = auth.mode === "tunnel";
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Agent Bridge 远程验证</title><style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#fafafa;color:#161618;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px}.card{width:100%;max-width:356px;background:#fff;border:1px solid #e4e4e7;border-radius:22px;padding:24px;display:flex;flex-direction:column;gap:14px;box-shadow:0 12px 32px rgba(0,0,0,.06)}h2{margin:0;font-size:17px;font-weight:700}p{margin:0;font-size:13px;line-height:1.5;color:#71717a}input{padding:11px 13px;border-radius:12px;border:1px solid #d4d4d8;background:#fafafa;color:#161618;font-size:14px;outline:none}input:focus{border-color:#161618;background:#fff}button{padding:11px;border-radius:999px;border:none;background:#222225;color:#fff;font-size:14px;font-weight:600;cursor:pointer}button:hover{opacity:.88}</style></head><body><form class="card" onsubmit="event.preventDefault();location.href='/?token='+encodeURIComponent(document.getElementById('t').value.trim())"><h2>Agent Bridge ${isTunnel ? "公网加密验证" : "远程连接"}</h2><p>${isTunnel ? "当前通过 Cloudflare 公网隧道访问，请输入 Mac 工作台弹窗中显示的 22 位公网访问口令（或直接扫二维码）：" : "请输入 Mac 工作台上显示的远程访问口令："}</p><input id="t" type="password" placeholder="${isTunnel ? "粘贴公网访问口令" : "输入访问口令"}" autocomplete="off" autofocus /><button type="submit">验证并进入工作台</button></form></body></html>`);
        return;
      }
      sendJson(res, 401, { error: "Unauthorized: remote token required" });
      return;
    }

    // Web Workbench (Next.js static export from web/out/index.html)
    if (isHtmlRoot) {
      const nextIndex = path.join(NEXT_OUT_DIR, "index.html");
      if (fs.existsSync(nextIndex)) {
        const headers = {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate",
        };
        const qTok = url.searchParams.get("token");
        if (qTok && auth.matchedToken && safeTokenEqual(qTok, auth.matchedToken)) {
          const secureFlag = isProxiedReq(req) ? "; Secure" : "";
          headers["Set-Cookie"] = `bridge_token=${encodeURIComponent(auth.matchedToken)}; Path=/; HttpOnly; SameSite=Lax${secureFlag}`;
        }
        res.writeHead(200, headers);
        res.end(fs.readFileSync(nextIndex, "utf8"));
      } else {
        sendJson(res, 503, { error: "Web Workbench bundle not built. Run `cd web && npm run build`." });
      }
      return;
    }

    // Serve Next.js static export assets (/_next/static/*, icons, etc.)
    if (req.method === "GET" && !url.pathname.startsWith("/api/") && fs.existsSync(NEXT_OUT_DIR)) {
      const relPath = decodeURIComponent(url.pathname).replace(/^\/+/, "");
      const candidate = path.resolve(NEXT_OUT_DIR, relPath);
      if (
        candidate.startsWith(NEXT_OUT_DIR + path.sep) &&
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isFile()
      ) {
        const ext = path.extname(candidate).toLowerCase();
        const mime = STATIC_MIME[ext] || "application/octet-stream";
        res.writeHead(200, {
          "Content-Type": mime,
          "Cache-Control": url.pathname.startsWith("/_next/static/")
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        });
        fs.createReadStream(candidate).pipe(res);
        return;
      }
    }

    // Remote connection info (only exposed to local Mac for safety)
    if (req.method === "GET" && url.pathname === "/api/remote-info") {
      if (!isLoopbackReq(req)) {
        sendJson(res, 403, { error: "Localhost only" });
        return;
      }
      const classifyIface = (iface, ip) => {
        if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) {
          return { label: "Tailscale 私网（跨网远程）", recommended: true, order: 1 };
        }
        if (/^(utun|ppp|ipsec|tun|tap)/i.test(iface)) {
          return { label: "内网 VPN（仅同内网设备可用）", recommended: false, order: 3 };
        }
        if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) {
          return { label: "家里 / 局域网 Wi-Fi（推荐手机扫码）", recommended: true, order: 0 };
        }
        return { label: "内网 VPN / 企业网（仅同内网设备可用）", recommended: false, order: 2 };
      };
      const ips = getRemoteAddresses()
        .map((x) => ({ ...x, ...classifyIface(x.iface, x.ip) }))
        .sort((a, b) => a.order - b.order);
      const urls = await Promise.all(
        ips.map(async (x) => {
          const fullUrl = `http://${x.ip}:${PORT}/?token=${REMOTE_TOKEN}`;
          let qrDataUrl = "";
          try {
            qrDataUrl = await QRCode.toDataURL(fullUrl, {
              width: 220,
              margin: 2,
              color: { dark: "#111827", light: "#ffffff" },
            });
          } catch {}
          return {
            iface: x.iface,
            ip: x.ip,
            label: x.label,
            recommended: x.recommended,
            url: fullUrl,
            qrDataUrl,
          };
        }),
      );
      const tunnel = tunnelManager.getStatus();
      let tunnelQrDataUrl = "";
      if (tunnel.fullUrl) {
        try {
          tunnelQrDataUrl = await QRCode.toDataURL(tunnel.fullUrl, {
            width: 220,
            margin: 2,
            color: { dark: "#111827", light: "#ffffff" },
          });
        } catch {}
      }
      sendJson(res, 200, {
        port: PORT,
        token: REMOTE_TOKEN,
        urls,
        keepAwake: getKeepAwakeStatus(),
        tunnel: { ...tunnel, qrDataUrl: tunnelQrDataUrl },
      });
      return;
    }

    // Standalone macOS anti-sleep toggle (available for LAN Wi-Fi, VPN, and Public Tunnel alike)
    if (req.method === "GET" && url.pathname === "/api/keep-awake") {
      sendJson(res, 200, { ok: true, keepAwake: getKeepAwakeStatus() });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/keep-awake") {
      const body = await readJsonBody(req);
      const status = setKeepAwake(Boolean(body.enabled));
      sendJson(res, 200, { ok: true, keepAwake: status });
      return;
    }

    // Public Cloudflare Quick Tunnel controls (strictly localhost-only!)
    const buildTunnelPayload = async (st) => {
      let qrDataUrl = "";
      if (st.fullUrl) {
        try {
          qrDataUrl = await QRCode.toDataURL(st.fullUrl, {
            width: 220,
            margin: 2,
            color: { dark: "#111827", light: "#ffffff" },
          });
        } catch {}
      }
      return { ...st, qrDataUrl };
    };

    if (req.method === "GET" && url.pathname === "/api/tunnel/status") {
      if (!isLoopbackReq(req)) {
        sendJson(res, 403, { error: "Localhost only" });
        return;
      }
      sendJson(res, 200, { ok: true, tunnel: await buildTunnelPayload(tunnelManager.getStatus()) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/tunnel/start") {
      if (!isLoopbackReq(req)) {
        sendJson(res, 403, { error: "Localhost only" });
        return;
      }
      try {
        const st = await tunnelManager.start();
        sendJson(res, 200, { ok: true, tunnel: await buildTunnelPayload(st) });
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          error: err.message || String(err),
          tunnel: await buildTunnelPayload(tunnelManager.getStatus()),
        });
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/tunnel/stop") {
      if (!isLoopbackReq(req)) {
        sendJson(res, 403, { error: "Localhost only" });
        return;
      }
      const st = tunnelManager.stop();
      sendJson(res, 200, { ok: true, tunnel: await buildTunnelPayload(st) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/tunnel/rotate-token") {
      if (!isLoopbackReq(req)) {
        sendJson(res, 403, { error: "Localhost only" });
        return;
      }
      const st = tunnelManager.rotateToken();
      if (!st) {
        sendJson(res, 400, { error: "公网隧道未启动" });
        return;
      }
      sendJson(res, 200, { ok: true, tunnel: await buildTunnelPayload(st) });
      return;
    }

    // Helper to safely decode `file://...#L10-L20` and URL-encoded UTF-8 paths
    const normalizeLocalFilePath = (raw) => {
      let cleaned = String(raw || "").trim();
      cleaned = cleaned.replace(/^file:\/\//i, "");
      const hashIdx = cleaned.indexOf("#");
      if (hashIdx >= 0) cleaned = cleaned.slice(0, hashIdx);
      const qIdx = cleaned.indexOf("?");
      if (qIdx >= 0) cleaned = cleaned.slice(0, qIdx);
      try {
        cleaned = decodeURIComponent(cleaned);
      } catch {}
      return path.resolve(cleaned);
    };

    const isAllowedLocalPath = (resolved) => {
      const homeRoot = path.resolve(os.homedir());
      return (
        resolved === homeRoot ||
        resolved.startsWith(homeRoot + path.sep) ||
        ALLOWED_IMAGE_ROOTS.some(
          (root) =>
            resolved === path.resolve(root) ||
            resolved.startsWith(path.resolve(root) + path.sep),
        )
      );
    };

    // Local image proxy (supports workspace images under $HOME as well as Antigravity / Codex / Agent Bridge dirs)
    if (req.method === "GET" && url.pathname === "/api/local-image") {
      const rawPath = url.searchParams.get("path") || "";
      const resolved = normalizeLocalFilePath(rawPath);
      const ext = path.extname(resolved).toLowerCase();
      const mime = IMAGE_MIME[ext];
      if (!mime || !isAllowedLocalPath(resolved) || !fs.existsSync(resolved)) {
        sendJson(res, 404, { error: "Image not found or path not allowed" });
        return;
      }
      const headers = {
        "Content-Type": mime,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      };
      if (ext === ".svg") {
        headers["Content-Security-Policy"] = "sandbox";
      }
      res.writeHead(200, headers);
      fs.createReadStream(resolved).pipe(res);
      return;
    }

    // In-app preview of local Markdown / text / code / image files referenced in agent replies or workspace tree
    if (req.method === "GET" && url.pathname === "/api/local-file") {
      const rawPath = String(url.searchParams.get("path") || "").trim();
      if (!rawPath) {
        sendJson(res, 400, { error: "path is required" });
        return;
      }
      const resolved = normalizeLocalFilePath(rawPath);
      if (!isAllowedLocalPath(resolved) || !fs.existsSync(resolved)) {
        sendJson(res, 404, { error: "文件不存在或不在允许访问的目录内" });
        return;
      }
      const baseName = path.basename(resolved).toLowerCase();
      if (/^\.env(\.|$)|id_rsa|id_ed25519|\.(pem|key|p12|keystore)$/i.test(baseName)) {
        sendJson(res, 403, { error: "出于安全保护，禁止预览密钥或环境变量文件" });
        return;
      }
      const stat = fs.statSync(resolved);
      if (stat.isDirectory()) {
        sendJson(res, 200, { ok: true, isDirectory: true, path: resolved, name: path.basename(resolved) });
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      if (IMAGE_MIME[ext]) {
        sendJson(res, 200, {
          ok: true,
          isImage: true,
          path: resolved,
          name: path.basename(resolved),
          ext,
          size: stat.size,
        });
        return;
      }
      const maxBytes = 512 * 1024;
      const readBytes = Math.min(stat.size, maxBytes);
      const fd = fs.openSync(resolved, "r");
      const buf = Buffer.alloc(readBytes);
      fs.readSync(fd, buf, 0, readBytes, 0);
      fs.closeSync(fd);
      const isBinary = buf.subarray(0, Math.min(buf.length, 4096)).includes(0);
      if (isBinary) {
        sendJson(res, 200, {
          ok: true,
          isBinary: true,
          path: resolved,
          name: path.basename(resolved),
          ext,
          size: stat.size,
        });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        path: resolved,
        name: path.basename(resolved),
        ext,
        isMarkdown: ext === ".md" || ext === ".markdown" || ext === ".mdx",
        size: stat.size,
        truncated: stat.size > maxBytes,
        content: buf.toString("utf8"),
      });
      return;
    }

    // Open a local artifacts/project folder or file in macOS Finder/default app (this Mac only)
    if (req.method === "POST" && url.pathname === "/api/open-path") {
      if (!isLoopbackReq(req)) {
        sendJson(res, 403, { error: "Only available on this Mac" });
        return;
      }
      const body = await readJsonBody(req);
      const rawPath = String(body.path || "").trim();
      const resolved = normalizeLocalFilePath(rawPath);
      if (!isAllowedLocalPath(resolved) || !fs.existsSync(resolved)) {
        sendJson(res, 404, { error: "Path not found or not allowed" });
        return;
      }
      if (process.platform === "darwin") {
        const args = body.reveal ? ["-R", resolved] : [resolved];
        import("node:child_process").then(({ execFile }) => {
          execFile("open", args, () => {});
        });
      }
      sendJson(res, 200, { ok: true, opened: resolved });
      return;
    }

    // Upload / paste image from Workbench composer (base64 dataUrl)
    if (req.method === "POST" && url.pathname === "/api/uploads") {
      const body = await readJsonBody(req);
      const dataUrl = String(body.dataUrl || "");
      const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/i);
      if (!m) {
        sendJson(res, 400, { error: "Invalid image dataUrl" });
        return;
      }
      const ext = m[1].toLowerCase() === "jpeg" ? "jpg" : m[1].toLowerCase();
      const buf = Buffer.from(m[2], "base64");
      const filename = `img_${Date.now()}_${crypto.randomBytes(3).toString("hex")}.${ext}`;
      const filePath = path.join(UPLOADS_ROOT, filename);
      fs.writeFileSync(filePath, buf);
      sendJson(res, 200, {
        ok: true,
        path: filePath,
        previewUrl: `/api/local-image?path=${encodeURIComponent(filePath)}`,
      });
      return;
    }

    // SSE stream
    if (req.method === "GET" && url.pathname === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "Access-Control-Allow-Origin": "*",
      });
      sseClients.add(res);
      res.write(
        `event: state\ndata: ${JSON.stringify({ reason: "init", ...buildStateSnapshot() })}\n\n`,
      );
      req.on("close", () => {
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/state") {
      // Allow HUD/clients polling /api/state to trigger stale (>10m) Agy quota refresh on demand
      getQuotaSnapshot({
        allowBackgroundAgyRefresh: true,
        onAgyUpdated: () => emitUpdate("quota_updated"),
      });
      sendJson(res, 200, buildStateSnapshot());
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/quota/refresh") {
      const quota = await refreshAllQuotas();
      emitUpdate("quota_updated");
      sendJson(res, 200, { ok: true, quota });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/modes") {
      sendJson(res, 200, {
        activeModeId: configState.activeModeId,
        globalRequireApproval: configState.globalRequireApproval,
        modes: loadModes(),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/mode") {
      const body = await readJsonBody(req);
      if (typeof body.modeId === "string" && body.modeId) {
        const mode = getMode(body.modeId);
        configState.activeModeId = mode.id;
      }
      if (typeof body.globalRequireApproval === "boolean") {
        configState.globalRequireApproval = body.globalRequireApproval;
      }
      if (
        body.hudDisplayMode === "notch" ||
        body.hudDisplayMode === "floating" ||
        body.hudDisplayMode === "menubar"
      ) {
        configState.hudDisplayMode = body.hudDisplayMode;
      }
      if (typeof body.defaultWorkspaceDir === "string") {
        const cleaned = expandHomePath(body.defaultWorkspaceDir);
        if (cleaned) {
          fs.mkdirSync(cleaned, { recursive: true, mode: 0o700 });
          configState.defaultWorkspaceDir = cleaned;
        } else {
          configState.defaultWorkspaceDir = "";
        }
      }
      persistConfig();
      emitUpdate("mode_changed");
      sendJson(res, 200, { ok: true, ...configState });
      return;
    }

    // ACP Dual-Agent Live Room endpoints
    if (req.method === "GET" && url.pathname === "/api/rooms") {
      sendJson(res, 200, {
        rooms: roomManager.listRooms(),
        acpCapabilities: roomManager.capabilities(),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/rooms") {
      const body = await readJsonBody(req);
      const mode = getMode(body.modeId || configState.activeModeId);
      let agentIdentities = body.agentIdentities && typeof body.agentIdentities === "object" ? body.agentIdentities : null;
      let allowAgentMentions = typeof body.allowAgentMentions === "boolean" ? body.allowAgentMentions : true;
      let modelDefaults = {};
      if (body.teamId) {
        const team = personaStore.getTeam(String(body.teamId));
        if (team) {
          const resolved = personaStore.resolveAssignments(team.assignments);
          agentIdentities = resolved.identities;
          modelDefaults = resolved.defaults;
          if (typeof body.allowAgentMentions !== "boolean") {
            allowAgentMentions = team.allowAgentMentions !== false;
          }
        }
      } else if (body.personaAssignments && typeof body.personaAssignments === "object") {
        const resolved = personaStore.resolveAssignments(body.personaAssignments);
        agentIdentities = resolved.identities;
        modelDefaults = resolved.defaults;
      }
      const room = roomManager.createRoom({
        title: String(body.title || "").trim(),
        cwd: resolveSessionCwd(body.cwd),
        maxTurns: Number(body.maxTurns || 4),
        firstSpeaker: String(body.firstSpeaker || "antigravity"),
        allowAgentMentions,
        modeName: mode.name,
        modeInstructions: mode.instructions || "",
        agentIdentities,
        agyModel: modelDefaults.antigravity?.model || "",
        agyEffort: modelDefaults.antigravity?.effort || "",
        agyMode: modelDefaults.antigravity?.mode || "",
        codexModel: modelDefaults.codex?.model || "",
        codexEffort: modelDefaults.codex?.effort || "",
        codexMode: modelDefaults.codex?.mode || "",
        initialPrompt: String(body.text || "").trim(),
      });
      sendJson(res, 200, { ok: true, room });
      return;
    }

    const roomMsgMatch = url.pathname.match(/^\/api\/rooms\/([^/]+)\/message$/);
    if (req.method === "POST" && roomMsgMatch) {
      const roomId = decodeURIComponent(roomMsgMatch[1]);
      const body = await readJsonBody(req);
      const rawText = String(body.text || "").trim();
      const images = Array.isArray(body.images) ? body.images.filter(Boolean) : [];
      const mentions = Array.isArray(body.mentions) ? body.mentions.filter(Boolean) : [];
      const quotes = normalizeQuotes(body.quotes);
      if (!rawText && images.length === 0 && quotes.length === 0) {
        sendJson(res, 400, { error: "text is required" });
        return;
      }
      const existing = roomManager.getRoom(roomId);
      if (!existing) {
        sendJson(res, 404, { error: "Room not found" });
        return;
      }
      const mentionContext =
        mentions.length > 0 ? buildMentionContextBlock(mentions, null) : "";
      const text =
        (images.length > 0
          ? `${rawText || "请查看附带的图片"}\n\n${images.map((p) => `![attached](${p})`).join("\n")}`
          : rawText) + mentionContext;

      // If room is currently running, trigger mid-turn ACP steer when explicitly requested (`steer: true` or `@!` prefix),
      // otherwise queue as a recallable live interjection for the very next turn!
      if (existing.status === "running") {
        const wantSteer = body.steer === true || /^@!/.test(rawText);
        const cleanSteerText = /^@!/.test(rawText) ? text.replace(/^@!\s*/, "") : text;
        const interjectRes = await roomManager.interject(roomId, cleanSteerText, {
          quotes,
          steer: wantSteer,
        });
        sendJson(res, 200, {
          ok: true,
          interjected: true,
          steered: Boolean(interjectRes?.steered),
          room: roomManager.getRoom(roomId),
        });
        return;
      }
      // Otherwise start/resume conversation asynchronously while SSE streams chunks live
      const activeMode = getMode(body.modeId || configState.activeModeId);
      existing.modeName = activeMode.name;
      existing.modeInstructions = activeMode.instructions || "";
      roomManager
        .startConversation(roomId, text, {
          extraTurns: body.maxTurns,
          target: body.target || "both",
          preferredSpeaker: body.preferredSpeaker || null,
          allowAgentMentions:
            typeof body.allowAgentMentions === "boolean" ? body.allowAgentMentions : null,
          quotes,
        })
        .catch(() => {});
      sendJson(res, 200, { ok: true, room: roomManager.getRoom(roomId) });
      return;
    }

    const roomExportMatch = url.pathname.match(/^\/api\/rooms\/([^/]+)\/export\.md$/);
    if (req.method === "GET" && roomExportMatch) {
      const roomId = decodeURIComponent(roomExportMatch[1]);
      const room = roomManager.getRoom(roomId);
      if (!room) {
        sendJson(res, 404, { error: "Room not found" });
        return;
      }
      const lines = [
        `# ${room.title}`,
        ``,
        `- **Room ID**: \`${room.id}\``,
        `- **项目目录**: \`${room.cwd}\``,
        `- **Codex Thread ID**: ${room.codexThreadId ? `\`${room.codexThreadId}\`（续聊命令：\`codex resume ${room.codexThreadId}\`）` : "尚未生成"}`,
        `- **Antigravity Session ID**: ${room.agySessionId ? `\`${room.agySessionId}\`` : "尚未生成"}`,
        `- **归档文件**: \`${path.join(DATA_DIR, "rooms", `${room.id}.json`)}\``,
        ``,
        `---`,
        ``,
      ];
      for (const m of room.messages || []) {
        if (m.sender === "system") continue;
        const who = m.sender === "user" ? "用户" : m.sender === "codex" ? "Codex" : "Antigravity (ACP)";
        const ts = m.createdAtMs ? new Date(m.createdAtMs).toLocaleString("zh-CN") : "";
        const quoteBlock =
          Array.isArray(m.quotes) && m.quotes.length > 0
            ? m.quotes
                .map((q) => {
                  const hdr = q.source ? `> **[${q.source}]**\n` : "";
                  return (
                    hdr +
                    String(q.text || "")
                      .split(/\r?\n/)
                      .map((l) => `> ${l}`)
                      .join("\n")
                  );
                })
                .join("\n\n") + "\n\n"
            : "";
        lines.push(`## ${who}${ts ? ` (${ts})` : ""}`, ``, quoteBlock + String(m.text || ""), ``, `---`, ``);
      }
      const md = lines.join("\n");
      res.writeHead(200, {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="${room.id}.md"`,
        "Cache-Control": "no-store",
      });
      res.end(md);
      return;
    }

    // Modular extension routes (room memory, elicitations, handoff + preview, watch/mailbox, git diff)
    const handledExtension = await handleExtensionRoutes(req, res, url, {
      readJsonBody,
      sendJson,
      roomManager,
      handoffStore,
      personaStore,
      watchMailboxManager,
      pendingElicitations,
      resolveTargetPeer,
      readPeerTranscript,
      resolveSessionCwd,
      expandHomePath,
      handleAcpPermissionRequest,
      handleAcpElicitationRequest,
      invalidatePeersCache: () => {
        peersCache = { at: 0, value: [] };
      },
      emitUpdate,
    });
    if (handledExtension) return;

    const roomDeleteMatch = url.pathname.match(/^\/api\/rooms\/([^/]+)$/);
    if (req.method === "DELETE" && roomDeleteMatch) {
      const roomId = decodeURIComponent(roomDeleteMatch[1]);
      const ok = roomManager.deleteRoom(roomId);
      if (!ok) {
        sendJson(res, 404, { error: "Room not found" });
        return;
      }
      sendJson(res, 200, { ok: true, deleted: roomId });
      return;
    }

    const roomContinueMatch = url.pathname.match(/^\/api\/rooms\/([^/]+)\/continue$/);
    if (req.method === "POST" && roomContinueMatch) {
      const roomId = decodeURIComponent(roomContinueMatch[1]);
      const existing = roomManager.getRoom(roomId);
      if (!existing) {
        sendJson(res, 404, { error: "Room not found" });
        return;
      }
      if (existing.status === "running") {
        sendJson(res, 409, { error: "畅聊室正在运行" });
        return;
      }
      try {
        const pending = roomManager.continueRoom(roomId);
        pending.catch(() => {});
      } catch (err) {
        sendJson(res, 400, { error: err.message });
        return;
      }
      sendJson(res, 200, { ok: true, room: roomManager.getRoom(roomId) });
      return;
    }

    const roomCompactMatch = url.pathname.match(/^\/api\/rooms\/([^/]+)\/compact$/);
    if (req.method === "POST" && roomCompactMatch) {
      const roomId = decodeURIComponent(roomCompactMatch[1]);
      const existing = roomManager.getRoom(roomId);
      if (!existing) {
        sendJson(res, 404, { error: "Room not found" });
        return;
      }
      if (existing.status === "running") {
        sendJson(res, 409, { error: "畅聊室正在运行中，请等本轮结束或先暂停后再压缩上下文" });
        return;
      }
      const body = await readJsonBody(req);
      const target =
        body.target === "antigravity" || body.target === "codex" ? body.target : "both";
      const note = String(body.note || "").trim();
      try {
        const result = await roomManager.compactRoom(roomId, { target, note });
        sendJson(res, 200, { ok: true, room: result.room, results: result.results });
      } catch (err) {
        sendJson(res, 400, { error: err?.message || "压缩上下文失败" });
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/doctor") {
      if (!isLoopbackReq(req)) {
        sendJson(res, 403, { error: "Only available on this Mac" });
        return;
      }
      sendJson(res, 200, await runDoctor());
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/agy/runtime") {
      const agyBin = findAgyBinary();
      const refresh = url.searchParams.get("refresh") === "1";
      const runtime = refresh
        ? await probeAgyRuntime({ agyBin, env: buildAgyProxyEnv(), includeAcp: true })
        : getAgyRuntimeInfo(agyBin);
      if (refresh) emitUpdate("agy_runtime_probed");
      sendJson(res, 200, { ok: true, agyAvailable: Boolean(agyBin), runtime });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/agy/update") {
      if (!isLoopbackReq(req)) {
        sendJson(res, 403, { error: "仅允许在本机 Mac 执行 agy CLI 更新" });
        return;
      }
      const agyBin = findAgyBinary();
      const result = await runAgyCliUpdate({ agyBin, env: buildAgyProxyEnv() });
      emitUpdate("agy_cli_updated");
      sendJson(res, result.ok ? 200 : 500, result);
      return;
    }

    const roomConfigMatch = url.pathname.match(/^\/api\/rooms\/([^/]+)\/config$/);
    if (req.method === "POST" && roomConfigMatch) {
      const roomId = decodeURIComponent(roomConfigMatch[1]);
      const body = await readJsonBody(req);
      const room = roomManager.updateConfig(roomId, body);
      if (!room) {
        sendJson(res, 404, { error: "Room not found" });
        return;
      }
      sendJson(res, 200, { ok: true, room });
      return;
    }

    const roomStopMatch = url.pathname.match(/^\/api\/rooms\/([^/]+)\/stop$/);
    if (req.method === "POST" && roomStopMatch) {
      const roomId = decodeURIComponent(roomStopMatch[1]);
      const room = roomManager.stopRoom(roomId);
      if (!room) {
        sendJson(res, 404, { error: "Room not found" });
        return;
      }
      sendJson(res, 200, { ok: true, room });
      return;
    }

    const roomRecallMatch = url.pathname.match(/^\/api\/rooms\/([^/]+)\/messages\/([^/]+)$/);
    if (req.method === "DELETE" && roomRecallMatch) {
      const roomId = decodeURIComponent(roomRecallMatch[1]);
      const msgId = decodeURIComponent(roomRecallMatch[2]);
      const resRecall = roomManager.recallMessage(roomId, msgId);
      if (!resRecall) {
        sendJson(res, 404, { error: "Room not found" });
        return;
      }
      if (!resRecall.ok) {
        sendJson(res, resRecall.delivered ? 409 : 404, {
          error: resRecall.delivered
            ? "该消息已送达模型上下文，无法撤回"
            : "Message not found",
        });
        return;
      }
      sendJson(res, 200, { ok: true, room: resRecall.room });
      return;
    }

    // Side Thread endpoints (形态 A: 划词 / 针对某条消息的侧边追问抽屉)
    if (req.method === "GET" && url.pathname === "/api/side-threads") {
      const parentKey = url.searchParams.get("parentKey") || null;
      sendJson(res, 200, {
        sideThreads: sideThreadManager.listThreads(parentKey),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/side-threads") {
      const body = await readJsonBody(req);
      const parentKey = String(body.parentKey || "global").trim();
      let parentTitle = String(body.parentTitle || "").trim();
      let cwd = String(body.cwd || "").trim();
      let parentContext = String(body.parentContext || "").trim();

      if (!parentContext || !cwd || !parentTitle) {
        if (parentKey.startsWith("room:")) {
          const room = roomManager.getRoom(parentKey.slice(5));
          if (room) {
            if (!parentTitle) parentTitle = room.title;
            if (!cwd) cwd = room.cwd;
            if (!parentContext) {
              parentContext = (room.messages || [])
                .filter((m) => m.sender !== "system" && !m.streaming)
                .slice(-5)
                .map((m) => {
                  const who =
                    m.sender === "user" ? "用户" : m.sender === "codex" ? "Codex" : "Antigravity";
                  return `【${who}】${String(m.text || "").slice(0, 600)}`;
                })
                .join("\n\n");
            }
          }
        } else if (parentKey.startsWith("peer:")) {
          const peerId = parentKey.slice(5);
          const { peer, turns } = readPeerTranscript(peerId, 4);
          if (peer) {
            if (!parentTitle) parentTitle = peer.title;
            if (!cwd) cwd = peer.cwd || process.cwd();
            if (!parentContext && turns.length > 0) {
              parentContext = turns
                .map((t) => {
                  const who =
                    t.role === "user" ? "用户" : peer.client === "codex" ? "Codex" : "Antigravity";
                  return `【${who}】${String(t.text || "").slice(0, 600)}`;
                })
                .join("\n\n");
            }
          }
        }
      }

      const thread = sideThreadManager.createThread({
        parentKey,
        parentTitle,
        cwd: cwd || process.cwd(),
        agent: String(body.agent || "antigravity"),
        anchorQuote: body.anchorQuote || null,
        parentContext,
        initialText: String(body.text || "").trim(),
        title: String(body.title || "").trim(),
        model: String(body.model || "").trim(),
        effort: String(body.effort || "").trim(),
        mode: String(body.mode || "").trim(),
      });
      sendJson(res, 200, { ok: true, thread });
      return;
    }

    const stMsgMatch = url.pathname.match(/^\/api\/side-threads\/([^/]+)\/message$/);
    if (req.method === "POST" && stMsgMatch) {
      const stId = decodeURIComponent(stMsgMatch[1]);
      const body = await readJsonBody(req);
      const text = String(body.text || "").trim();
      const quotes = normalizeQuotes(body.quotes);
      if (!text && quotes.length === 0) {
        sendJson(res, 400, { error: "text is required" });
        return;
      }
      const existing = sideThreadManager.getThread(stId);
      if (!existing) {
        sendJson(res, 404, { error: "Side thread not found" });
        return;
      }
      if (existing.status === "running") {
        sendJson(res, 409, { error: "该侧边追问正在回复中" });
        return;
      }
      sideThreadManager
        .sendMessage(stId, text, {
          agent: body.agent,
          quotes,
          model: body.model,
          effort: body.effort,
          mode: body.mode,
        })
        .catch(() => {});
      sendJson(res, 200, { ok: true, thread: sideThreadManager.getThread(stId) });
      return;
    }

    const stStopMatch = url.pathname.match(/^\/api\/side-threads\/([^/]+)\/stop$/);
    if (req.method === "POST" && stStopMatch) {
      const stId = decodeURIComponent(stStopMatch[1]);
      const thread = sideThreadManager.stopThread(stId);
      if (!thread) {
        sendJson(res, 404, { error: "Side thread not found" });
        return;
      }
      sendJson(res, 200, { ok: true, thread });
      return;
    }

    const stCompactMatch = url.pathname.match(/^\/api\/side-threads\/([^/]+)\/compact$/);
    if (req.method === "POST" && stCompactMatch) {
      const stId = decodeURIComponent(stCompactMatch[1]);
      const existing = sideThreadManager.getThread(stId);
      if (!existing) {
        sendJson(res, 404, { error: "Side thread not found" });
        return;
      }
      if (existing.status === "running") {
        sendJson(res, 409, { error: "该侧边追问正在回复中，请稍候或先停止后再压缩" });
        return;
      }
      const body = await readJsonBody(req);
      try {
        const thread = await sideThreadManager.compactThread(stId, {
          note: String(body.note || "").trim(),
        });
        sendJson(res, 200, { ok: true, thread });
      } catch (err) {
        sendJson(res, 400, { error: err?.message || "压缩失败" });
      }
      return;
    }

    const nativeHistoryMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/native-history$/);
    if (req.method === "POST" && nativeHistoryMatch) {
      const key = decodeURIComponent(nativeHistoryMatch[1]);
      const peer = listAllPeers().find(p => p.id === key);
      if (!peer) {
        sendJson(res, 400, { error: "会话不存在" }); return;
      }
      const body = await readJsonBody(req);
      if (!["capabilities", "turns", "fork", "revert"].includes(body.action) ||
          (body.beforeTurnId != null && typeof body.beforeTurnId !== "string") ||
          (body.action === "revert" && body.confirm !== true)) {
        sendJson(res, 400, { error: "无效操作，回退需要明确确认" }); return;
      }
      const result = await nativeHistoryRequest(peer, body.action, {
        beforeTurnId: body.beforeTurnId, cursor: body.cursor, confirm: body.confirm,
      });
      if (result.ok && ["fork", "revert"].includes(body.action)) {
        peersCache = { at: 0, value: [] };
        broadcast("state", buildStateSnapshot());
      }
      sendJson(res, result.ok ? 200 : 409, result); return;
    }

    const sessionCompactMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/compact$/);
    if (req.method === "POST" && sessionCompactMatch) {
      const sessionKey = decodeURIComponent(sessionCompactMatch[1]);
      const peer = listAllPeers().find((p) => p.id === sessionKey);
      const body = await readJsonBody(req).catch(() => ({}));
      const note = String(body.note || "").trim();
      if (sessionKey.startsWith("codex:")) {
        const threadId = sessionKey.slice("codex:".length);
        const result = await compactCodexThread(threadId, { cwd: peer?.cwd || process.cwd() });
        if (!result.ok) {
          sendJson(res, 400, { error: result.error || "Codex 上下文压缩失败" });
          return;
        }
        peersCache = { at: 0, value: [] };
        broadcast("state", buildStateSnapshot());
        sendJson(res, 200, {
          ok: true,
          compacted: true,
          message: "Codex 上下文已压缩",
          usage: result.usage || null,
        });
        return;
      }
      if (sessionKey.startsWith("antigravity:")) {
        const conversationId = sessionKey.slice("antigravity:".length);
        const result = await compactAntigravityNativeSession({
          conversationId,
          cwd: peer?.cwd || "",
          appDataDir: peer?.appDataDir || "",
          note,
          onStream: () => {
            peersCache = { at: 0, value: [] };
            emitUpdate("room_stream");
          },
          onDone: () => {
            peersCache = { at: 0, value: [] };
            emitUpdate("agy_compacted");
          },
        });
        if (!result.ok) {
          sendJson(res, result.conflict ? 409 : 400, {
            error: result.error || "Antigravity 原生上下文压缩失败",
          });
          return;
        }
        peersCache = { at: 0, value: [] };
        broadcast("state", buildStateSnapshot());
        sendJson(res, 200, {
          ok: true,
          compacted: true,
          message: "Antigravity 原厂上下文已压缩",
          usage: result.usage || null,
        });
        return;
      }
      sendJson(res, 404, { error: "Session not found" });
      return;
    }

    const sessionStopMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/stop$/);
    if (req.method === "POST" && sessionStopMatch) {
      const sessionKey = decodeURIComponent(sessionStopMatch[1]);
      if (sessionKey.startsWith("antigravity:")) {
        const conversationId = sessionKey.slice("antigravity:".length);
        const stopped = stopAntigravityNativeSession(conversationId);
        peersCache = { at: 0, value: [] };
        emitUpdate("session_stopped");
        sendJson(res, 200, { ok: true, stopped });
        return;
      }
      sendJson(res, 400, { error: "仅支持停止正在流式注入的 Antigravity 原厂会话" });
      return;
    }

    const stDeleteMatch = url.pathname.match(/^\/api\/side-threads\/([^/]+)$/);
    if (req.method === "DELETE" && stDeleteMatch) {
      const stId = decodeURIComponent(stDeleteMatch[1]);
      const ok = sideThreadManager.deleteThread(stId);
      if (!ok) {
        sendJson(res, 404, { error: "Side thread not found" });
        return;
      }
      sendJson(res, 200, { ok: true, deleted: stId });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/peers") {
      sendJson(res, 200, { peers: listAllPeers() });
      return;
    }

    // Search across full local SQLite history (including older & archived Codex/Agy sessions)
    if (req.method === "GET" && url.pathname === "/api/peers/search") {
      const q = String(url.searchParams.get("q") || "").trim();
      const limit = Math.min(80, Math.max(1, Number(url.searchParams.get("limit") || 40)));
      if (!q) {
        sendJson(res, 200, { peers: [] });
        return;
      }
      const excludeThreadIds = collectManagedCodexThreadIds();
      const found = [
        ...discoverCodexThreads(limit, { excludeThreadIds, search: q, includeArchived: true }),
        ...discoverAntigravitySessions(limit, { search: q }),
      ].sort((a, b) => (b.lastSeenMs || 0) - (a.lastSeenMs || 0));
      sendJson(res, 200, { peers: found.slice(0, limit) });
      return;
    }

    // Load full (or extended) message history for long Live Rooms beyond the 80-message SSE cap
    const roomMsgsMatch = url.pathname.match(/^\/api\/rooms\/([^/]+)\/messages$/);
    if (req.method === "GET" && roomMsgsMatch) {
      const roomId = decodeURIComponent(roomMsgsMatch[1]);
      const room = roomManager.getRoom(roomId);
      if (!room) {
        sendJson(res, 404, { error: "Room not found" });
        return;
      }
      const all = url.searchParams.get("all") === "1";
      const limit = all ? 0 : Math.min(1000, Math.max(20, Number(url.searchParams.get("limit") || 300)));
      const list = room.messages || [];
      const sliced = limit > 0 ? list.slice(-limit) : list;
      sendJson(res, 200, {
        roomId: room.id,
        messages: sliced,
        total: list.length,
        hasMore: list.length > sliced.length,
      });
      return;
    }

    // Force refresh sessions from Codex & Antigravity SQLite DBs
    if (req.method === "POST" && url.pathname === "/api/refresh") {
      // Drop stale synthetic entries that no longer exist on disk
      const liveCodex = new Set(discoverCodexThreads(50).map((p) => p.id));
      const liveAgy = new Set(discoverAntigravitySessions(50).map((p) => p.id));
      for (const [id, peer] of registeredPeers.entries()) {
        const ageMs = nowMs() - (peer.lastSeenMs || 0);
        if (ageMs > 30000 && !liveCodex.has(id) && !liveAgy.has(id)) {
          registeredPeers.delete(id);
        }
      }
      emitUpdate("manual_refresh");
      sendJson(res, 200, buildStateSnapshot());
      return;
    }

    // Create a brand new Codex or Antigravity conversation
    if (req.method === "POST" && url.pathname === "/api/sessions/new") {
      const body = await readJsonBody(req);
      const client = String(body.client || "codex").toLowerCase();
      const cwd = resolveSessionCwd(body.cwd);
      const title = String(body.title || "").trim();
      const text = String(body.text || "").trim();
      const model = String(body.model || "").trim();
      const reasoningEffort = String(body.reasoningEffort || "").trim();

      if (client === "codex") {
        const resStart = await startCodexThread({
          cwd,
          text,
          model,
          reasoningEffort,
          messageId: makeId("init"),
        });
        if (!resStart.ok) {
          sendJson(res, 500, { error: resStart.error });
          return;
        }
        const id = `codex:${resStart.threadId}`;
        const peer = {
          id,
          client: "codex",
          sessionId: resStart.threadId,
          title: title || text.slice(0, 60) || `Codex (${resStart.threadId.slice(0, 8)})`,
          cwd,
          project: cwd ? path.basename(cwd) : "Codex",
          model,
          reasoningEffort,
          state: "active",
          capabilities: ["codex", "computer-use"],
          lastSeenMs: nowMs(),
        };
        registeredPeers.set(id, peer);
        peersCache = { at: 0, value: [] };
        emitUpdate("session_created");
        sendJson(res, 200, { ok: true, peerId: id, peer, detail: resStart });
        return;
      }

      if (client === "antigravity" || client === "agy") {
        // Resolve the exact Antigravity projectId matching the selected cwd
        let resolvedProjectId = String(body.projectId || "").trim();
        if (!resolvedProjectId && cwd) {
          const allAgy = discoverAntigravitySessions(100);
          const match = allAgy.find((p) => p.cwd === cwd && p.projectId);
          if (match) resolvedProjectId = match.projectId;
        }
        const resStart = await startAntigravitySession({
          title,
          text,
          projectId: resolvedProjectId,
          cwd,
          model,
          effort: reasoningEffort,
          mode: String(body.mode || "").trim(),
          appDataDir: String(body.appDataDir || "").trim(),
          onStream: () => {
            peersCache = { at: 0, value: [] };
            emitUpdate("room_stream");
          },
          onDone: () => {
            peersCache = { at: 0, value: [] };
            emitUpdate("session_updated");
          },
        });
        if (!resStart.ok) {
          sendJson(res, 500, { error: resStart.error });
          return;
        }
        const id = `antigravity:${resStart.conversationId}`;
        const peer = {
          id,
          client: "antigravity",
          sessionId: resStart.conversationId,
          title: resStart.title || title || text.slice(0, 60) || "新 Antigravity 对话",
          cwd,
          project: cwd ? path.basename(cwd) : "Antigravity",
          projectId: resolvedProjectId,
          appDataDir: resStart.appDataDir || "antigravity",
          source: resStart.source || "desktop",
          nativeInjectable: Boolean(findAgyBinary()),
          state: text ? "running" : "idle",
          capabilities: ["antigravity", "browser", "acp-resume"],
          lastSeenMs: nowMs(),
        };
        registeredPeers.set(id, peer);
        peersCache = { at: 0, value: [] };
        emitUpdate("session_created");
        sendJson(res, 200, { ok: true, peerId: id, peer, detail: resStart });
        return;
      }

      sendJson(res, 400, { error: `Unsupported client: ${client}` });
      return;
    }

    // Workspace view preferences & conversation management (hide/pin folders, rename/pin/archive items)
    if (req.method === "POST" && url.pathname === "/api/workspace/prefs") {
      const body = await readJsonBody(req);
      const action = String(body.action || "").trim();
      const prefs = normalizeWorkspacePrefs(configState.workspacePrefs);
      let nativeNote = "";

      const toggleIn = (arr, val) => {
        const s = new Set(arr);
        if (s.has(val)) s.delete(val);
        else s.add(val);
        return Array.from(s);
      };

      if (action === "hideProject" && body.project) {
        const proj = String(body.project).trim();
        if (!prefs.hiddenProjects.includes(proj)) prefs.hiddenProjects.push(proj);
        prefs.pinnedProjects = prefs.pinnedProjects.filter((p) => p !== proj);
      } else if (action === "unhideProject" && body.project) {
        const proj = String(body.project).trim();
        prefs.hiddenProjects = prefs.hiddenProjects.filter((p) => p !== proj);
      } else if (action === "unhideAllProjects") {
        prefs.hiddenProjects = [];
      } else if (action === "togglePinProject" && body.project) {
        const proj = String(body.project).trim();
        prefs.pinnedProjects = toggleIn(prefs.pinnedProjects, proj);
        prefs.hiddenProjects = prefs.hiddenProjects.filter((p) => p !== proj);
      } else if (action === "togglePinItem" && body.itemKey) {
        const key = String(body.itemKey).trim();
        prefs.pinnedItems = toggleIn(prefs.pinnedItems, key);
        if (key.startsWith("peer:antigravity:")) {
          const cid = key.slice("peer:antigravity:".length);
          const pinned = prefs.pinnedItems.includes(key);
          await updateAntigravityConversation(cid, { pinned }).catch(() => {});
        }
      } else if (action === "archiveItem" && body.itemKey) {
        const key = String(body.itemKey).trim();
        if (!prefs.archivedItems.includes(key)) prefs.archivedItems.push(key);
        prefs.pinnedItems = prefs.pinnedItems.filter((k) => k !== key);
        if (key.startsWith("peer:codex:")) {
          const tid = key.slice("peer:codex:".length);
          const r = await archiveCodexThread(tid);
          if (r.ok) {
            nativeNote = "已同步归档到 Codex 原厂";
            peersCache = { at: 0, value: [] };
          }
        } else if (key.startsWith("peer:antigravity:")) {
          const cid = key.slice("peer:antigravity:".length);
          const r = await updateAntigravityConversation(cid, { archived: true });
          if (r.syncedNative) nativeNote = "已同步归档到 Antigravity 原厂";
        }
      } else if (action === "unarchiveItem" && body.itemKey) {
        const key = String(body.itemKey).trim();
        prefs.archivedItems = prefs.archivedItems.filter((k) => k !== key);
        if (key.startsWith("peer:codex:")) {
          const tid = key.slice("peer:codex:".length);
          const r = await unarchiveCodexThread(tid);
          if (r.ok) {
            nativeNote = "已同步恢复到 Codex 原厂";
            peersCache = { at: 0, value: [] };
          }
        } else if (key.startsWith("peer:antigravity:")) {
          const cid = key.slice("peer:antigravity:".length);
          const r = await updateAntigravityConversation(cid, { archived: false });
          if (r.syncedNative) nativeNote = "已同步恢复到 Antigravity 原厂";
        }
      } else if (action === "renameItem" && body.itemKey) {
        const key = String(body.itemKey).trim();
        const title = String(body.title || "").trim().slice(0, 100);
        if (!title) {
          sendJson(res, 400, { error: "标题不能为空" });
          return;
        }
        if (key.startsWith("room:")) {
          const rid = key.slice("room:".length);
          const room = roomManager.renameRoom(rid, title);
          if (!room) {
            sendJson(res, 404, { error: "Room not found" });
            return;
          }
        } else {
          prefs.customTitles[key] = title;
          peersCache = { at: 0, value: [] };
          if (key.startsWith("peer:antigravity:")) {
            const cid = key.slice("peer:antigravity:".length);
            const r = await updateAntigravityConversation(cid, { title });
            if (r.syncedNative) nativeNote = "已同步重命名到 Antigravity 原厂";
          }
        }
      } else {
        sendJson(res, 400, { error: `Unsupported workspace action: ${action}` });
        return;
      }

      configState.workspacePrefs = prefs;
      persistConfig();
      emitUpdate("workspace_prefs_updated");
      sendJson(res, 200, { ok: true, workspacePrefs: prefs, nativeNote });
      return;
    }

    // Native session actions: open in desktop app, delete Codex thread, export transcript MD
    const sessionOpenMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/open-app$/);
    if (req.method === "POST" && sessionOpenMatch) {
      const peerId = decodeURIComponent(sessionOpenMatch[1]);
      if (peerId.startsWith("codex:")) {
        wakeCodexDesktopThread(peerId.slice("codex:".length));
        sendJson(res, 200, { ok: true, opened: "codex-app" });
        return;
      }
      sendJson(res, 400, { error: "仅 Codex 原厂会话支持协议唤起桌面端" });
      return;
    }

    const sessionDeleteMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/delete$/);
    if (req.method === "POST" && sessionDeleteMatch) {
      const peerId = decodeURIComponent(sessionDeleteMatch[1]);
      if (!peerId.startsWith("codex:")) {
        sendJson(res, 400, { error: "仅支持通过官方 CLI 删除 Codex 原厂会话，Antigravity 会话请使用归档隐藏" });
        return;
      }
      const tid = peerId.slice("codex:".length);
      const r = await deleteCodexThread(tid);
      if (!r.ok) {
        sendJson(res, 500, { error: r.error || "codex delete 失败" });
        return;
      }
      const key = `peer:${peerId}`;
      configState.workspacePrefs.archivedItems = (configState.workspacePrefs.archivedItems || []).filter((k) => k !== key);
      configState.workspacePrefs.pinnedItems = (configState.workspacePrefs.pinnedItems || []).filter((k) => k !== key);
      delete configState.workspacePrefs.customTitles[key];
      persistConfig();
      peersCache = { at: 0, value: [] };
      emitUpdate("session_deleted");
      sendJson(res, 200, { ok: true, deleted: peerId });
      return;
    }

    const sessionExportMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/export\.md$/);
    if (req.method === "GET" && sessionExportMatch) {
      const peerId = decodeURIComponent(sessionExportMatch[1]);
      const { peer, turns } = readPeerTranscript(peerId, 200);
      if (!peer) {
        sendJson(res, 404, { error: "Session not found" });
        return;
      }
      const lines = [
        `# ${peer.title}`,
        ``,
        `- **客户端**: ${peer.client === "codex" ? "Codex" : "Antigravity"}`,
        `- **Session ID**: \`${peer.sessionId}\``,
        peer.cwd ? `- **项目目录**: \`${peer.cwd}\`` : "",
        peer.client === "codex" ? `- **原厂续聊**: \`codex resume ${peer.sessionId}\`` : "",
        ``,
        `---`,
        ``,
      ].filter((x) => x !== "");
      for (const t of turns) {
        const who = t.role === "user" ? "用户" : peer.client === "codex" ? "Codex" : "Antigravity";
        const quoteBlock =
          Array.isArray(t.quotes) && t.quotes.length > 0
            ? t.quotes
                .map((q) =>
                  String(q.text || "")
                    .split(/\r?\n/)
                    .map((l) => `> ${l}`)
                    .join("\n"),
                )
                .join("\n\n") + "\n\n"
            : "";
        lines.push(`## ${who}`, ``, quoteBlock + String(t.text || ""), ``, `---`, ``);
      }
      res.writeHead(200, {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="${peer.sessionId.slice(0, 12)}.md"`,
        "Cache-Control": "no-store",
      });
      res.end(lines.join("\n"));
      return;
    }

    // Read latest turns of any Codex or Antigravity session (default 40, up to 500 or all=1)
    const transcriptMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/transcript$/);
    if (req.method === "GET" && transcriptMatch) {
      const peerQuery = decodeURIComponent(transcriptMatch[1]);
      const loadAll = url.searchParams.get("all") === "1";
      const turns = loadAll
        ? 0
        : Math.min(500, Math.max(1, Number(url.searchParams.get("turns") || 40)));
      const result = readPeerTranscript(peerQuery, turns, { withMeta: true });
      if (!result.peer) {
        sendJson(res, 404, { error: `Session not found: ${peerQuery}` });
        return;
      }
      sendJson(res, 200, result);
      return;
    }

    // Dispatch a multi-@mention broadcast from the Workbench:
    // Every @mentioned session receives the prompt + the latest context of the OTHER @mentioned sessions.
    if (req.method === "POST" && url.pathname === "/api/messages/mention-dispatch") {
      const body = await readJsonBody(req);
      const text = String(body.text || "").trim();
      const mentions = Array.isArray(body.mentions) ? body.mentions.filter(Boolean) : [];
      if (!text) {
        sendJson(res, 400, { error: "text is required" });
        return;
      }
      if (mentions.length === 0) {
        sendJson(res, 400, { error: "At least one @mentioned session is required" });
        return;
      }

      const mode = getMode(body.modeId || configState.activeModeId);
      const dispatched = [];

      const images = Array.isArray(body.images) ? body.images.filter(Boolean) : [];
      const textWithImages =
        images.length > 0
          ? `${text}\n\n${images.map((p) => `![attached](${p})`).join("\n")}`
          : text;

      for (const rawTarget of mentions) {
        const target = resolveTargetPeer(rawTarget);
        if (!target) continue;
        const contextBlock = buildMentionContextBlock(mentions, target.id);
        const fullText = textWithImages + contextBlock;
        const id = makeId("msg");
        const artifactsDir = path.join(ARTIFACTS_ROOT, id);
        fs.mkdirSync(artifactsDir, { recursive: true });

        const msg = {
          id,
          fromPeerId: String(body.from || "user:workbench"),
          toPeerId: target.id,
          text: fullText,
          images,
          replyTo: null,
          modeId: mode.id,
          modeName: mode.name,
          mentions,
          requireReply: true,
          turn: 1,
          artifactsDir,
          createdAtMs: nowMs(),
          status: "accepted",
          approvalReason: null,
          delivery: null,
        };
        messages.push(msg);
        await deliverMessage(msg);
        dispatched.push({
          id: msg.id,
          to: msg.toPeerId,
          title: target.title,
          status: msg.status,
          delivery: msg.delivery,
        });
      }
      rewriteMessagesJournal();
      sendJson(res, 200, { ok: true, count: dispatched.length, dispatched });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/peers/register") {
      const body = await readJsonBody(req);
      const client = String(body.client || "unknown");
      const sessionId = String(body.sessionId || makeId("sess"));
      const id = body.id || `${client}:${sessionId}`;
      const existing = registeredPeers.get(id) || {};
      const peer = {
        ...existing,
        id,
        client,
        sessionId,
        title: body.title || existing.title || `${client} (${sessionId.slice(0, 8)})`,
        cwd: body.cwd || existing.cwd || "",
        capabilities: Array.isArray(body.capabilities)
          ? body.capabilities
          : existing.capabilities ||
            (client === "codex" ? ["codex", "computer-use"] : [client]),
        state: body.state || "idle",
        lastSeenMs: nowMs(),
      };
      registeredPeers.set(id, peer);
      emitUpdate("peer_registered");
      sendJson(res, 200, { ok: true, peer });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/messages/send") {
      const body = await readJsonBody(req);
      const text = String(body.text || "").trim();
      if (!text) {
        sendJson(res, 400, { error: "text is required" });
        return;
      }

      const fromPeerId = String(body.from || "user:hud");
      let toPeerId = body.to ? String(body.to) : "";
      const replyTo = body.replyTo ? String(body.replyTo) : null;

      // If replying without explicit `to`, route back to original sender
      if (!toPeerId && replyTo) {
        const orig = messages.find((m) => m.id === replyTo);
        if (orig) toPeerId = orig.fromPeerId;
      }
      if (!toPeerId) {
        sendJson(res, 400, { error: "to (or valid replyTo) is required" });
        return;
      }

      // Auto-register sender presence
      if (fromPeerId.includes(":")) {
        const [fromClient, fromSession] = fromPeerId.split(":");
        const existing = registeredPeers.get(fromPeerId) || {};
        registeredPeers.set(fromPeerId, {
          ...existing,
          id: fromPeerId,
          client: fromClient,
          sessionId: fromSession,
          title: existing.title || `${fromClient} (${fromSession.slice(0, 8)})`,
          capabilities:
            existing.capabilities ||
            (fromClient === "codex" ? ["codex", "computer-use"] : [fromClient]),
          state: "active",
          lastSeenMs: nowMs(),
        });
      }

      // Resolve friendly `to` (e.g. "codex" or "agy") to concrete peer id if possible
      const resolvedTarget = resolveTargetPeer(toPeerId);
      if (resolvedTarget) {
        toPeerId = resolvedTarget.id;
      }

      // Intercept native /compact slash command uniformly via DriverRegistry
      if (toPeerId.includes(":") && /^\/compact(?:\s+.*)?$/i.test(text)) {
        const [clientId, sessionId] = [
          toPeerId.slice(0, toPeerId.indexOf(":")),
          toPeerId.slice(toPeerId.indexOf(":") + 1),
        ];
        const driver = getDriver(clientId);
        if (driver?.compact) {
          const note = text.replace(/^\/compact\s*/i, "").trim();
          const result = await driver.compact(sessionId, {
            cwd: resolvedTarget?.cwd || process.cwd(),
            appDataDir: resolvedTarget?.appDataDir || "",
            note,
            onStream: () => {
              peersCache = { at: 0, value: [] };
              emitUpdate("room_stream");
            },
            onDone: () => {
              peersCache = { at: 0, value: [] };
              emitUpdate("session_compacted");
            },
          });
          if (!result?.ok) {
            sendJson(res, result?.conflict ? 409 : 400, {
              error: result?.error || `${driver.label} 上下文压缩失败`,
            });
            return;
          }
          peersCache = { at: 0, value: [] };
          broadcast("state", buildStateSnapshot());
          sendJson(res, 200, {
            ok: true,
            compacted: true,
            message: `${driver.label} 上下文已压缩`,
            usage: result.usage || null,
          });
          return;
        }
      }

      const mode = getMode(body.modeId || configState.activeModeId);
      const id = makeId("msg");
      const artifactsDir = path.join(ARTIFACTS_ROOT, id);
      fs.mkdirSync(artifactsDir, { recursive: true });

      const turn = countChainTurns(replyTo);
      const needsApproval =
        body.bypassApproval === true
          ? false
          : configState.globalRequireApproval ||
            mode.requireApproval ||
            turn > mode.maxAutoTurns;

      const images = Array.isArray(body.images) ? body.images.filter(Boolean) : [];
      const mentions = Array.isArray(body.mentions) ? body.mentions.filter(Boolean) : [];
      const quotes = normalizeQuotes(body.quotes);
      const quotePrefix = formatQuotesForPrompt(quotes);
      const mentionContext =
        mentions.length > 0 ? buildMentionContextBlock(mentions, toPeerId) : "";
      const textWithAttachments =
        quotePrefix +
        (images.length > 0
          ? `${text}\n\n${images.map((p) => `![attached](${p})`).join("\n")}`
          : text) +
        mentionContext;

      const msg = {
        id,
        fromPeerId,
        toPeerId,
        text: textWithAttachments,
        images,
        mentions,
        quotes,
        model: typeof body.model === "string" ? body.model.trim() : "",
        effort: typeof body.effort === "string" ? body.effort.trim() : "",
        mode: typeof body.mode === "string" ? body.mode.trim() : "",
        steer: Boolean(body.steer),
        replyTo,
        modeId: mode.id,
        modeName: mode.name,
        requireReply: body.requireReply !== false && !replyTo,
        turn,
        artifactsDir,
        createdAtMs: nowMs(),
        status: needsApproval ? "pending_approval" : "accepted",
        approvalReason: needsApproval
          ? turn > mode.maxAutoTurns
            ? `已达到当前模式自动轮数上限 (${mode.maxAutoTurns})`
            : configState.globalRequireApproval
              ? "全局审批开关已开启"
              : `当前模式「${mode.name}」需要人工放行`
          : null,
        delivery: null,
      };

      messages.push(msg);
      rewriteMessagesJournal();

      if (needsApproval) {
        emitUpdate("approval_requested");
        sendJson(res, 200, {
          ok: true,
          id: msg.id,
          to: msg.toPeerId,
          status: msg.status,
          waitsForUser: true,
          approvalReason: msg.approvalReason,
          artifactsDir: msg.artifactsDir,
          replies: "pickUp",
          note: "等待用户在悬浮条审批弹窗中点放行，请勿重复发送。稍后可调用 get_replies 读取回复。",
        });
        return;
      }

      await deliverMessage(msg);
      if (msg.status === "delivery_conflict") {
        sendJson(res, 409, {
          ok: false,
          error: msg.delivery?.reason || "该原生对话正在运行中，请稍后再试",
          id: msg.id,
          to: msg.toPeerId,
          status: msg.status,
          delivery: msg.delivery,
        });
        return;
      }
      let watchInfo = null;
      if (body.watch === true && fromPeerId && fromPeerId !== msg.toPeerId) {
        try {
          watchInfo = await watchMailboxManager.registerWatch({
            targetPeerId: msg.toPeerId,
            notifyPeerId: fromPeerId,
            timeoutMs: body.watchTimeoutMs,
            allowIdleRegister: true,
          });
        } catch (err) {
          watchInfo = { ok: false, state: "notRegistered", error: err?.message || String(err) };
        }
      }
      sendJson(res, 200, {
        ...(watchInfo ? { watch: watchInfo } : {}),
        ok: true,
        id: msg.id,
        to: msg.toPeerId,
        status: msg.status,
        waitsForUser: false,
        delivery: msg.delivery,
        artifactsDir: msg.artifactsDir,
        replies: "pickUp",
      });
      return;
    }

    // Approval decision from HUD
    const approveMatch = url.pathname.match(/^\/api\/approvals\/([^/]+)\/decide$/);
    if (req.method === "POST" && approveMatch) {
      const msgId = decodeURIComponent(approveMatch[1]);
      const body = await readJsonBody(req);
      const msg = messages.find((m) => m.id === msgId);
      if (!msg) {
        sendJson(res, 404, { error: "Message not found" });
        return;
      }
      if (msg.status !== "pending_approval") {
        sendJson(res, 409, { error: `Message is already ${msg.status}` });
        return;
      }

      if (body.decision === "approve") {
        if (msg.kind === "acp_permission") {
          msg.status = "approved";
          msg.approvedAtMs = nowMs();
          pendingPermissionResolvers.get(msgId)?.(true);
          pendingPermissionResolvers.delete(msgId);
          emitUpdate("approval_approved");
          sendJson(res, 200, { ok: true, message: msg });
          return;
        }
        if (typeof body.editedText === "string" && body.editedText.trim()) {
          msg.text = body.editedText.trim();
        }
        msg.approvedAtMs = nowMs();
        await deliverMessage(msg);
        sendJson(res, 200, { ok: true, message: msg });
        return;
      }

      msg.status = "rejected";
      msg.rejectedAtMs = nowMs();
      msg.rejectReason = String(body.reason || "用户拒绝了本次操作");
      if (msg.kind === "acp_permission") {
        pendingPermissionResolvers.get(msgId)?.(false);
        pendingPermissionResolvers.delete(msgId);
        emitUpdate("approval_rejected");
        sendJson(res, 200, { ok: true, message: msg });
        return;
      }
      rewriteMessagesJournal();
      emitUpdate("approval_rejected");
      bus.emit("message", msg);
      sendJson(res, 200, { ok: true, message: msg });
      return;
    }

    // Long-polling replies / inbox pickup
    if (req.method === "GET" && url.pathname === "/api/messages/replies") {
      const forPeer = url.searchParams.get("forPeer") || "";
      const replyTo = url.searchParams.get("replyTo") || "";
      const again = url.searchParams.get("again") === "true";
      const waitSec = Math.min(
        30,
        Math.max(0, Number(url.searchParams.get("wait") || 0)),
      );

      const collect = () => {
        // 1. Direct replies to a specific message id
        if (replyTo) {
          const orig = messages.find((m) => m.id === replyTo);
          if (orig && orig.status === "rejected") {
            return {
              state: "rejected",
              reason: orig.rejectReason,
              replies: [],
            };
          }
          const matching = messages.filter(
            (m) =>
              m.replyTo === replyTo &&
              m.status !== "pending_approval" &&
              m.status !== "rejected",
          );
          const unseen = again
            ? matching
            : matching.filter(
                (m) => !(readByPeer.get(m.id)?.has(forPeer || "default")),
              );
          if (unseen.length > 0) {
            for (const m of unseen) {
              if (!readByPeer.has(m.id)) readByPeer.set(m.id, new Set());
              readByPeer.get(m.id).add(forPeer || "default");
              if (m.status === "waiting_pickup") m.status = "picked_up";
            }
            rewriteMessagesJournal();
            emitUpdate("picked_up");
            return {
              state: "replied",
              replies: unseen.map((m) => ({
                id: m.id,
                from: m.fromPeerId,
                to: m.toPeerId,
                text: m.text,
                artifactsDir: m.artifactsDir,
                createdAtMs: m.createdAtMs,
              })),
            };
          }
          if (orig && orig.status === "pending_approval") {
            return {
              state: "waiting_approval",
              waitsForUser: true,
              replies: [],
            };
          }
          return { state: "waiting", replies: [] };
        }

        // 2. General inbox for `forPeer`
        const inbox = messages.filter(
          (m) =>
            (m.toPeerId === forPeer ||
              (forPeer && m.toPeerId === forPeer.split(":")[0])) &&
            m.status !== "pending_approval" &&
            m.status !== "rejected",
        );
        const unseen = again
          ? inbox
          : inbox.filter((m) => !(readByPeer.get(m.id)?.has(forPeer || "default")));

        if (unseen.length > 0) {
          for (const m of unseen) {
            if (!readByPeer.has(m.id)) readByPeer.set(m.id, new Set());
            readByPeer.get(m.id).add(forPeer || "default");
            if (m.status === "waiting_pickup") m.status = "picked_up";
          }
          rewriteMessagesJournal();
          emitUpdate("picked_up");
          return {
            state: "replied",
            replies: unseen.map((m) => ({
              id: m.id,
              from: m.fromPeerId,
              to: m.toPeerId,
              replyTo: m.replyTo,
              text: m.text,
              artifactsDir: m.artifactsDir,
              createdAtMs: m.createdAtMs,
            })),
          };
        }
        return { state: "waiting", replies: [] };
      };

      const first = collect();
      if (first.state === "replied" || first.state === "rejected" || waitSec === 0) {
        sendJson(res, 200, first);
        return;
      }

      // Wait up to waitSec for a matching reply or rejection
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        bus.off("message", onEvent);
        sendJson(res, 200, result);
      };
      const onEvent = () => {
        const next = collect();
        if (next.state === "replied" || next.state === "rejected") {
          finish(next);
        }
      };
      const timer = setTimeout(() => finish(collect()), waitSec * 1000);
      bus.on("message", onEvent);
      req.on("close", () => {
        done = true;
        clearTimeout(timer);
        bus.off("message", onEvent);
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/messages") {
      const limit = Math.min(100, Number(url.searchParams.get("limit") || 30));
      sendJson(res, 200, { messages: messages.slice(-limit).reverse() });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    sendJson(res, 500, { error: err.message || String(err) });
  }
});

// Periodic refresh & SSE heartbeat every 4s so desktop changes sync almost immediately
setInterval(() => {
  if (sseClients.size > 0) {
    emitUpdate("poll");
  }
}, 4000);

// A background service must survive a stray bug: log it, keep serving.
process.on("uncaughtException", (err) => {
  console.error("[agent-bridge] uncaughtException:", err?.stack || err);
});
process.on("unhandledRejection", (err) => {
  console.error("[agent-bridge] unhandledRejection:", err?.stack || err);
});

// Never leave orphan `agy acp` / `codex exec` children behind.
function gracefulExit() {
  try {
    setKeepAwake(false);
  } catch {}
  try {
    tunnelManager.stop();
  } catch {}
  try {
    watchMailboxManager.shutdown();
  } catch {}
  try {
    roomManager.shutdown();
  } catch {}
  try {
    sideThreadManager.shutdown();
  } catch {}
  for (const driver of listDrivers()) {
    try { driver.shutdown?.(); } catch {}
  }
  process.exit(0);
}
process.on("SIGTERM", gracefulExit);
process.on("SIGINT", gracefulExit);

server.on("error", (err) => {
  if (err?.code === "EADDRINUSE") {
    console.error(`[agent-bridge] 端口 ${PORT} 已被占用，请先停掉旧服务。`);
    process.exit(1);
  }
  console.error("[agent-bridge] server error:", err);
});

server.listen(PORT, HOST, () => {
  console.log(`[agent-bridge] server listening at http://${HOST}:${PORT}`);
  console.log(`[agent-bridge] data dir: ${DATA_DIR}`);
  const agyBin = findAgyBinary();
  if (agyBin) {
    const refreshAgyRuntime = () => {
      probeAgyRuntime({ agyBin, env: buildAgyProxyEnv(), includeAcp: true })
        .then(() => emitUpdate("agy_runtime_probed"))
        .catch(() => {});
    };
    setTimeout(refreshAgyRuntime, 2000).unref?.();
    setInterval(refreshAgyRuntime, 6 * 60 * 60 * 1000).unref?.();
  }
});
