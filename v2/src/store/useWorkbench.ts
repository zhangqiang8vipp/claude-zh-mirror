import { create } from 'zustand'
import { toast as sonnerToast } from 'sonner'
import { api, ApiError, subscribeSessionEvents } from '../lib/api'
import { applyTheme } from '../lib/utils'
import type {
  AssistantMessage,
  ClaudeModelInfo,
  FilePreview,
  FileTree,
  Health,
  PermissionDecision,
  PermissionRequest,
  SdkCapabilities,
  Session,
  SessionEvent,
  SessionSummary,
  Settings,
  SlashCommandInfo,
  ToastKind,
  ToolCall,
  UserMessage,
  WorkspaceProject,
} from '../types'

let closeEvents: (() => void) | null = null
let subscribedSession: string | null = null

type PendingDelta = { sessionId: string; messageId: string; text: string }
let pendingDelta: PendingDelta | null = null
let pendingDeltaTimer: ReturnType<typeof setTimeout> | null = null

function cancelPendingDelta() {
  if (pendingDeltaTimer) {
    clearTimeout(pendingDeltaTimer)
    pendingDeltaTimer = null
  }
  pendingDelta = null
}

function flushPendingDeltas() {
  if (pendingDeltaTimer) {
    clearTimeout(pendingDeltaTimer)
    pendingDeltaTimer = null
  }
  const pending = pendingDelta
  pendingDelta = null
  if (!pending || !pending.text) return
  const state = useWorkbench.getState()
  if (state.activeId !== pending.sessionId) return
  const current = state.session
  if (!current || current.id !== pending.sessionId) return
  useWorkbench.setState({
    session: updateAssistant(current, pending.messageId, (message) => ({
      ...message,
      textEn: `${message.textEn || ''}${pending.text}`,
      status: 'streaming',
      updatedAt: Date.now(),
    })),
  })
}

function queuePendingDelta(sessionId: string, messageId: string, text: string) {
  if (!text) return
  if (pendingDelta && (pendingDelta.sessionId !== sessionId || pendingDelta.messageId !== messageId)) {
    flushPendingDeltas()
  }
  if (!pendingDelta) pendingDelta = { sessionId, messageId, text }
  else pendingDelta.text += text
  if (!pendingDeltaTimer) {
    // Batch token deltas before touching React state so long replies stay responsive.
    pendingDeltaTimer = setTimeout(flushPendingDeltas, 55)
  }
}

function detachSessionEvents() {
  cancelPendingDelta()
  closeEvents?.()
  closeEvents = null
}

interface WorkbenchState {
  booted: boolean
  loading: boolean
  bootError: string | null
  health: Health | null
  settings: Settings | null
  models: ClaudeModelInfo[]
  modelsSource: string
  slashCommands: SlashCommandInfo[]
  slashCommandsCwd: string
  slashCommandsLoading: boolean
  slashCommandsError: string | null
  sessions: SessionSummary[]
  activeId: string | null
  session: Session | null
  sseState: 'closed' | 'connecting' | 'open' | 'error'
  sending: boolean
  composerError: string | null
  composerDraft: string
  inspectorOpen: boolean
  settingsOpen: boolean
  sdkOpen: boolean
  terminalOpen: boolean
  commandOpen: boolean
  sdkCapabilities: SdkCapabilities | null
  sdkLoading: boolean
  sdkError: string | null
  sidebarOpen: boolean
  workspaces: WorkspaceProject[]
  files: FileTree | null
  filePreview: FilePreview | null
  fileLoading: boolean

  bootstrap: () => Promise<void>
  refreshHealth: (force?: boolean) => Promise<void>
  refreshModels: () => Promise<void>
  loadSlashCommands: (cwd?: string, refresh?: boolean) => Promise<void>
  refreshSessions: () => Promise<void>
  refreshWorkspaces: () => Promise<void>
  openSession: (id: string) => Promise<void>
  newSession: (cwd?: string) => Promise<void>
  deleteSession: (id: string) => Promise<void>
  sendMessage: (text: string) => Promise<void>
  cancelTurn: () => Promise<void>
  updateSettings: (patch: Partial<Settings>) => Promise<boolean>
  updateActiveSession: (patch: { cwd?: string; model?: string; effort?: string; fastMode?: boolean; ultracode?: boolean; permissionMode?: string; title?: string }) => Promise<void>
  setComposerDraft: (text: string) => void
  setComposerError: (error: string | null) => void
  setInspectorOpen: (open: boolean) => void
  setSettingsOpen: (open: boolean) => void
  setSdkOpen: (open: boolean) => void
  setTerminalOpen: (open: boolean) => void
  setCommandOpen: (open: boolean) => void
  loadSdkCapabilities: () => Promise<void>
  sdkControl: (action: string, args?: unknown[]) => Promise<{ ok: boolean; result?: unknown; deferred?: boolean; error?: string }>
  resolvePermission: (requestId: string, decision: PermissionDecision) => Promise<boolean>
  rewindTurn: (messageId: string, dryRun: boolean) => Promise<{ ok: boolean; result?: import('../types').RewindFilesResult; error?: string }>
  forkFromMessage: (messageId: string) => Promise<void>
  setSidebarOpen: (open: boolean) => void
  loadFileTree: (path: string) => Promise<void>
  openFile: (path: string) => Promise<void>
  closeFile: () => void
  toast: (message: string, kind?: ToastKind) => void
  applyEvent: (event: SessionEvent) => void
}

function replaceMessage(session: Session, messageId: string, replacement: AssistantMessage | UserMessage): Session {
  const index = session.messages.findIndex((item) => item.id === messageId)
  const messages = [...session.messages]
  if (index >= 0) messages[index] = replacement
  else messages.push(replacement)
  return { ...session, messages }
}

function appendTelemetry(message: AssistantMessage, event: SessionEvent): AssistantMessage {
  const telemetry = [...(message.telemetry || []), event]
  if (telemetry.length > 300) telemetry.splice(0, telemetry.length - 300)
  return { ...message, telemetry }
}

function updateAssistant(session: Session, messageId: string, updater: (message: AssistantMessage) => AssistantMessage): Session {
  const index = session.messages.findIndex((item) => item.id === messageId)
  if (index < 0) return session
  const current = session.messages[index]
  if (current.role !== 'assistant') return session
  const messages = [...session.messages]
  messages[index] = updater(current)
  return { ...session, messages }
}

export const useWorkbench = create<WorkbenchState>((set, get) => ({
  booted: false,
  loading: true,
  bootError: null,
  health: null,
  settings: null,
  models: [],
  modelsSource: '',
  slashCommands: [],
  slashCommandsCwd: '',
  slashCommandsLoading: false,
  slashCommandsError: null,
  sessions: [],
  activeId: null,
  session: null,
  sseState: 'closed',
  sending: false,
  composerError: null,
  composerDraft: '',
  inspectorOpen: false,
  settingsOpen: false,
  sdkOpen: false,
  terminalOpen: false,
  commandOpen: false,
  sdkCapabilities: null,
  sdkLoading: false,
  sdkError: null,
  sidebarOpen: true,
  workspaces: [],
  files: null,
  filePreview: null,
  fileLoading: false,

  toast(message, kind = 'info') {
    if (kind === 'error') sonnerToast.error(message)
    else if (kind === 'success') sonnerToast.success(message)
    else sonnerToast(message)
  },

  async bootstrap() {
    set({ loading: true, bootError: null })
    try {
      const [health, sessionsRes, workspacesRes, modelsRes] = await Promise.all([
        api.health(true).catch((error) => {
          throw error
        }),
        api.sessions(),
        api.workspaces().catch(() => ({ ok: true, projects: [], root: '/home/claude/projects', defaultCwd: '/home/claude' })),
        api.claudeModels().catch(() => ({ ok: false, source: 'fallback', models: [] as ClaudeModelInfo[] })),
      ])
      const settings = health.settings
      applyTheme(settings.theme)
      set({
        health,
        settings,
        models: modelsRes.models,
        modelsSource: modelsRes.source,
        sessions: sessionsRes.sessions,
        workspaces: workspacesRes.projects,
        booted: true,
        loading: false,
      })
      const target = sessionsRes.sessions[0]
      if (target) {
        await get().openSession(target.id)
      } else {
        const cwd = workspacesRes.projects[0]?.posixPath || settings.defaultCwd || '/home/claude'
        await get().newSession(cwd)
      }
    } catch (error) {
      set({ loading: false, bootError: error instanceof Error ? error.message : '启动失败' })
    }
  },

  async refreshHealth(force = false) {
    try {
      const health = await api.health(force)
      set({ health })
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '健康检查失败', 'error')
    }
  },

  async refreshModels() {
    try {
      const res = await api.claudeModels()
      set({ models: res.models, modelsSource: res.source })
    } catch {
      // Keep the current list; the compose picker falls back to built-in model IDs.
    }
  },

  async loadSlashCommands(cwd, refresh = false) {
    const targetCwd = cwd || get().session?.cwd || get().settings?.defaultCwd || '/home/claude'
    const state = get()
    if (!refresh && state.slashCommandsCwd === targetCwd && state.slashCommands.length > 0) return
    if (state.slashCommandsLoading && state.slashCommandsCwd === targetCwd) return
    set({ slashCommandsCwd: targetCwd, slashCommandsLoading: true, slashCommandsError: null })
    try {
      const res = await api.claudeCommands(targetCwd, refresh)
      if (get().slashCommandsCwd !== targetCwd) return
      set({ slashCommands: Array.isArray(res.commands) ? res.commands : [], slashCommandsLoading: false, slashCommandsError: null })
    } catch (error) {
      if (get().slashCommandsCwd !== targetCwd) return
      set({
        slashCommandsLoading: false,
        slashCommandsError: error instanceof Error ? error.message : '读取斜杠命令失败',
      })
    }
  },

  async refreshSessions() {
    try {
      const res = await api.sessions()
      set({ sessions: res.sessions })
    } catch {
      // Keep the previous list; transient SSE/IO races should not blank the sidebar.
    }
  },

  async refreshWorkspaces() {
    try {
      const res = await api.workspaces()
      set({ workspaces: res.projects })
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '读取工作区失败', 'error')
    }
  },

  async openSession(id) {
    if (subscribedSession === id && get().session?.id === id) return
    closeEvents?.()
    closeEvents = null
    subscribedSession = id
    set({ activeId: id, sseState: 'connecting', composerError: null, filePreview: null })
    try {
      const res = await api.session(id)
      if (get().activeId !== id) return
      set({ session: res.session })
    } catch (error) {
      const message = error instanceof Error ? error.message : '打开会话失败'
      if ((error instanceof ApiError && error.status === 404) || /session not found/i.test(message)) {
        detachSessionEvents()
        subscribedSession = null
        set({ session: null, activeId: null, filePreview: null, sseState: 'closed' })
        await get().refreshSessions()
        const next = get().sessions[0]
        if (next) await get().openSession(next.id)
        else await get().newSession()
        return
      }
      get().toast(message, 'error')
      return
    }
    closeEvents = subscribeSessionEvents(
      id,
      (event) => get().applyEvent(event),
      (state) => {
        if (get().activeId === id) set({ sseState: state === 'open' ? 'open' : 'error' })
      },
    )
  },

  async newSession(cwd) {
    try {
      const current = get().session
      // Reuse an unspoken draft instead of replacing its session id (which breaks other open views).
      if (current && !current.messages.some((message) => message.role === 'user')) {
        set({ composerDraft: '', composerError: null })
        return
      }
      const targetCwd = cwd || current?.cwd || get().workspaces[0]?.posixPath || get().settings?.defaultCwd || '/home/claude'
      const res = await api.createSession({
        cwd: targetCwd,
        model: current?.model ?? get().settings?.model ?? '',
        effort: current?.effort ?? get().settings?.effort ?? 'high',
        fastMode: current?.fastMode ?? get().settings?.fastMode ?? false,
        ultracode: current?.ultracode ?? get().settings?.ultracode ?? false,
        permissionMode: current?.permissionMode ?? get().settings?.permissionMode ?? 'manual',
      })
      detachSessionEvents()
      subscribedSession = null
      // A blank draft stays out of the sidebar until the first user message is sent.
      set({ sessions: get().sessions.filter((item) => item.id !== res.session.id) })
      await get().openSession(res.session.id)
      get().toast('已创建新会话', 'success')
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '创建会话失败', 'error')
    }
  },

  async deleteSession(id) {
    try {
      await api.deleteSession(id)
      const remaining = get().sessions.filter((item) => item.id !== id)
      set({ sessions: remaining })
      if (get().activeId === id) {
        detachSessionEvents()
        subscribedSession = null
        const next = remaining[0]
        if (next) await get().openSession(next.id)
        else await get().newSession()
      }
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '删除失败', 'error')
    }
  },

  async sendMessage(text) {
    const session = get().session
    if (!session || get().sending) return
    const trimmed = text.trim()
    if (!trimmed) return
    set({ sending: true, composerError: null })
    try {
      const res = await api.sendMessage(session.id, trimmed)
      // SSE normally delivers message.created before the HTTP response resolves. Reconcile if it was missed.
      const latest = get().session
      if (latest && latest.id === session.id) {
        const hasUser = latest.messages.some((message) => message.id === (res.userMessage as UserMessage).id)
        if (!hasUser) {
          const user = res.userMessage as UserMessage
          const assistant: AssistantMessage = {
            id: res.assistantMessageId,
            role: 'assistant',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            status: 'streaming',
            textEn: '',
            textZh: null,
            translationStatus: 'pending',
            blocks: [],
            tools: [],
            usage: null,
            costUsd: null,
            durationMs: null,
            error: null,
          }
          set({
            session: {
              ...latest,
              messages: [...latest.messages, user, assistant],
              status: 'running',
            },
          })
        }
      }
      set({ composerDraft: '' })
      void get().refreshSessions()
    } catch (error) {
      const message = error instanceof Error ? error.message : '发送失败'
      if ((error instanceof ApiError && error.status === 404) || /session not found/i.test(message)) {
        set({ composerError: null })
        await get().refreshSessions()
        const next = get().sessions[0]
        if (next) await get().openSession(next.id)
        else await get().newSession()
        return
      }
      set({ composerError: message })
      get().toast(message, 'error')
    } finally {
      set({ sending: false })
    }
  },

  async cancelTurn() {
    const id = get().activeId
    if (!id) return
    try {
      await api.cancel(id)
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '停止失败', 'error')
    }
  },

  async updateSettings(patch) {
    try {
      const res = await api.updateSettings(patch)
      const settings = res.settings
      applyTheme(settings.theme)
      set((state) => ({
        settings,
        health: state.health ? { ...state.health, settings } : state.health,
      }))
      await get().refreshHealth(false)
      return true
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '保存设置失败', 'error')
      return false
    }
  },

  async updateActiveSession(patch) {
    const session = get().session
    if (!session) return
    try {
      const res = await api.updateSession(session.id, patch)
      set({ session: { ...get().session!, ...res.session } })
      await get().refreshSessions()
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '更新会话失败', 'error')
    }
  },

  setComposerDraft(text) {
    set({ composerDraft: text })
  },

  setComposerError(error) {
    set({ composerError: error })
  },

  setInspectorOpen(open) {
    set({ inspectorOpen: open })
  },

  setSettingsOpen(open) {
    set({ settingsOpen: open })
  },

  setSdkOpen(open) {
    set({ sdkOpen: open })
    if (open) void get().loadSdkCapabilities()
  },

  setTerminalOpen(open) {
    set({ terminalOpen: open })
  },

  setCommandOpen(open) {
    set({ commandOpen: open })
  },

  async loadSdkCapabilities() {
    const cwd = get().session?.cwd || get().settings?.defaultCwd || '/home/claude'
    set({ sdkLoading: true, sdkError: null })
    try {
      const res = await api.sdkCapabilities(cwd)
      set({ sdkCapabilities: { at: res.at, cwd: res.cwd, methods: res.methods } })
    } catch (error) {
      const message = error instanceof Error ? error.message : '读取 SDK 能力失败'
      set({ sdkError: message })
      get().toast(message, 'error')
    } finally {
      set({ sdkLoading: false })
    }
  },

  async sdkControl(action, args = []) {
    const sessionId = get().activeId || undefined
    try {
      const res = await api.sdkControl({ sessionId, action, args })
      if (res.session && get().session) {
        set({ session: { ...get().session!, ...res.session } })
      }
      void get().refreshSessions()
      get().toast(res.deferred ? '已保存，下一轮生效' : `SDK ${action} 已执行`, 'success')
      return { ok: true, result: res.result, deferred: res.deferred }
    } catch (error) {
      const message = error instanceof Error ? error.message : `SDK ${action} 失败`
      set({ sdkError: message })
      get().toast(message, 'error')
      return { ok: false, error: message }
    }
  },

  async resolvePermission(requestId, decision) {
    const sessionId = get().activeId
    if (!sessionId) return false
    const current = get().session
    if (current) {
      set({
        session: {
          ...current,
          messages: current.messages.map((message) => {
            if (message.role !== 'assistant' || !message.permissions?.some((item) => item.requestId === requestId)) return message
            return {
              ...message,
              permissions: message.permissions.map((item) =>
                item.requestId === requestId
                  ? {
                      ...item,
                      status: decision.behavior === 'allow' ? 'allowed' : 'denied',
                      resolvedAt: Date.now(),
                      message: decision.message || null,
                    }
                  : item,
              ),
            }
          }),
        },
      })
    }
    try {
      await api.resolvePermission(sessionId, requestId, decision)
      return true
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '权限审批提交失败', 'error')
      return false
    }
  },

  async rewindTurn(messageId, dryRun) {
    const sessionId = get().activeId
    if (!sessionId) return { ok: false, error: '没有活动会话' }
    try {
      const res = await api.rewindSession(sessionId, { userMessageId: messageId, dryRun })
      if (!dryRun && res.message) {
        set((state) => {
          const current = state.session
          if (!current || current.id !== sessionId) return state
          return { session: replaceMessage(current, res.message!.id, res.message!) }
        })
      }
      if (!dryRun) get().toast('已回滚文件改动', 'success')
      return { ok: true, result: res.result }
    } catch (error) {
      const message = error instanceof Error ? error.message : '回滚失败'
      if (!dryRun) get().toast(message, 'error')
      return { ok: false, error: message }
    }
  },

  async forkFromMessage(messageId) {
    const sessionId = get().activeId
    if (!sessionId) return
    try {
      const res = await api.forkSession(sessionId, { messageId })
      if (!res?.session?.id) throw new Error('分叉会话未返回有效 ID')
      await get().refreshSessions()
      await get().openSession(res.session.id)
      if (res.warning) get().toast(res.warning, 'info')
      else get().toast('已从该消息分叉出新会话', 'success')
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '分叉会话失败', 'error')
    }
  },

  setSidebarOpen(open) {
    set({ sidebarOpen: open })
  },

  async loadFileTree(path) {
    set({ fileLoading: true })
    try {
      const tree = await api.fileTree(path)
      set({ files: { path: tree.path, entries: tree.entries, truncated: tree.truncated } })
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '读取目录失败', 'error')
    } finally {
      set({ fileLoading: false })
    }
  },

  async openFile(path) {
    set({ fileLoading: true })
    try {
      const preview = await api.readFile(path)
      set({ filePreview: preview })
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '读取文件失败', 'error')
    } finally {
      set({ fileLoading: false })
    }
  },

  closeFile() {
    set({ filePreview: null })
  },

  applyEvent(event) {
    const activeId = get().activeId
    if (!activeId) return
    if (event.sessionId && event.sessionId !== activeId && event.type !== 'settings.updated') return
    if (event.type === 'assistant.delta') {
      queuePendingDelta(activeId, String(event.messageId || ''), String(event.text || ''))
      return
    }
    flushPendingDeltas()
    const current = get().session
    if (!current || current.id !== activeId) return

    switch (event.type) {
      case 'session.snapshot': {
        const snapshot = event.session as Session | undefined
        if (snapshot?.id === activeId) set({ session: snapshot })
        return
      }
      case 'message.created': {
        const message = event.message as UserMessage | AssistantMessage
        if (!message?.id) return
        if (current.messages.some((item) => item.id === message.id)) return
        set({ session: { ...current, messages: [...current.messages, message] } })
        if (message.role === 'user') void get().refreshSessions()
        return
      }
      case 'assistant.text': {
        const messageId = String(event.messageId || '')
        if (!messageId) return
        set({
          session: updateAssistant(current, messageId, (message) => ({
            ...message,
            textEn: String(event.text || ''),
            status: 'streaming',
            updatedAt: Date.now(),
          })),
        })
        return
      }
      case 'assistant.thinking': {
        const messageId = event.messageId as string
        const text = String(event.text || '')
        if (!text) return
        set({
          session: updateAssistant(current, messageId, (message) => ({
            ...message,
            thinkingText: event.replace ? text : `${message.thinkingText || ''}${text}`,
          })),
        })
        return
      }
      case 'tool.started': {
        const messageId = event.messageId as string
        const tool = event.tool as AssistantMessage['tools'][number]
        set({
          session: updateAssistant(current, messageId, (message) => ({
            ...message,
            tools: [...message.tools.filter((item) => item.id !== tool.id), tool],
          })),
        })
        return
      }
      case 'tool.updated':
      case 'tool.completed': {
        const messageId = event.messageId as string
        const tool = event.tool as ToolCall
        set({
          session: updateAssistant(current, messageId, (message) => ({
            ...message,
            tools: message.tools.some((item) => item.id === tool.id)
              ? message.tools.map((item) => (item.id === tool.id ? tool : item))
              : [...message.tools, tool],
          })),
        })
        return
      }
      case 'permission.request': {
        const messageId = event.messageId as string
        const permission: PermissionRequest = {
          id: String(event.requestId),
          requestId: String(event.requestId),
          toolName: String(event.toolName || 'tool'),
          input: (event.input as Record<string, unknown>) || {},
          title: (event.title as string | null) || null,
          displayName: (event.displayName as string | null) || null,
          description: (event.description as string | null) || null,
          decisionReason: (event.decisionReason as string | null) || null,
          blockedPath: (event.blockedPath as string | null) || null,
          mcpServer: (event.mcpServer as PermissionRequest['mcpServer']) || null,
          suggestions: Array.isArray(event.suggestions) ? event.suggestions : [],
          defaultToNo: Boolean(event.defaultToNo),
          suppressAlwaysAllowRule: Boolean(event.suppressAlwaysAllowRule),
          autoModeUnchecked: Boolean(event.autoModeUnchecked),
          toolUseID: (event.toolUseID as string | null) || null,
          status: 'pending',
          createdAt: Number(event.createdAt || Date.now()),
        }
        set({
          session: updateAssistant(current, messageId, (message) => ({
            ...message,
            permissions: [...(message.permissions || []).filter((item) => item.requestId !== permission.requestId), permission],
          })),
        })
        return
      }
      case 'permission.resolved': {
        const messageId = event.messageId as string
        const requestId = String(event.requestId || '')
        set({
          session: updateAssistant(current, messageId, (message) => ({
            ...message,
            permissions: (message.permissions || []).map((item) =>
              item.requestId === requestId
                ? {
                    ...item,
                    status: event.behavior === 'allow' ? 'allowed' : 'denied',
                    resolvedAt: Date.now(),
                    message: (event.message as string | null) || null,
                  }
                : item,
            ),
          })),
        })
        return
      }
      case 'tool.progress': {
        const messageId = event.messageId as string
        if (!messageId) return
        set({
          session: updateAssistant(current, messageId, (message) => {
            const tool = event.tool as ToolCall | null
            const tools = tool
              ? message.tools.some((item) => item.id === tool.id)
                ? message.tools.map((item) => (item.id === tool.id ? tool : item))
                : [...message.tools, tool]
              : message.tools.map((item) =>
                  item.id === event.toolId
                    ? {
                        ...item,
                        progress: {
                          elapsedSeconds: (event.elapsedSeconds as number | null) ?? null,
                          taskId: (event.taskId as string | null) ?? null,
                          subagentType: (event.subagentType as string | null) ?? null,
                          description: (event.description as string | null) ?? null,
                        },
                      }
                    : item,
                )
            return appendTelemetry({ ...message, tools }, event)
          }),
        })
        return
      }
      case 'assistant.completed': {
        const message = event.message as AssistantMessage
        if (!message?.id) return
        set({ session: replaceMessage(current, message.id, message) })
        void get().refreshSessions()
        return
      }
      case 'message.updated': {
        const message = event.message as UserMessage | AssistantMessage
        if (!message?.id) return
        set({ session: replaceMessage(current, message.id, message) })
        return
      }
      case 'translation.started': {
        set({
          session: updateAssistant(current, event.messageId as string, (message) => ({
            ...message,
            translationStatus: 'translating',
          })),
        })
        return
      }
      case 'translation.delta': {
        set({
          session: updateAssistant(current, event.messageId as string, (message) => ({
            ...message,
            textZh: (event.textZh as string | null) ?? message.textZh,
            translationStatus: 'translating',
            updatedAt: Date.now(),
          })),
        })
        return
      }
      case 'translation.completed': {
        set({
          session: updateAssistant(current, event.messageId as string, (message) => ({
            ...message,
            textZh: (event.textZh as string | null) ?? null,
            translationStatus: String(event.status || 'skipped'),
            translationError: event.error ? String(event.error) : undefined,
          })),
        })
        return
      }
      case 'claude.init': {
        const modelActual = event.modelActual || event.model
        if (typeof modelActual === 'string' && modelActual) {
          set({ session: { ...current, modelActual } })
        }
        return
      }
      case 'session.status': {
        const status = String(event.status || 'idle')
        set({ session: { ...current, status } })
        if (status === 'idle' || status === 'error' || status === 'cancelled' || status === 'completed') {
          void get().refreshSessions()
        }
        return
      }
      case 'session.updated': {
        const patch = event.session as Partial<Session>
        set({ session: { ...current, ...patch } })
        void get().refreshSessions()
        return
      }
      case 'settings.updated': {
        const settings = event.settings as Settings
        if (settings) set({ settings })
        return
      }
      default: {
        if (event.messageId && event.type !== 'result' && event.type !== 'claude.stderr') {
          const messageId = event.messageId as string
          set({
            session: updateAssistant(current, messageId, (message) => appendTelemetry(message, event)),
          })
        }
        return
      }
    }
  },
}))

