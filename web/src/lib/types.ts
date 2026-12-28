export interface BridgeMode {
  id: string;
  name: string;
  shortDesc?: string;
  instructions?: string;
  maxTurns?: number;
  requireApproval?: boolean;
}

export interface PeerUsage {
  inputTokens?: number;
  contextTokens?: number;
  contextWindow?: number;
  cacheReadTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface BridgePeer {
  id: string;
  client: "antigravity" | "codex" | string;
  sessionId: string;
  title: string;
  project?: string;
  projectId?: string;
  brainDir?: string;
  appDataDir?: string;
  source?: "desktop" | "cli" | string;
  nativeInjectable?: boolean;
  cwd?: string;
  archived?: boolean;
  state?: string;
  model?: string;
  reasoningEffort?: string;
  capabilities?: string[];
  usage?: PeerUsage | null;
  lastSeenMs?: number;
}

export interface QuoteItem {
  id?: string;
  text: string;
  source?: string;
  sender?: string;
  turnStep?: number | null;
}

export interface ActivityItem {
  id: string;
  title: string;
  status: string;
  kind?: string;
}

export interface AgentUsage {
  used?: number;
  size?: number;
  inputTokens?: number;
  cachedReadTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
  updatedAtMs?: number;
}

export interface ModelOption {
  value: string;
  name: string;
  contextWindow?: number;
  efforts?: string[];
  description?: string;
}

export interface SlashCommandOption {
  name: string;
  description: string;
}

export interface ModelCatalog {
  antigravity: {
    defaultModel: string;
    defaultEffort: string;
    defaultMode: string;
    models: ModelOption[];
    efforts: { value: string; name: string }[];
    modes: { value: string; name: string; description?: string }[];
    slashCommands?: SlashCommandOption[];
  };
  codex: {
    defaultModel: string;
    defaultEffort: string;
    defaultMode: string;
    models: ModelOption[];
    efforts: { value: string; name: string }[];
    modes: { value: string; name: string; description?: string }[];
    slashCommands?: SlashCommandOption[];
  };
}

export interface RoomMessage {
  id: string;
  sender: "user" | "antigravity" | "codex" | "system";
  target?: string;
  text: string;
  thought?: string;
  statusText?: string;
  activities?: ActivityItem[];
  quotes?: QuoteItem[];
  queued?: boolean;
  streaming?: boolean;
  failed?: boolean;
  interrupted?: boolean;
  recovered?: boolean;
  createdAtMs?: number;
}

export interface BridgeRoom {
  id: string;
  title: string;
  cwd: string;
  project?: string;
  status: "idle" | "running" | "paused" | "completed" | "error";
  error?: string | null;
  turnCount: number;
  maxTurns?: number;
  firstSpeaker?: "antigravity" | "codex";
  modeName?: string;
  modeInstructions?: string;
  agyModel?: string;
  agyEffort?: string;
  agyMode?: string;
  codexModel?: string;
  codexEffort?: string;
  codexMode?: string;
  usage?: {
    antigravity?: AgentUsage;
    codex?: AgentUsage;
  };
  codexThreadId?: string | null;
  agySessionId?: string | null;
  archivePath?: string;
  needsContinue?: boolean;
  truncated?: number;
  messages: RoomMessage[];
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface BridgeMessage {
  id: string;
  kind?: string;
  fromPeerId: string;
  toPeerId: string;
  text: string;
  status: string;
  approvalReason?: string;
  modeId?: string;
  modeName?: string;
  mentions?: string[];
  createdAtMs?: number;
}

export interface SideThreadMessage {
  id: string;
  role: "user" | "assistant" | "system";
  agent?: "antigravity" | "codex";
  text: string;
  thought?: string;
  statusText?: string;
  activities?: ActivityItem[];
  quotes?: QuoteItem[];
  queued?: boolean;
  streaming?: boolean;
  failed?: boolean;
  createdAtMs?: number;
}

export interface SideThread {
  id: string;
  parentKey: string;
  parentTitle?: string;
  cwd: string;
  agent: "antigravity" | "codex";
  agyModel?: string;
  agyEffort?: string;
  agyMode?: string;
  codexModel?: string;
  codexEffort?: string;
  codexMode?: string;
  usage?: {
    antigravity?: AgentUsage;
    codex?: AgentUsage;
  };
  title: string;
  anchorQuote?: QuoteItem | null;
  status: "idle" | "running" | "error";
  error?: string | null;
  agySessionId?: string | null;
  codexThreadId?: string | null;
  messages: SideThreadMessage[];
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface WorkspacePrefs {
  hiddenProjects: string[];
  pinnedProjects: string[];
  pinnedItems: string[];
  archivedItems: string[];
  customTitles: Record<string, string>;
}

export interface AgyRuntimeInfo {
  version: string | null;
  previousVersion?: string | null;
  versionChangedAtMs?: number | null;
  agyBin?: string | null;
  protocolVersion?: number;
  agentName?: string;
  capabilities?: {
    protocolVersion: number;
    agentName: string;
    agentVersion: string;
    loadSession: boolean;
    sessionCapabilities: string[];
    promptCapabilities: string[];
    mcpCapabilities: string[];
    antigravityMeta: string[];
  } | null;
  addedCapabilities?: string[];
  changelogHead?: string;
  updaterStatus?: {
    success: boolean;
    message: string;
    updatedAtMs: number;
  } | null;
  updating?: boolean;
  checkedAtMs?: number | null;
}

export interface QuotaWindow {
  id: string;
  label: string;
  group?: string;
  window?: string;
  fraction: number | null;
  percent: number | null;
  resetAtMs: number | null;
  expired?: boolean;
}

export interface AgentQuota {
  available: boolean;
  fraction: number | null;
  percent: number | null;
  resetAtMs: number | null;
  headlineWindow?: string;
  expired?: boolean;
  windows?: QuotaWindow[];
  summary?: string;
  checkedAtMs?: number | null;
}

export interface QuotaSnapshot {
  codex?: AgentQuota;
  antigravity?: AgentQuota;
  updatedAtMs?: number;
}

export interface BridgeState {
  nowMs?: number;
  activeModeId: string;
  activeMode: BridgeMode;
  globalRequireApproval: boolean;
  hudDisplayMode?: "notch" | "floating" | "menubar";
  defaultWorkspaceDir?: string;
  workspacePrefs?: WorkspacePrefs;
  modes: BridgeMode[];
  peers: BridgePeer[];
  rooms: BridgeRoom[];
  sideThreads?: SideThread[];
  modelCatalog?: ModelCatalog;
  quota?: QuotaSnapshot;
  pendingApprovals: BridgeMessage[];
  recentMessages: BridgeMessage[];
  acpCapabilities?: {
    agyAvailable: boolean;
    agyBin?: string | null;
    agyRuntime?: AgyRuntimeInfo | null;
    codexAvailable: boolean;
    installAgyCommand?: string;
  };
}

export interface TranscriptTurn {
  role: "user" | "assistant";
  text: string;
  thought?: string;
  activities?: ActivityItem[];
  streaming?: boolean;
  statusText?: string;
  quotes?: QuoteItem[];
  timestampMs?: number;
}

export interface RemoteUrlItem {
  iface: string;
  ip: string;
  label?: string;
  recommended?: boolean;
  url: string;
  qrDataUrl?: string;
}

export interface TunnelStatus {
  installed: boolean;
  bin?: string | null;
  status: "stopped" | "starting" | "running" | "error";
  publicUrl?: string | null;
  tunnelToken?: string | null;
  fullUrl?: string | null;
  qrDataUrl?: string;
  keepAwake?: boolean;
  startedAtMs?: number | null;
  error?: string | null;
}

export interface KeepAwakeStatus {
  supported: boolean;
  enabled: boolean;
}

export interface RemoteInfo {
  port: number;
  token: string;
  urls: RemoteUrlItem[];
  keepAwake?: KeepAwakeStatus;
  tunnel?: TunnelStatus;
}

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
  durationSec?: number;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

export interface AttachedImage {
  path: string;
  previewUrl: string;
}

export type RoomTarget = "both" | "antigravity" | "codex";
export type CenterView = "chat" | "overview" | "bridge";
export type SidebarFilter = "all" | "rooms" | "antigravity" | "codex";
