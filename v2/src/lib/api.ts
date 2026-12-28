import type {
  ClaudeSessionInfo,
  ClaudeSessionMessage,
  ClaudeUsageStats,
  FilePreview,
  FileStatItem,
  FileTree,
  FolderEntry,
  FolderListing,
  GitBranchesResult,
  GitCommitDiffResult,
  GitDiffResult,
  GitLogResult,
  GitStatusResult,
  Health,
  ModelCatalogResponse,
  PermissionDecision,
  SdkCapabilities,
  Session,
  SessionEvent,
  SessionSummary,
  Settings,
  SlashCommandsResponse,
  WorkspaceProject,
} from '../types'

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

const gitReadInflight = new Map<string, Promise<unknown>>()
const gitReadRecent = new Map<string, { at: number; value: unknown }>()
const GIT_READ_DEDUP_MS = 800

function dedupedGitGet<T>(url: string): Promise<T> {
  const inflight = gitReadInflight.get(url)
  if (inflight) return inflight as Promise<T>
  const cached = gitReadRecent.get(url)
  if (cached && Date.now() - cached.at < GIT_READ_DEDUP_MS) {
    return Promise.resolve(cached.value as T)
  }
  const promise = request<T>(url)
    .then((value) => {
      gitReadRecent.set(url, { at: Date.now(), value })
      return value
    })
    .finally(() => {
      gitReadInflight.delete(url)
    })
  gitReadInflight.set(url, promise)
  return promise
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  if (init?.method === 'POST' && url.startsWith('/api/git/')) {
    gitReadRecent.clear()
  }
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body ? { 'content-type': 'application/json' } : {}),
        ...(init?.headers || {}),
      },
    })
  } catch (error) {
    throw new ApiError(error instanceof Error ? error.message : '无法连接本地服务', 0)
  }
  let data: unknown = null
  const text = await response.text()
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { error: text.slice(0, 200) }
    }
  }
  if (!response.ok) {
    const message = (data as { error?: string } | null)?.error || `请求失败 (${response.status})`
    throw new ApiError(message, response.status)
  }
  return data as T
}

export const api = {
  health: (force = false) => request<Health>(`/api/health${force ? '?force=1' : ''}`),
  claudeModels: (cachedOnly = false) => request<ModelCatalogResponse>(`/api/claude/models${cachedOnly ? '?cachedOnly=1' : ''}`),
  claudeCommands: (cwd: string, refresh = false) =>
    request<SlashCommandsResponse>(`/api/claude/commands?cwd=${encodeURIComponent(cwd)}${refresh ? '&refresh=1' : ''}`),
  claudeAuthStatus: () =>
    request<{
      ok: boolean
      loggedIn: boolean
      authMethod?: string | null
      apiProvider?: string | null
      subscriptionType?: string | null
      email?: string | null
      error?: string
    }>('/api/claude/auth-status'),
  claudeSessions: (params: { dir?: string; limit?: number; offset?: number } = {}) => {
    const search = new URLSearchParams()
    if (params.dir) search.set('dir', params.dir)
    if (params.limit != null) search.set('limit', String(params.limit))
    if (params.offset != null) search.set('offset', String(params.offset))
    const qs = search.toString()
    return request<{ ok: boolean; sessions: ClaudeSessionInfo[] }>(`/api/claude/sessions${qs ? `?${qs}` : ''}`)
  },
  claudeUsageStats: (recent = false, refresh = false) => {
    const q = new URLSearchParams()
    if (recent) q.set('recent', '1')
    if (refresh) q.set('refresh', '1')
    const qs = q.toString()
    return request<{ ok: boolean; usage: ClaudeUsageStats }>(`/api/claude/sessions/usage${qs ? `?${qs}` : ''}`)
  },
  claudeSessionInfo: (sessionId: string, dir?: string) =>
    request<{ ok: boolean; session: ClaudeSessionInfo | null }>(
      `/api/claude/sessions/${encodeURIComponent(sessionId)}/info${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`,
    ),
  claudeSessionMessages: (sessionId: string, params: { dir?: string; limit?: number; offset?: number; includeSystemMessages?: boolean } = {}) => {
    const search = new URLSearchParams()
    if (params.dir) search.set('dir', params.dir)
    if (params.limit != null) search.set('limit', String(params.limit))
    if (params.offset != null) search.set('offset', String(params.offset))
    if (params.includeSystemMessages) search.set('includeSystemMessages', '1')
    const qs = search.toString()
    return request<{ ok: boolean; messages: ClaudeSessionMessage[] }>(
      `/api/claude/sessions/${encodeURIComponent(sessionId)}/messages${qs ? `?${qs}` : ''}`,
    )
  },
  claudeSessionAction: (
    sessionId: string,
    action: 'fork' | 'rename' | 'tag' | 'archive' | 'unarchive',
    body: Record<string, unknown> = {},
  ) =>
    request<{ ok: boolean; sessionId?: string | null }>(
      `/api/claude/sessions/${encodeURIComponent(sessionId)}/${action}`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  deleteClaudeSession: (sessionId: string, dir?: string) =>
    request<{ ok: boolean; deleted: boolean }>(
      `/api/claude/sessions/${encodeURIComponent(sessionId)}${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`,
      { method: 'DELETE' },
    ),
  settings: () => request<{ ok: boolean; settings: Settings; translation: Health['translation'] }>('/api/settings'),
  updateSettings: (patch: Partial<Settings>) =>
    request<{ ok: boolean; settings: Settings }>('/api/settings', { method: 'PATCH', body: JSON.stringify(patch) }),
  sessions: () => request<{ ok: boolean; sessions: SessionSummary[] }>('/api/sessions'),
  createSession: (input: { title?: string; cwd?: string; model?: string; effort?: string; fastMode?: boolean; ultracode?: boolean; permissionMode?: string } = {}) =>
    request<{ ok: boolean; session: Session }>('/api/sessions', { method: 'POST', body: JSON.stringify(input) }),
  session: (id: string) => request<{ ok: boolean; session: Session }>(`/api/sessions/${encodeURIComponent(id)}`),
  updateSession: (id: string, patch: Record<string, unknown>) =>
    request<{ ok: boolean; session: Session }>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteSession: (id: string, options?: { deleteClaudeFile?: boolean }) => {
    const qs = options?.deleteClaudeFile ? '?deleteClaudeFile=1' : ''
    return request<{ ok: boolean; deletedClaudeFile?: boolean; wslDeleteError?: string | null }>(
      `/api/sessions/${encodeURIComponent(id)}${qs}`,
      { method: 'DELETE' },
    )
  },
  sendMessage: (
    id: string,
    text: string,
    options?: {
      mode?: 'queue' | 'interrupt'
      priority?: 'now' | 'next' | 'later'
      attachments?: import('../types').AttachmentPayload[]
    },
  ) =>
    request<{
      ok: boolean
      queued?: boolean
      interrupted?: boolean
      nativeStreamInput?: boolean
      nativeInterrupt?: boolean
      priority?: 'now' | 'next' | 'later'
      userMessage: unknown
      assistantMessageId: string
      queue?: import('../types').QueuedTurnItem[]
    }>(
      `/api/sessions/${encodeURIComponent(id)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({
          text,
          ...(options?.mode ? { mode: options.mode } : {}),
          ...(options?.priority ? { priority: options.priority } : {}),
          ...(options?.attachments?.length ? { attachments: options.attachments } : {}),
        }),
      },
    ),
  cancel: (id: string) =>
    request<{ ok: boolean; cancelled: boolean }>(`/api/sessions/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  rewindSession: (sessionId: string, input: { userMessageId?: string; userMessageUuid?: string; dryRun?: boolean }) =>
    request<{ ok: boolean; dryRun: boolean; result: import('../types').RewindFilesResult; message?: import('../types').AssistantMessage }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/rewind`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  forkSession: (sessionId: string, input: { messageId?: string; upToMessageId?: string; title?: string } = {}) =>
    request<{ ok: boolean; session: Session; sdkForked?: boolean; warning?: string }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/fork`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  resolvePermission: (sessionId: string, requestId: string, decision: PermissionDecision) =>
    request<{ ok: boolean; result: unknown }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(requestId)}`,
      { method: 'POST', body: JSON.stringify(decision) },
    ),
  resolveElicitation: (sessionId: string, requestId: string, decision: { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> }) =>
    request<{ ok: boolean; result: unknown }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/elicitations/${encodeURIComponent(requestId)}`,
      { method: 'POST', body: JSON.stringify(decision) },
    ),
  resolveUserDialog: (sessionId: string, requestId: string, decision: { behavior: 'completed' | 'cancelled'; result?: unknown }) =>
    request<{ ok: boolean; result: unknown }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/dialogs/${encodeURIComponent(requestId)}`,
      { method: 'POST', body: JSON.stringify(decision) },
    ),
  contextUsage: (sessionId: string, detail: 'summary' | 'full' = 'summary', live = false) =>
    request<{ ok: boolean; usage: import('../types').ContextUsageSummary | null; cached?: boolean; error?: string }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/context-usage?detail=${detail}${live ? '&live=1' : ''}`,
    ),
  quota: (opts: { refresh?: boolean; reason?: 'passive' | 'popover'; sessionId?: string } = {}) => {
    const q = new URLSearchParams()
    if (opts.refresh) q.set('refresh', '1')
    else if (opts.reason) q.set('reason', opts.reason)
    if (opts.sessionId) q.set('sessionId', opts.sessionId)
    const qs = q.toString()
    return request<{
      ok: boolean
      quota: import('../types').PlanQuotaSnapshot | null
      cached?: boolean
      stale?: boolean
      expired?: boolean
      backoffUntil?: number | null
      error?: string
    }>(`/api/quota${qs ? `?${qs}` : ''}`)
  },
  stopTask: (sessionId: string, taskId: string) =>
    request<{ ok: boolean }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/tasks/${encodeURIComponent(taskId)}/stop`,
      { method: 'POST', body: '{}' },
    ),
  backgroundTasks: (sessionId: string, toolUseId?: string) =>
    request<{ ok: boolean; backgrounded: boolean }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/tasks/background`,
      { method: 'POST', body: JSON.stringify(toolUseId ? { toolUseId } : {}) },
    ),
  translateOutgoing: (text: string) =>
    request<{ ok: boolean; text: string; textEn: string; translationStatus: string }>(
      '/api/translate/outgoing',
      { method: 'POST', body: JSON.stringify({ text }) },
    ),
  testTranslation: () =>
    request<{
      ok: boolean
      sample: string
      output?: string
      provider?: string
      model?: string
      error?: string
      details?: string[]
      latencyMs: number
    }>('/api/translate/test', { method: 'POST', body: '{}' }),
  wslDistros: () =>
    request<{
      ok: boolean
      distros: Array<{ distro: string; isDefault: boolean; running: boolean; state: string; version: number | null }>
    }>('/api/wsl/distros'),
  searchFiles: (query: string, root: string, limit = 30) =>
    request<{ ok: boolean; root: string; results: import('../types').FileSearchEntry[]; truncated: boolean }>(
      `/api/files/search?q=${encodeURIComponent(query)}&root=${encodeURIComponent(root)}&limit=${limit}`,
    ),
  sdkCapabilities: (cwd?: string) =>
    request<{ ok: boolean } & SdkCapabilities>(`/api/sdk/capabilities${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`),
  sdkControl: (input: { sessionId?: string; action: string; args?: unknown[]; cwd?: string }) =>
    request<{ ok: boolean; deferred?: boolean; action?: string; result?: unknown; session?: Session }>('/api/sdk/control', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  sdkResolveSettings: (cwd?: string, settingSources?: string[]) =>
    request<{ ok: boolean; resolved: Record<string, unknown>; filtered: Record<string, unknown> | null }>(
      '/api/sdk/resolve-settings',
      { method: 'POST', body: JSON.stringify({ ...(cwd ? { cwd } : {}), ...(settingSources ? { settingSources } : {}) }) },
    ),
  sdkMatchDeniedModels: (models: string[], deniedModels?: string[]) =>
    request<{ ok: boolean; result: Record<string, unknown> }>(
      '/api/sdk/match-denied-models',
      { method: 'POST', body: JSON.stringify({ models, ...(deniedModels ? { deniedModels } : {}) }) },
    ),
  sdkPrewarm: (cwd?: string) =>
    request<{ ok: boolean; supported?: boolean; warmedAt?: number; cwd?: string; reason?: string }>(
      '/api/sdk/prewarm',
      { method: 'POST', body: JSON.stringify(cwd ? { cwd } : {}) },
    ),
  listSubagents: (sessionId: string, dir?: string) =>
    request<{ ok: boolean; agents: string[] }>(
      `/api/claude/sessions/${encodeURIComponent(sessionId)}/subagents${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`,
    ),
  getSubagentMessages: (sessionId: string, agentId: string, dir?: string) =>
    request<{ ok: boolean; agentId: string; messages: unknown[] }>(
      `/api/claude/sessions/${encodeURIComponent(sessionId)}/subagents/${encodeURIComponent(agentId)}/messages${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`,
    ),
  mcpStatus: (sessionId?: string, cwd?: string) => {
    const q = new URLSearchParams()
    if (sessionId) q.set('sessionId', sessionId)
    if (cwd) q.set('cwd', cwd)
    const suffix = q.toString() ? `?${q}` : ''
    return request<{ ok: boolean; servers: unknown }>(`/api/sdk/mcp/status${suffix}`)
  },
  mcpToggle: (serverName: string, enabled: boolean, sessionId?: string, cwd?: string) =>
    request<{ ok: boolean; result: unknown }>('/api/sdk/mcp/toggle', {
      method: 'POST',
      body: JSON.stringify({ serverName, enabled, ...(sessionId ? { sessionId } : {}), ...(cwd ? { cwd } : {}) }),
    }),
  mcpReconnect: (serverName: string, sessionId?: string, cwd?: string) =>
    request<{ ok: boolean; result: unknown }>('/api/sdk/mcp/reconnect', {
      method: 'POST',
      body: JSON.stringify({ serverName, ...(sessionId ? { sessionId } : {}), ...(cwd ? { cwd } : {}) }),
    }),
  mcpReadResource: (serverName: string, uri: string, sessionId?: string, cwd?: string) =>
    request<{ ok: boolean; result: unknown }>('/api/sdk/mcp/read-resource', {
      method: 'POST',
      body: JSON.stringify({ serverName, uri, ...(sessionId ? { sessionId } : {}), ...(cwd ? { cwd } : {}) }),
    }),
  mcpSetServers: (servers: Record<string, unknown>, sessionId?: string, cwd?: string) =>
    request<{ ok: boolean; result: unknown }>('/api/sdk/mcp/set-servers', {
      method: 'POST',
      body: JSON.stringify({ servers, ...(sessionId ? { sessionId } : {}), ...(cwd ? { cwd } : {}) }),
    }),
  mcpPermissionOverride: (serverName: string, mode: 'default' | 'auto' | null, sessionId?: string, cwd?: string) =>
    request<{ ok: boolean; result: unknown }>('/api/sdk/mcp/permission-override', {
      method: 'POST',
      body: JSON.stringify({ serverName, mode, ...(sessionId ? { sessionId } : {}), ...(cwd ? { cwd } : {}) }),
    }),
  workspaces: () => request<{ ok: boolean; projects: WorkspaceProject[]; root: string; defaultCwd: string }>('/api/files/workspaces'),
  folders: (path: string) => request<{ ok: boolean } & FolderListing>(`/api/files/folders?path=${encodeURIComponent(path)}`),
  searchFolders: (query: string, root: string, limit = 30) =>
    request<{
      ok: boolean
      root: string
      results: Array<FolderEntry & { depth?: number }>
      truncated: boolean
    }>(
      `/api/files/folders/search?q=${encodeURIComponent(query)}&root=${encodeURIComponent(root)}&limit=${limit}`,
    ),
  createFolder: (parent: string, name: string) =>
    request<{ ok: boolean } & FolderEntry & { parent: string }>('/api/files/mkdir', {
      method: 'POST',
      body: JSON.stringify({ parent, name }),
    }),
  fileTree: (path: string) => request<{ ok: boolean } & FileTree>(`/api/files/tree?path=${encodeURIComponent(path)}`),
  readFile: (path: string) => request<{ ok: boolean } & FilePreview>(`/api/files/read?path=${encodeURIComponent(path)}`),
  statFiles: (paths: string[]) =>
    request<{ ok: boolean; items: FileStatItem[] }>('/api/files/stat', {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),
  revealFile: (path: string, action: 'reveal' | 'open' = 'reveal') =>
    request<{ ok: boolean; action: 'reveal' | 'open'; path: string; uncPath: string }>('/api/files/reveal', {
      method: 'POST',
      body: JSON.stringify({ path, action }),
    }),
  gitDiff: (params: { path?: string; sessionId?: string; scope?: string; skipStatus?: boolean } = {}) => {
    const search = new URLSearchParams()
    if (params.path) search.set('path', params.path)
    if (params.sessionId) search.set('sessionId', params.sessionId)
    if (params.scope) search.set('scope', params.scope)
    if (params.skipStatus) search.set('skipStatus', '1')
    const qs = search.toString()
    return dedupedGitGet<GitDiffResult>(`/api/files/git-diff${qs ? `?${qs}` : ''}`)
  },
  gitStatus: (params: { path?: string; sessionId?: string } = {}) => {
    const search = new URLSearchParams()
    if (params.path) search.set('path', params.path)
    if (params.sessionId) search.set('sessionId', params.sessionId)
    return dedupedGitGet<{ ok: boolean } & GitStatusResult>(`/api/git/status?${search.toString()}`)
  },
  gitInit: (path: string) =>
    request<{ ok: boolean } & GitStatusResult>('/api/git/init', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  gitStage: (path: string, opts: { files?: string[]; all?: boolean }) =>
    request<{ ok: boolean } & GitStatusResult>('/api/git/stage', {
      method: 'POST',
      body: JSON.stringify({ path, ...opts }),
    }),
  gitUnstage: (path: string, opts: { files?: string[]; all?: boolean }) =>
    request<{ ok: boolean } & GitStatusResult>('/api/git/unstage', {
      method: 'POST',
      body: JSON.stringify({ path, ...opts }),
    }),
  gitDiscard: (path: string, opts: { files?: string[]; untracked?: string[] }) =>
    request<{ ok: boolean } & GitStatusResult>('/api/git/discard', {
      method: 'POST',
      body: JSON.stringify({ path, ...opts }),
    }),
  gitCommit: (path: string, opts: { message: string; amend?: boolean }) =>
    request<{ ok: boolean; output: string; status: GitStatusResult }>('/api/git/commit', {
      method: 'POST',
      body: JSON.stringify({ path, ...opts }),
    }),
  gitBranches: (path: string) =>
    request<GitBranchesResult>(`/api/git/branches?path=${encodeURIComponent(path)}`),
  gitCheckout: (path: string, branch: string) =>
    request<{ ok: boolean } & GitStatusResult>('/api/git/checkout', {
      method: 'POST',
      body: JSON.stringify({ path, branch }),
    }),
  gitCreateBranch: (path: string, opts: { name: string; base?: string; checkout?: boolean }) =>
    request<{ ok: boolean } & GitStatusResult>('/api/git/branch-create', {
      method: 'POST',
      body: JSON.stringify({ path, ...opts }),
    }),
  gitLog: (params: { path: string; limit?: number; query?: string; branch?: string }) => {
    const search = new URLSearchParams({ path: params.path })
    if (params.limit) search.set('limit', String(params.limit))
    if (params.query) search.set('query', params.query)
    if (params.branch) search.set('branch', params.branch)
    return request<GitLogResult>(`/api/git/log?${search.toString()}`)
  },
  gitCommitDiff: (path: string, hash: string) =>
    request<GitCommitDiffResult>(`/api/git/commit-diff?path=${encodeURIComponent(path)}&hash=${encodeURIComponent(hash)}`),
  gitFetch: (path: string) =>
    request<{ ok: boolean; output: string; status: GitStatusResult }>('/api/git/fetch', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  gitPull: (path: string) =>
    request<{ ok: boolean; output: string; status: GitStatusResult }>('/api/git/pull', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  gitPush: (path: string, setUpstream = false) =>
    request<{ ok: boolean; output: string; status: GitStatusResult }>('/api/git/push', {
      method: 'POST',
      body: JSON.stringify({ path, setUpstream }),
    }),
  gitStash: (path: string, action: 'push' | 'pop' | 'list', message?: string) =>
    request<{ ok: boolean; output?: string; stashes?: GitStatusResult['stashes']; status: GitStatusResult }>('/api/git/stash', {
      method: 'POST',
      body: JSON.stringify({ path, action, message }),
    }),
  openExternalTerminal: (input: { sessionId?: string; cwd?: string }) =>
    request<{ ok: boolean; cwd: string; distro: string }>('/api/terminal/open', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  wslStatus: () =>
    request<{ ok: boolean; distro: string; exists: boolean; isDefault: boolean; running: boolean; state: string; version: number | null }>(
      '/api/wsl/status',
    ),
  wslControl: (action: 'start' | 'stop') =>
    request<{
      ok: boolean
      action: 'start' | 'stop'
      status: { distro: string; exists: boolean; isDefault: boolean; running: boolean; state: string; version: number | null }
      health: Health | null
    }>('/api/wsl/control', {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  shutdown: () => request<{ ok: boolean }>('/api/shutdown', { method: 'POST' }),
}

export function subscribeSessionEvents(sessionId: string, onEvent: (event: SessionEvent) => void, onState?: (state: 'open' | 'error') => void) {
  const source = new EventSource(`/api/sessions/${encodeURIComponent(sessionId)}/events`)
  source.onopen = () => onState?.('open')
  source.onerror = () => onState?.('error')
  source.onmessage = (message) => {
    try {
      const event = JSON.parse(message.data) as SessionEvent
      onEvent(event)
    } catch {
      // Ignore malformed heartbeats / partial frames.
    }
  }
  return () => source.close()
}