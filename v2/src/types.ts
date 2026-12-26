export type DisplayMode = 'zh' | 'en' | 'bilingual'
export type PermissionMode = 'manual' | 'acceptEdits' | 'auto' | 'plan' | 'dontAsk' | 'bypassPermissions'
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type ThemeMode = 'system' | 'light' | 'dark'

export interface Settings {
  theme: ThemeMode
  displayMode: DisplayMode
  translateInput: boolean
  translateOutput: boolean
  model: string
  effort: EffortLevel
  fastMode: boolean
  ultracode: boolean
  permissionMode: PermissionMode
  distro: string
  claudeBin: string
  defaultCwd: string
  showThinking: boolean
  sdk: Record<string, unknown>
}

export interface ClaudeProbe {
  available: boolean
  version: string | null
  error: string | null
  distro: string
  claudeBin: string
  channel?: string
}

export interface TranslationSummary {
  available: boolean
  providers: Array<{ name: string; baseUrl: string; models: string[]; configured: boolean }>
  mt: { baidu: boolean; niutrans: boolean; microsoft: boolean }
}

export interface Health {
  ok: boolean
  version: string
  arch: string
  channel: string
  protocol?: string
  wslClean: boolean
  claude: ClaudeProbe
  translation: TranslationSummary
  settings: Settings
  activeTurns: number
}

export interface SessionSummary {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  cwd: string
  model: string
  effort: EffortLevel
  fastMode: boolean
  ultracode: boolean
  modelActual?: string | null
  permissionMode: PermissionMode
  status: string
  messageCount?: number
  preview?: string
}

export interface TextBlock {
  type: 'text'
  text: string
}

export interface ThinkingBlock {
  type: 'thinking'
  text: string
}

export interface ToolUseBlock {
  type: 'tool_use'
  toolId: string
}

export interface MessageBlock extends Record<string, unknown> {
  type: string
}

export interface ToolPatchHunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}

export interface ToolCall {
  id: string
  name: string
  input: Record<string, unknown>
  status: 'running' | 'done' | 'error'
  result: string | null
  isError: boolean
  filePath?: string | null
  structuredPatch?: ToolPatchHunk[] | null
  progress?: {
    elapsedSeconds?: number | null
    taskId?: string | null
    subagentType?: string | null
    description?: string | null
  } | null
}

export interface PermissionRequest {
  id: string
  requestId: string
  toolName: string
  input: Record<string, unknown>
  title?: string | null
  displayName?: string | null
  description?: string | null
  decisionReason?: string | null
  blockedPath?: string | null
  mcpServer?: { name: string; source: string } | null
  suggestions?: unknown[]
  defaultToNo?: boolean
  suppressAlwaysAllowRule?: boolean
  autoModeUnchecked?: boolean
  toolUseID?: string | null
  status: 'pending' | 'allowed' | 'denied'
  createdAt: number
  resolvedAt?: number
  message?: string | null
}

export interface PermissionDecision {
  behavior: 'allow' | 'deny'
  alwaysAllow?: boolean
  updatedInput?: Record<string, unknown>
  updatedPermissions?: unknown[]
  message?: string
  interrupt?: boolean
}

export interface SdkMethodResult {
  ok: boolean
  value?: unknown
  error?: string
}

export interface SdkCapabilities {
  at: number
  cwd: string
  methods: Record<string, SdkMethodResult>
}

export interface UserMessage {
  id: string
  role: 'user'
  createdAt: number
  textZh: string
  textEn: string
  translationStatus: 'original' | 'translated' | 'failed' | string
  uuid?: string
}

export interface MessageRewindState {
  status: 'rewound' | string
  at: number
  filesChanged: string[]
  insertions: number
  deletions: number
}

export interface RewindFilesResult {
  canRewind: boolean
  error?: string
  filesChanged?: string[]
  insertions?: number
  deletions?: number
  skippedLinks?: string[]
  skippedForFailedBackup?: string[]
}

export interface AssistantMessage {
  id: string
  role: 'assistant'
  createdAt: number
  updatedAt: number
  status: 'streaming' | 'completed' | 'error' | 'cancelled'
  textEn: string
  textZh: string | null
  translationStatus: 'pending' | 'translating' | 'translated' | 'failed' | 'skipped' | string
  translationError?: string
  blocks: MessageBlock[]
  tools: ToolCall[]
  permissions?: PermissionRequest[]
  telemetry?: SessionEvent[]
  usage: Record<string, unknown> | null
  modelUsage?: Record<string, Record<string, unknown>> | null
  costUsd: number | null
  durationMs: number | null
  error: string | null
  claudeSessionId?: string | null
  assistantUuid?: string | null
  userMessageUuid?: string | null
  rewind?: MessageRewindState | null
  thinkingText?: string
}

export interface Session {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  cwd: string
  model: string
  effort: EffortLevel
  fastMode: boolean
  ultracode: boolean
  modelActual?: string | null
  permissionMode: PermissionMode
  claudeSessionId: string | null
  sdk?: Record<string, unknown>
  status: string
  messages: Array<UserMessage | AssistantMessage>
}

export interface WorkspaceProject {
  name: string
  posixPath: string
  uncPath: string
}

export interface FileEntry {
  name: string
  type: 'directory' | 'file'
  posixPath: string
  uncPath: string
  size: number | null
  mtime: number | null
}

export interface FolderEntry {
  name: string
  posixPath: string
  uncPath: string
}

export interface FolderListing {
  path: string
  parent: string | null
  entries: FolderEntry[]
}

export interface FileTree {
  path: string
  entries: FileEntry[]
  truncated: boolean
}

export interface GitDiffResult {
  ok: boolean
  isRepo: boolean
  cwd: string
  toplevel: string | null
  scope: 'all' | 'staged' | 'unstaged' | string
  branch: string | null
  diff: string
  status: string[]
  untracked: string[]
  truncated: boolean
}

export interface FilePreview {
  path: string
  uncPath: string
  size: number
  binary: boolean
  truncated: boolean
  text: string
}

export interface ClaudeSessionInfo {
  sessionId: string
  summary: string
  lastModified: number
  fileSize?: number
  customTitle?: string
  firstPrompt?: string
  gitBranch?: string
  cwd?: string
  tag?: string
  createdAt?: number
  archived?: boolean
  [key: string]: unknown
}

export interface ClaudeSessionMessage {
  type?: string
  uuid?: string
  timestamp?: string | number
  role?: string
  content?: unknown
  message?: { role?: string; content?: unknown }
  [key: string]: unknown
}

export interface ClaudeUsageStats {
  totalSessions?: number
  totalMessages?: number
  totalDays?: number
  activeDays?: number
  streaks?: Record<string, number> | number
  longestSession?: unknown
  modelUsage?: Record<string, unknown>
  [key: string]: unknown
}

export interface ClaudeModelInfo {
  id: string
  name: string
  shortName: string
  description: string
  section: 'main' | 'overflow' | string
  efforts: EffortLevel[]
  defaultEffort: EffortLevel | ''
  family?: string
  supportsFastMode?: boolean
}

export interface ModelCatalogResponse {
  ok: boolean
  source: string
  models: ClaudeModelInfo[]
  fetchedAt?: number | null
  cacheFile?: string
  fastModeSource?: string | null
  warning?: string
}

export interface SlashCommandInfo {
  name: string
  description: string
  argumentHint: string
  aliases: string[]
  builtin: boolean
}

export interface SlashCommandsResponse {
  ok: boolean
  at?: number
  cwd?: string
  source?: string
  cached?: boolean
  commands: SlashCommandInfo[]
  error?: string
}

export interface SessionEvent {
  id: number
  type: string
  sessionId?: string
  ts: number
  [key: string]: unknown
}

export type ToastKind = 'info' | 'success' | 'error'
export interface ToastItem {
  id: number
  kind: ToastKind
  message: string
}