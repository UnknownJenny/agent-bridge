import type {
  AgentPersona,
  AgyRuntimeInfo,
  BridgePeer,
  BridgeRoom,
  BridgeState,
  DoctorReport,
  GitFileDiffResponse,
  GitStatusResponse,
  HandoffRecord,
  KeepAwakeStatus,
  QuotaSnapshot,
  RemoteInfo,
  RoomAgentIdentity,
  RoomMessage,
  TeamPreset,
  TranscriptTurn,
  TunnelStatus,
  WorkspaceFileResponse,
  WorkspaceTreeResponse,
} from "./types";

export async function postJson<T = Record<string, unknown>>(
  url: string,
  body: Record<string, unknown> = {},
): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  return data as T;
}

export async function deleteJson<T = Record<string, unknown>>(url: string): Promise<T> {
  const res = await fetch(url, { method: "DELETE" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  return data as T;
}

export async function fetchState(): Promise<BridgeState> {
  const res = await fetch("/api/state", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchTranscript(
  peerId: string,
  turns = 40,
  loadAll = false,
): Promise<{ turns: TranscriptTurn[]; total: number; hasMore: boolean }> {
  const qs = loadAll ? "all=1" : `turns=${turns}`;
  const res = await fetch(`/api/sessions/${encodeURIComponent(peerId)}/transcript?${qs}`, {
    cache: "no-store",
  });
  if (!res.ok) return { turns: [], total: 0, hasMore: false };
  const data = await res.json();
  const list = Array.isArray(data.turns) ? data.turns : [];
  return {
    turns: list,
    total: Number(data.total ?? list.length),
    hasMore: Boolean(data.hasMore),
  };
}

export async function fetchRoomMessages(
  roomId: string,
  loadAll = true,
): Promise<{ messages: RoomMessage[]; total: number; hasMore: boolean }> {
  const qs = loadAll ? "all=1" : "limit=300";
  const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/messages?${qs}`, {
    cache: "no-store",
  });
  if (!res.ok) return { messages: [], total: 0, hasMore: false };
  const data = await res.json();
  const list = Array.isArray(data.messages) ? data.messages : [];
  return {
    messages: list,
    total: Number(data.total ?? list.length),
    hasMore: Boolean(data.hasMore),
  };
}

export async function searchHistoryPeers(query: string): Promise<BridgePeer[]> {
  const q = query.trim();
  if (!q) return [];
  const res = await fetch(`/api/peers/search?q=${encodeURIComponent(q)}&limit=40`, {
    cache: "no-store",
  });
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data.peers) ? data.peers : [];
}

export async function fetchRemoteInfo(): Promise<RemoteInfo> {
  const res = await fetch("/api/remote-info", { cache: "no-store" });
  if (!res.ok) throw new Error("仅本机可查看扫码配置");
  return res.json();
}

export async function setKeepAwake(enabled: boolean): Promise<KeepAwakeStatus> {
  const res = await postJson<{ keepAwake: KeepAwakeStatus }>("/api/keep-awake", { enabled });
  return res.keepAwake;
}

export async function startPublicTunnel(): Promise<TunnelStatus> {
  const res = await postJson<{ tunnel: TunnelStatus }>("/api/tunnel/start", {});
  return res.tunnel;
}

export async function stopPublicTunnel(): Promise<TunnelStatus> {
  const res = await postJson<{ tunnel: TunnelStatus }>("/api/tunnel/stop", {});
  return res.tunnel;
}

export async function rotateTunnelToken(): Promise<TunnelStatus> {
  const res = await postJson<{ tunnel: TunnelStatus }>("/api/tunnel/rotate-token", {});
  return res.tunnel;
}

export async function fetchDoctor(): Promise<DoctorReport> {
  const res = await fetch("/api/doctor", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function refreshAgyRuntime(): Promise<{ ok: boolean; runtime: AgyRuntimeInfo }> {
  const res = await fetch("/api/agy/runtime?refresh=1", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function updateAgyCli(): Promise<{
  ok: boolean;
  beforeVersion?: string | null;
  afterVersion?: string | null;
  upgraded?: boolean;
  output?: string;
  error?: string;
  runtime?: AgyRuntimeInfo;
}> {
  return postJson("/api/agy/update", {});
}

export async function stopNativeSession(peerId: string): Promise<{ ok: boolean; stopped?: boolean }> {
  return postJson(`/api/sessions/${encodeURIComponent(peerId)}/stop`, {});
}

export async function refreshQuota(): Promise<{ ok: boolean; quota: QuotaSnapshot }> {
  return postJson("/api/quota/refresh", {});
}

export async function respondElicitation(
  id: string,
  action: "accept" | "cancel" | "decline",
  content?: Record<string, unknown>,
): Promise<{ ok: boolean }> {
  return postJson(`/api/elicitations/${encodeURIComponent(id)}/respond`, {
    action,
    ...(content ? { content } : {}),
  });
}

export async function updateRoomMemory(
  roomId: string,
  content: string,
  expectedVersion?: number,
  memoryMode?: "on_change" | "every_turn",
): Promise<{ ok: boolean }> {
  return postJson(`/api/rooms/${encodeURIComponent(roomId)}/memory`, {
    content,
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    ...(memoryMode ? { memoryMode } : {}),
  });
}

export async function handoffSession(
  sourcePeerId: string,
  payload: {
    targetClient: "codex" | "antigravity";
    note?: string;
    model?: string;
    effort?: string;
    mode?: string;
    boundaryTurn?: number | null;
  },
): Promise<{
  ok: boolean;
  sessionKey: string;
  sessionId: string;
  targetClient: "codex" | "antigravity";
  handoff: HandoffRecord;
}> {
  return postJson(`/api/sessions/${encodeURIComponent(sourcePeerId)}/handoff`, payload);
}

export async function fetchHandoffPreview(targetSessionKey: string): Promise<string> {
  const res = await fetch(
    `/api/handoffs/${encodeURIComponent(targetSessionKey)}/preview`,
    { cache: "no-store" },
  );
  if (!res.ok) return "";
  const data = await res.json().catch(() => ({}));
  return typeof data?.preview === "string" ? data.preview : "";
}

export async function fetchGitStatus(cwd: string): Promise<GitStatusResponse> {
  const res = await fetch(`/api/git/status?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchGitDiff(
  cwd: string,
  relPath: string,
  staged = false,
): Promise<GitFileDiffResponse> {
  const qs = `cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(relPath)}&staged=${staged ? "1" : "0"}`;
  const res = await fetch(`/api/git/diff?${qs}`, { cache: "no-store" });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export async function stageGitFileApi(cwd: string, relPath: string): Promise<GitStatusResponse> {
  return postJson("/api/git/stage", { cwd, path: relPath });
}

export async function unstageGitFileApi(cwd: string, relPath: string): Promise<GitStatusResponse> {
  return postJson("/api/git/unstage", { cwd, path: relPath });
}

export async function discardGitFileApi(cwd: string, relPath: string): Promise<GitStatusResponse> {
  return postJson("/api/git/discard", { cwd, path: relPath });
}

export async function fetchWorkspaceTree(
  cwd: string,
  dir = "",
  showHidden = false,
): Promise<WorkspaceTreeResponse> {
  const qs = `cwd=${encodeURIComponent(cwd)}&dir=${encodeURIComponent(dir)}&hidden=${showHidden ? "1" : "0"}`;
  const res = await fetch(`/api/workspace/tree?${qs}`, { cache: "no-store" });
  const data = await res.json().catch(() => ({ ok: false, entries: [], error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export async function fetchWorkspaceFile(
  cwd: string,
  relPath: string,
): Promise<WorkspaceFileResponse> {
  const qs = `cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(relPath)}`;
  const res = await fetch(`/api/workspace/file?${qs}`, { cache: "no-store" });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export async function runRoomWatchdogAudit(
  roomId: string,
  payload: { auditor?: "antigravity" | "codex"; focus?: string; model?: string } = {},
): Promise<{
  ok: boolean;
  audit?: BridgeRoom["lastAudit"];
  room?: BridgeRoom;
  error?: string;
}> {
  return postJson(`/api/rooms/${encodeURIComponent(roomId)}/audit`, payload);
}

export async function createFreshHandoffRoom(
  roomId: string,
  payload: {
    title?: string;
    firstSpeaker?: "antigravity" | "codex";
    allowAgentMentions?: boolean;
    includeMemory?: boolean;
    includePlan?: boolean;
    note?: string;
  } = {},
): Promise<{
  ok: boolean;
  room?: BridgeRoom;
  byteLength?: number;
  totalTurns?: number;
  error?: string;
}> {
  return postJson(`/api/rooms/${encodeURIComponent(roomId)}/fresh-handoff`, payload);
}

export async function savePersonaApi(
  persona: Partial<AgentPersona>,
): Promise<{ ok: boolean; persona?: AgentPersona; personas?: AgentPersona[]; teams?: TeamPreset[] }> {
  return postJson("/api/personas", persona as Record<string, unknown>);
}

export async function deletePersonaApi(
  id: string,
): Promise<{ ok: boolean; personas?: AgentPersona[]; teams?: TeamPreset[] }> {
  return deleteJson(`/api/personas/${encodeURIComponent(id)}`);
}

export async function saveTeamApi(
  team: Partial<TeamPreset>,
): Promise<{ ok: boolean; team?: TeamPreset; personas?: AgentPersona[]; teams?: TeamPreset[] }> {
  return postJson("/api/teams", team as Record<string, unknown>);
}

export async function deleteTeamApi(
  id: string,
): Promise<{ ok: boolean; personas?: AgentPersona[]; teams?: TeamPreset[] }> {
  return deleteJson(`/api/teams/${encodeURIComponent(id)}`);
}

export async function updateRoomIdentitiesApi(
  roomId: string,
  payload: {
    agentIdentities?: Record<string, RoomAgentIdentity>;
    personaAssignments?: Record<string, string | null>;
  },
): Promise<{ ok: boolean; room?: BridgeRoom }> {
  return postJson(`/api/rooms/${encodeURIComponent(roomId)}/identities`, payload);
}

export async function uploadImageFile(file: File): Promise<{ path: string; previewUrl: string }> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
  const res = await postJson<{ path: string; url?: string }>("/api/uploads", {
    filename: file.name || "paste.png",
    dataUrl,
  });
  return {
    path: res.path,
    previewUrl: res.url || `/api/local-image?path=${encodeURIComponent(res.path)}`,
  };
}

export function relTime(ms?: number): string {
  if (!ms) return "";
  const diff = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (diff < 45) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)}m 前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h 前`;
  return `${Math.floor(diff / 86400)}d 前`;
}

export function clockTime(ms?: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function fmtTokens(n?: number): string {
  if (!n) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function resolveImgSrc(src?: string): string {
  if (!src) return "";
  if (/^(https?:|data:|\/api\/)/i.test(src)) return src;
  const clean = src.replace(/^file:\/\//, "");
  return `/api/local-image?path=${encodeURIComponent(clean)}`;
}

export function firstSummaryLine(text: string, maxLen = 110): string {
  const line =
    String(text || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#>*`[\]]+/g, "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean) || "";
  return line.length > maxLen ? `${line.slice(0, maxLen)}…` : line;
}

export function formatModelLabel(m?: string): string {
  if (!m) return "默认模型";
  return m.replace(/^models\//, "");
}
