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
  steered?: boolean;
  streaming?: boolean;
  failed?: boolean;
  interrupted?: boolean;
  recovered?: boolean;
  stopReason?: "done" | "silent" | "paused" | "error";
  createdAtMs?: number;
}

export interface BridgeRoom {
  id: string;
  title: string;
  cwd: string;
  project?: string;
  status: "idle" | "running" | "paused" | "completed" | "error";
  waitingHuman?: boolean;
  error?: string | null;
  turnCount: number;
  maxTurns?: number;
  firstSpeaker?: "antigravity" | "codex";
  allowAgentMentions?: boolean;
  modeName?: string;
  modeInstructions?: string;
  memory?: string;
  memoryMode?: "on_change" | "every_turn";
  memoryVersion?: number;
  agentIdentities?: Record<string, RoomAgentIdentity>;
  identityVersion?: number;
  plan?: {
    items: Array<{
      content: string;
      status: "pending" | "in_progress" | "completed";
      priority?: string;
    }>;
    source?: "antigravity" | "codex";
    updatedAtMs?: number;
  } | null;
  lastAudit?: {
    verdict: "PASS" | "WARN" | "BLOCK";
    auditor: "antigravity" | "codex";
    summary: string;
    turnCount?: number;
    createdAtMs?: number;
  } | null;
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

export interface PendingElicitation {
  id: string;
  scope: "room" | "peer" | string;
  scopeId: string;
  title: string;
  message: string;
  mode?: string;
  requestedSchema?: {
    type?: string;
    properties?: Record<
      string,
      {
        type?: string;
        title?: string;
        description?: string;
        enum?: string[];
        enumNames?: string[];
        oneOf?: { const: string; title?: string }[];
        items?: { type?: string; enum?: string[]; oneOf?: { const: string; title?: string }[] };
        default?: unknown;
      }
    >;
    required?: string[];
  } | null;
  createdAtMs?: number;
}

export interface HandoffRecord {
  targetSessionKey: string;
  sourcePeerId: string;
  sourceClient: string;
  sourceTitle?: string;
  targetClient: string;
  targetModel?: string;
  totalTurns: number;
  boundaryTurn: number;
  includedTurns: number[];
  omittedTurns: number[];
  byteLength: number;
  preview?: string;
  createdAtMs?: number;
}

export interface GitFileEntry {
  path: string;
  oldPath?: string | null;
  indexStatus: string;
  worktreeStatus: string;
  status: "untracked" | "staged" | "modified" | "mixed" | string;
  staged: boolean;
  unstaged: boolean;
  added: number;
  deleted: number;
  binary?: boolean;
}

export interface GitStatusResponse {
  ok: boolean;
  isRepo: boolean;
  repoRoot?: string;
  branch?: string;
  files: GitFileEntry[];
  totals: { added: number; deleted: number; count: number };
}

export interface GitFileDiffResponse {
  ok: boolean;
  path?: string;
  diff?: string;
  staged?: boolean;
  untracked?: boolean;
  binary?: boolean;
  tooLarge?: boolean;
  reason?: string;
  error?: string;
}

export interface WorkspaceTreeEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

export interface WorkspaceTreeResponse {
  ok: boolean;
  root?: string;
  dir?: string;
  entries: WorkspaceTreeEntry[];
  truncated?: boolean;
  error?: string;
}

export interface WorkspaceFileResponse {
  ok: boolean;
  path?: string;
  absPath?: string;
  name?: string;
  ext?: string;
  isMarkdown?: boolean;
  isImage?: boolean;
  isBinary?: boolean;
  size?: number;
  truncated?: boolean;
  content?: string;
  error?: string;
}

export interface RoomAgentIdentity {
  id?: string;
  name: string;
  summary?: string;
  instructions: string;
}

export interface AgentPersona {
  id: string;
  name: string;
  agent: "antigravity" | "codex" | "any";
  summary?: string;
  instructions: string;
  model?: string;
  effort?: string;
  mode?: string;
  builtin?: boolean;
  updatedAtMs?: number;
}

export interface TeamPreset {
  id: string;
  name: string;
  summary?: string;
  assignments: Record<string, string>;
  allowAgentMentions?: boolean;
  builtin?: boolean;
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
  pendingElicitations?: PendingElicitation[];
  handoffs?: Record<string, HandoffRecord>;
  personas?: AgentPersona[];
  teams?: TeamPreset[];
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

export type RoomTarget = "both" | "mention" | "antigravity" | "codex";
export type CenterView = "chat" | "overview" | "bridge";
export type SidebarFilter = "all" | "rooms" | "antigravity" | "codex";
