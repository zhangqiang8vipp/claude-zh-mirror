import type {
  ClaudeSessionInfo,
  ClaudeSessionMessage,
  ClaudeUsageStats,
  FilePreview,
  FileTree,
  FolderEntry,
  FolderListing,
  GitDiffResult,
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

async function request<T>(url: string, init?: RequestInit): Promise<T> {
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
  claudeModels: () => request<ModelCatalogResponse>('/api/claude/models'),
  claudeCommands: (cwd: string, refresh = false) =>
    request<SlashCommandsResponse>(`/api/claude/commands?cwd=${encodeURIComponent(cwd)}${refresh ? '&refresh=1' : ''}`),
  claudeSessions: (params: { dir?: string; limit?: number; offset?: number } = {}) => {
    const search = new URLSearchParams()
    if (params.dir) search.set('dir', params.dir)
    if (params.limit != null) search.set('limit', String(params.limit))
    if (params.offset != null) search.set('offset', String(params.offset))
    const qs = search.toString()
    return request<{ ok: boolean; sessions: ClaudeSessionInfo[] }>(`/api/claude/sessions${qs ? `?${qs}` : ''}`)
  },
  claudeUsageStats: (recent = false) =>
    request<{ ok: boolean; usage: ClaudeUsageStats }>(`/api/claude/sessions/usage${recent ? '?recent=1' : ''}`),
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
  deleteSession: (id: string) =>
    request<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  sendMessage: (id: string, text: string) =>
    request<{ ok: boolean; userMessage: unknown; assistantMessageId: string }>(
      `/api/sessions/${encodeURIComponent(id)}/messages`,
      { method: 'POST', body: JSON.stringify({ text }) },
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
  sdkCapabilities: (cwd?: string) =>
    request<{ ok: boolean } & SdkCapabilities>(`/api/sdk/capabilities${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`),
  sdkControl: (input: { sessionId?: string; action: string; args?: unknown[]; cwd?: string }) =>
    request<{ ok: boolean; deferred?: boolean; action?: string; result?: unknown; session?: Session }>('/api/sdk/control', {
      method: 'POST',
      body: JSON.stringify(input),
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
  gitDiff: (params: { path?: string; sessionId?: string; scope?: string } = {}) => {
    const search = new URLSearchParams()
    if (params.path) search.set('path', params.path)
    if (params.sessionId) search.set('sessionId', params.sessionId)
    if (params.scope) search.set('scope', params.scope)
    const qs = search.toString()
    return request<GitDiffResult>(`/api/files/git-diff${qs ? `?${qs}` : ''}`)
  },
  openExternalTerminal: (input: { sessionId?: string; cwd?: string }) =>
    request<{ ok: boolean; cwd: string; distro: string }>('/api/terminal/open', {
      method: 'POST',
      body: JSON.stringify(input),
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