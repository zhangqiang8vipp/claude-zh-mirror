import { create } from 'zustand'
import { flushSync } from 'react-dom'
import { toast as sonnerToast } from 'sonner'
import { api, ApiError, subscribeSessionEvents } from '../lib/api'
import { applyTheme, applyThemeWithTransition, type ThemeTransitionOrigin } from '../lib/utils'
import { readBoolPref, readStringPref, writeBoolPref, writeStringPref } from '../lib/ui-prefs'

const INSPECTOR_OPEN_KEY = 'claude-zh-inspector-open'
const TERMINAL_OPEN_KEY = 'claude-zh-terminal-open'
const SIDEBAR_OPEN_KEY = 'claude-zh-sidebar-open'
const ACTIVE_SESSION_KEY = 'claude-zh-active-session-id'
const CLI_DRAFT_KEY = 'claude-zh-cli-draft'
const SESSION_DEFAULT_KEYS = ['model', 'effort', 'fastMode', 'ultracode', 'permissionMode'] as const
import type {
  AssistantMessage,
  AttachmentPayload,
  ClaudeModelInfo,
  CompactionNotice,
  ContextUsageSummary,
  ElicitationRequest,
  FilePreview,
  UserDialogRequest,
  FileTree,
  Health,
  PermissionDecision,
  PermissionRequest,
  PlanQuotaSnapshot,
  PromptSuggestion,
  QueuedTurnItem,
  RateLimitInfo,
  SdkCapabilities,
  Session,
  SessionEvent,
  SessionSummary,
  SessionTask,
  Settings,
  SlashCommandInfo,
  ToastKind,
  ToolCall,
  TurnPriority,
  UserMessage,
  WorkspaceProject,
} from '../types'

let closeEvents: (() => void) | null = null
let subscribedSession: string | null = null

type PendingToolProgress = {
  tool?: ToolCall | null
  toolId?: string | null
  elapsedSeconds?: number | null
  taskId?: string | null
  subagentType?: string | null
  description?: string | null
}

type PendingFrame = {
  sessionId: string
  messageId: string
  deltaText: string
  thinkingText: string
  thinkingReplace: boolean
  translation: { messageId: string; textZh: string; status: AssistantMessage['translationStatus'] } | null
  toolProgress: Map<string, PendingToolProgress>
}

let pendingFrame: PendingFrame | null = null
let pendingFrameRaf: number | null = null
let pendingFrameTimer: ReturnType<typeof setTimeout> | null = null

function cancelPendingDelta() {
  if (pendingFrameRaf !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(pendingFrameRaf)
  }
  pendingFrameRaf = null
  if (pendingFrameTimer) {
    clearTimeout(pendingFrameTimer)
    pendingFrameTimer = null
  }
  pendingFrame = null
}

function schedulePendingFrame() {
  if (pendingFrameRaf !== null || pendingFrameTimer) return
  if (typeof requestAnimationFrame === 'function' && typeof document !== 'undefined' && document.visibilityState !== 'hidden') {
    pendingFrameRaf = requestAnimationFrame(() => {
      pendingFrameRaf = null
      flushPendingDeltas()
    })
  } else {
    pendingFrameTimer = setTimeout(() => {
      pendingFrameTimer = null
      flushPendingDeltas()
    }, 16)
  }
}

function ensurePendingFrame(sessionId: string, messageId: string): PendingFrame {
  if (pendingFrame && pendingFrame.sessionId !== sessionId) {
    flushPendingDeltas()
  }
  if (pendingFrame && pendingFrame.messageId && messageId && pendingFrame.messageId !== messageId) {
    flushPendingDeltas()
  }
  if (!pendingFrame) {
    pendingFrame = {
      sessionId,
      messageId,
      deltaText: '',
      thinkingText: '',
      thinkingReplace: false,
      translation: null,
      toolProgress: new Map(),
    }
  } else if (!pendingFrame.messageId && messageId) {
    pendingFrame.messageId = messageId
  }
  return pendingFrame
}

function flushPendingDeltas() {
  if (pendingFrameRaf !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(pendingFrameRaf)
  }
  pendingFrameRaf = null
  if (pendingFrameTimer) {
    clearTimeout(pendingFrameTimer)
    pendingFrameTimer = null
  }
  const frame = pendingFrame
  pendingFrame = null
  if (!frame) return
  const hasWork =
    Boolean(frame.deltaText) ||
    Boolean(frame.thinkingText) ||
    frame.thinkingReplace ||
    Boolean(frame.translation) ||
    frame.toolProgress.size > 0
  if (!hasWork) return
  const state = useWorkbench.getState()
  if (state.activeId !== frame.sessionId) return
  const current = state.session
  if (!current || current.id !== frame.sessionId) return
  const targetId = frame.messageId || frame.translation?.messageId || ''
  if (!targetId) return
  useWorkbench.setState({
    session: updateAssistant(current, targetId, (message) => {
      let next = message
      if (frame.deltaText) {
        next = {
          ...next,
          textEn: `${next.textEn || ''}${frame.deltaText}`,
          status: 'streaming',
          updatedAt: Date.now(),
        }
      }
      if (frame.thinkingText || frame.thinkingReplace) {
        next = {
          ...next,
          thinkingText: frame.thinkingReplace ? frame.thinkingText : `${next.thinkingText || ''}${frame.thinkingText}`,
        }
      }
      if (frame.translation && frame.translation.messageId === next.id) {
        next = {
          ...next,
          textZh: frame.translation.textZh,
          translationStatus: frame.translation.status,
          updatedAt: Date.now(),
        }
      }
      if (frame.toolProgress.size > 0) {
        let tools = next.tools
        for (const patch of frame.toolProgress.values()) {
          if (patch.tool) {
            const incoming = patch.tool
            tools = tools.some((item) => item.id === incoming.id)
              ? tools.map((item) => (item.id === incoming.id ? incoming : item))
              : [...tools, incoming]
          } else if (patch.toolId) {
            tools = tools.map((item) =>
              item.id === patch.toolId
                ? {
                    ...item,
                    progress: {
                      elapsedSeconds: patch.elapsedSeconds ?? null,
                      taskId: patch.taskId ?? null,
                      subagentType: patch.subagentType ?? null,
                      description: patch.description ?? null,
                    },
                  }
                : item,
            )
          }
        }
        next = { ...next, tools }
      }
      return next
    }),
  })
}

function queuePendingDelta(sessionId: string, messageId: string, text: string) {
  if (!text) return
  const frame = ensurePendingFrame(sessionId, messageId)
  frame.deltaText += text
  schedulePendingFrame()
}

function queuePendingThinking(sessionId: string, messageId: string, text: string, replace = false) {
  if (!text && !replace) return
  const frame = ensurePendingFrame(sessionId, messageId)
  if (replace) {
    frame.thinkingText = text
    frame.thinkingReplace = true
  } else {
    frame.thinkingText += text
  }
  schedulePendingFrame()
}

function queuePendingTranslation(sessionId: string, messageId: string, textZh: string, status: AssistantMessage['translationStatus']) {
  if (!messageId) return
  const frame = ensurePendingFrame(sessionId, messageId)
  frame.translation = { messageId, textZh, status }
  schedulePendingFrame()
}

function queuePendingToolProgress(sessionId: string, messageId: string, event: SessionEvent) {
  const tool = (event.tool as ToolCall | null) || null
  const key = tool?.id || String(event.toolId || '')
  if (!key) return
  const frame = ensurePendingFrame(sessionId, messageId)
  frame.toolProgress.set(key, {
    tool,
    toolId: (event.toolId as string | null) ?? null,
    elapsedSeconds: (event.elapsedSeconds as number | null) ?? null,
    taskId: (event.taskId as string | null) ?? null,
    subagentType: (event.subagentType as string | null) ?? null,
    description: (event.description as string | null) ?? null,
  })
  schedulePendingFrame()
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
  queuedBySession: Record<string, QueuedTurnItem[]>
  tasksBySession: Record<string, SessionTask[]>
  suggestionBySession: Record<string, PromptSuggestion | null>
  rateLimitBySession: Record<string, RateLimitInfo | null>
  contextUsageBySession: Record<string, ContextUsageSummary | null>
  planQuota: PlanQuotaSnapshot | null
  planQuotaLoading: boolean
  planQuotaError: string | null
  composerError: string | null
  composerDraft: string
  inspectorOpen: boolean
  settingsOpen: boolean
  onboardingOpen: boolean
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
  gitRefreshTick: number
  inspectorTabRequest: { view: 'files' | 'git'; gitTab?: 'changes' | 'history'; nonce: number } | null

  bootstrap: () => Promise<void>
  refreshHealth: (force?: boolean) => Promise<void>
  refreshModels: () => Promise<void>
  loadSlashCommands: (cwd?: string, refresh?: boolean) => Promise<void>
  refreshSessions: () => Promise<void>
  refreshWorkspaces: () => Promise<void>
  openSession: (id: string) => Promise<void>
  newSession: (cwd?: string) => Promise<void>
  deleteSession: (id: string, options?: { deleteClaudeFile?: boolean }) => Promise<void>
  sendMessage: (
    text: string,
    options?: { mode?: 'queue' | 'interrupt'; priority?: TurnPriority; attachments?: AttachmentPayload[] },
  ) => Promise<void>
  clearSuggestion: (sessionId: string) => void
  refreshContextUsage: (sessionId?: string) => Promise<void>
  refreshPlanQuota: (mode?: boolean | 'passive' | 'popover' | 'force') => Promise<void>
  stopTask: (taskId: string) => Promise<void>
  backgroundTasks: (toolUseId?: string) => Promise<void>
  resolveElicitation: (requestId: string, decision: { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> }) => Promise<boolean>
  resolveUserDialog: (requestId: string, decision: { behavior: 'completed' | 'cancelled'; result?: unknown }) => Promise<boolean>
  cancelTurn: () => Promise<void>
  updateSettings: (patch: Partial<Settings>) => Promise<boolean>
  updateActiveSession: (patch: { cwd?: string; model?: string; effort?: string; fastMode?: boolean; ultracode?: boolean; permissionMode?: string; title?: string }) => Promise<void>
  setComposerDraft: (text: string) => void
  setComposerError: (error: string | null) => void
  setInspectorOpen: (open: boolean) => void
  setSettingsOpen: (open: boolean) => void
  setOnboardingOpen: (open: boolean) => void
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
  bumpGitRefresh: () => void
  openGitPanelTab: (tab?: 'changes' | 'history') => void
  clearInspectorTabRequest: () => void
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
  queuedBySession: {},
  tasksBySession: {},
  suggestionBySession: {},
  rateLimitBySession: {},
  contextUsageBySession: {},
  planQuota: null,
  planQuotaLoading: false,
  planQuotaError: null,
  composerError: null,
  composerDraft: readStringPref(CLI_DRAFT_KEY) || '',
  inspectorOpen: readBoolPref(INSPECTOR_OPEN_KEY, true),
  settingsOpen: false,
  onboardingOpen: false,
  sdkOpen: false,
  terminalOpen: readBoolPref(TERMINAL_OPEN_KEY, true),
  commandOpen: false,
  sdkCapabilities: null,
  sdkLoading: false,
  sdkError: null,
  sidebarOpen: readBoolPref(SIDEBAR_OPEN_KEY, true),
  workspaces: [],
  files: null,
  filePreview: null,
  fileLoading: false,
  gitRefreshTick: 0,
  inspectorTabRequest: null,

  toast(message, kind = 'info') {
    if (kind === 'error') sonnerToast.error(message)
    else if (kind === 'success') sonnerToast.success(message)
    else sonnerToast(message)
  },

  async bootstrap() {
    set({ loading: true, bootError: null })
    try {
      const [health, sessionsRes, workspacesRes, modelsRes] = await Promise.all([
        api.health(false).catch((error) => {
          throw error
        }),
        api.sessions(),
        api.workspaces().catch(() => ({ ok: true, projects: [], root: '/home/claude/projects', defaultCwd: '/home/claude' })),
        api.claudeModels(true).catch(() => ({ ok: false, source: 'fallback', models: [] as ClaudeModelInfo[] })),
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
      const savedActiveId = readStringPref(ACTIVE_SESSION_KEY)
      const target = (savedActiveId && sessionsRes.sessions.find((item) => item.id === savedActiveId)) || sessionsRes.sessions[0]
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
      const patch: Partial<WorkbenchState> = {
        slashCommands: Array.isArray(res.commands) ? res.commands : [],
        slashCommandsLoading: false,
        slashCommandsError: null,
      }
      if (Array.isArray(res.fastModeModelIds)) {
        const fastIds = new Set(res.fastModeModelIds)
        const currentModels = get().models
        if (currentModels.length > 0) {
          patch.models = currentModels.map((model) => ({ ...model, supportsFastMode: fastIds.has(model.id) }))
        }
      }
      if (res.quota && !get().planQuotaLoading) {
        const currentQuota = get().planQuota
        const incomingAt = res.quota.responseAt || res.quota.updatedAt || 0
        const currentAt = currentQuota?.responseAt || currentQuota?.updatedAt || 0
        if (!currentQuota || incomingAt >= currentAt) {
          patch.planQuota = res.quota
        }
      }
      set(patch)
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
    writeStringPref(ACTIVE_SESSION_KEY, id)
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
        writeStringPref(ACTIVE_SESSION_KEY, null)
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
        writeStringPref(CLI_DRAFT_KEY, null)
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

  async deleteSession(id, options) {
    try {
      const res = await api.deleteSession(id, options)
      const remaining = get().sessions.filter((item) => item.id !== id)
      set({ sessions: remaining })
      if (get().activeId === id) {
        detachSessionEvents()
        subscribedSession = null
        writeStringPref(ACTIVE_SESSION_KEY, null)
        const next = remaining[0]
        if (next) await get().openSession(next.id)
        else await get().newSession()
      }
      if (options?.deleteClaudeFile) {
        if (res.deletedClaudeFile) {
          get().toast('已删除本地记录及 WSL 中的 Claude 原始会话文件', 'success')
        } else if (res.wslDeleteError) {
          get().toast(`本地记录已删除，但 WSL 原始会话文件删除失败：${res.wslDeleteError}`, 'error')
        }
      }
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '删除失败', 'error')
    }
  },

  async sendMessage(text, options) {
    const session = get().session
    if (!session || get().sending) return
    const trimmed = text.trim()
    const hasAttachments = Boolean(options?.attachments?.length)
    if (!trimmed && !hasAttachments) return
    set({ sending: true, composerError: null })
    set((state) => ({ suggestionBySession: { ...state.suggestionBySession, [session.id]: null } }))
    try {
      const res = await api.sendMessage(session.id, trimmed, options)
      if (Array.isArray(res.queue)) {
        set((state) => ({ queuedBySession: { ...state.queuedBySession, [session.id]: res.queue! } }))
      }
      // SSE normally delivers message.created before the HTTP response resolves. Reconcile if it was missed.
      const latest = get().session
      if (latest && latest.id === session.id) {
        const user = res.userMessage as UserMessage
        const hasUser = latest.messages.some((message) => message.id === user.id)
        if (!hasUser) {
          if (res.queued) {
            set({
              session: {
                ...latest,
                messages: [...latest.messages, user],
              },
            })
          } else {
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
      }
      set({ composerDraft: '' })
      writeStringPref(CLI_DRAFT_KEY, null)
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
      // Also persist composer picker choices as defaults so new sessions & restarts keep them.
      const defaultsPatch: Partial<Settings> = {}
      for (const key of SESSION_DEFAULT_KEYS) {
        if (Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== undefined) {
          ;(defaultsPatch as Record<string, unknown>)[key] = patch[key]
        }
      }
      if (Object.keys(defaultsPatch).length > 0) {
        api.updateSettings(defaultsPatch)
          .then((settingsRes) => {
            const settings = settingsRes.settings
            set((state) => ({
              settings,
              health: state.health ? { ...state.health, settings } : state.health,
            }))
          })
          .catch(() => {})
      }
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '更新会话失败', 'error')
    }
  },

  setComposerDraft(text) {
    writeStringPref(CLI_DRAFT_KEY, text || null)
    set({ composerDraft: text })
  },

  setComposerError(error) {
    set({ composerError: error })
  },

  setInspectorOpen(open) {
    writeBoolPref(INSPECTOR_OPEN_KEY, open)
    set({ inspectorOpen: open })
  },

  bumpGitRefresh() {
    set((state) => ({ gitRefreshTick: state.gitRefreshTick + 1 }))
  },

  openGitPanelTab(gitTab = 'changes') {
    writeBoolPref(INSPECTOR_OPEN_KEY, true)
    set({
      inspectorOpen: true,
      inspectorTabRequest: { view: 'git', gitTab, nonce: Date.now() },
    })
  },

  clearInspectorTabRequest() {
    set({ inspectorTabRequest: null })
  },

  setSettingsOpen(open) {
    set({ settingsOpen: open })
  },

  setOnboardingOpen(open) {
    set({ onboardingOpen: open })
  },

  setSdkOpen(open) {
    set({ sdkOpen: open })
  },

  setTerminalOpen(open) {
    writeBoolPref(TERMINAL_OPEN_KEY, open)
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

  clearSuggestion(sessionId) {
    set((state) => ({ suggestionBySession: { ...state.suggestionBySession, [sessionId]: null } }))
  },

  async refreshContextUsage(sessionId) {
    const id = sessionId || get().activeId
    if (!id) return
    try {
      const res = await api.contextUsage(id, 'summary')
      if (res?.ok && res.usage) {
        set((state) => ({ contextUsageBySession: { ...state.contextUsageBySession, [id]: res.usage } }))
      }
    } catch {
      // Optional telemetry: ignore errors cleanly.
    }
  },

  async refreshPlanQuota(mode = false) {
    if (get().planQuotaLoading) return
    const force = mode === true || mode === 'force'
    const reason = mode === 'popover' ? 'popover' : 'passive'
    set({ planQuotaLoading: true })
    try {
      const res = await api.quota({ refresh: force, reason, sessionId: get().activeId || undefined })
      set({
        planQuota: res.quota ?? get().planQuota,
        planQuotaError: res.ok ? null : (res.error || null),
        planQuotaLoading: false,
      })
    } catch (error) {
      set({
        planQuotaError: error instanceof Error ? error.message : '读取额度失败',
        planQuotaLoading: false,
      })
    }
  },

  async stopTask(taskId) {
    const id = get().activeId
    if (!id || !taskId) return
    try {
      await api.stopTask(id, taskId)
      get().toast('已发送停止任务请求', 'info')
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '停止任务失败', 'error')
    }
  },

  async backgroundTasks(toolUseId) {
    const id = get().activeId
    if (!id) return
    try {
      const res = await api.backgroundTasks(id, toolUseId)
      if (res.backgrounded) get().toast('已转入后台运行', 'success')
      else get().toast('当前没有可转后台的前台任务', 'info')
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '转后台失败', 'error')
    }
  },

  async resolveElicitation(requestId, decision) {
    const sessionId = get().activeId
    if (!sessionId) return false
    try {
      await api.resolveElicitation(sessionId, requestId, decision)
      return true
    } catch (error) {
      get().toast(error instanceof Error ? error.message : 'MCP 表单提交失败', 'error')
      return false
    }
  },

  async resolveUserDialog(requestId, decision) {
    const sessionId = get().activeId
    if (!sessionId) return false
    try {
      await api.resolveUserDialog(sessionId, requestId, decision)
      return true
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '交互弹窗响应失败', 'error')
      return false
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
    writeBoolPref(SIDEBAR_OPEN_KEY, open)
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
    if (event.type === 'assistant.thinking') {
      queuePendingThinking(activeId, String(event.messageId || ''), String(event.text || ''), Boolean(event.replace))
      return
    }
    if (event.type === 'translation.delta') {
      queuePendingTranslation(
        activeId,
        String(event.messageId || ''),
        String(event.textZh || ''),
        (event.status as AssistantMessage['translationStatus']) || 'translating',
      )
      return
    }
    if (event.type === 'tool.progress') {
      queuePendingToolProgress(activeId, String(event.messageId || ''), event)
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
          if (status === 'completed') void get().refreshContextUsage(activeId)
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
      case 'queue.updated': {
        const queue = Array.isArray(event.queue) ? (event.queue as QueuedTurnItem[]) : []
        set((state) => ({ queuedBySession: { ...state.queuedBySession, [activeId]: queue } }))
        return
      }
      case 'elicitation.request': {
        const messageId = event.messageId as string
        const item: ElicitationRequest = {
          id: String(event.requestId),
          requestId: String(event.requestId),
          serverName: String(event.serverName || 'mcp'),
          message: String(event.message || ''),
          mode: event.mode === 'url' ? 'url' : 'form',
          url: (event.url as string | null) || null,
          elicitationId: (event.elicitationId as string | null) || null,
          requestedSchema: (event.requestedSchema as Record<string, unknown> | null) || null,
          title: (event.title as string | null) || null,
          displayName: (event.displayName as string | null) || null,
          description: (event.description as string | null) || null,
          status: 'pending',
          createdAt: Number(event.createdAt || Date.now()),
        }
        set({
          session: updateAssistant(current, messageId, (message) => ({
            ...message,
            elicitations: [...(message.elicitations || []).filter((el) => el.requestId !== item.requestId), item],
          })),
        })
        return
      }
      case 'elicitation.resolved': {
        const messageId = event.messageId as string
        const requestId = String(event.requestId || '')
        const action = (event.action as ElicitationRequest['status']) || 'decline'
        set({
          session: updateAssistant(current, messageId, (message) => ({
            ...message,
            elicitations: (message.elicitations || []).map((el) =>
              el.requestId === requestId ? { ...el, status: action, resolvedAt: Date.now() } : el,
            ),
          })),
        })
        return
      }
      case 'user_dialog.request': {
        const messageId = event.messageId as string
        const item: UserDialogRequest = {
          id: String(event.requestId),
          requestId: String(event.requestId),
          dialogKind: String(event.dialogKind || 'unknown'),
          payload: (event.payload as Record<string, unknown>) || {},
          toolUseID: (event.toolUseID as string | null) || null,
          status: 'pending',
          createdAt: Number(event.createdAt) || Date.now(),
        }
        set({
          session: updateAssistant(current, messageId, (message) => ({
            ...message,
            userDialogs: [...(message.userDialogs || []), item],
          })),
        })
        return
      }
      case 'user_dialog.resolved': {
        const messageId = event.messageId as string
        const requestId = String(event.requestId || '')
        const nextStatus: UserDialogRequest['status'] = event.behavior === 'completed' ? 'completed' : 'cancelled'
        set({
          session: updateAssistant(current, messageId, (message) => ({
            ...message,
            userDialogs: (message.userDialogs || []).map((dlg) =>
              dlg.requestId === requestId ? { ...dlg, status: nextStatus, resolvedAt: Date.now() } : dlg,
            ),
          })),
        })
        return
      }
      case 'compact.boundary': {
        const notice = event.compaction as CompactionNotice | undefined
        if (!notice?.id) return
        const compactions = [...(current.compactions || []), notice]
        set({ session: { ...current, compactions } })
        void get().refreshContextUsage(activeId)
        return
      }
      case 'prompt.suggestion': {
        const en = String(event.suggestionEn || '').trim()
        if (!en) return
        const zh = event.suggestionZh ? String(event.suggestionZh) : null
        set((state) => ({
          suggestionBySession: { ...state.suggestionBySession, [activeId]: { en, zh } },
        }))
        return
      }
      case 'rate.limit': {
        const info = event.info as RateLimitInfo | null
        if (!info) return
        set((state) => ({
          rateLimitBySession: { ...state.rateLimitBySession, [activeId]: info },
        }))
        return
      }
      case 'quota.updated': {
        const quota = event.quota as PlanQuotaSnapshot | null
        if (!quota) return
        set({ planQuota: quota, planQuotaError: null })
        return
      }
      case 'thinking.tokens': {
        const messageId = event.messageId as string
        const tokens = typeof event.estimatedTokens === 'number' ? event.estimatedTokens : null
        if (!messageId || tokens === null) return
        set({
          session: updateAssistant(current, messageId, (message) => ({
            ...message,
            thinkingTokens: tokens,
          })),
        })
        return
      }
      case 'commands.changed': {
        void get().loadSlashCommands(current.cwd, true)
        return
      }
      case 'conversation.reset': {
        get().toast(`会话已重置（${String(event.reason || 'clear')}）`, 'info')
        return
      }
      case 'sdk.status': {
        if (event.compactError) {
          get().toast(`上下文压缩失败：${String(event.compactError)}`, 'error')
        }
        return
      }
      case 'task.started': {
        const raw = event.task as { id?: string; runId?: string; toolUseId?: string; description?: string; subagentType?: string; isBackgrounded?: boolean } | undefined
        if (!raw?.id) return
        const nextTask: SessionTask = {
          id: raw.id,
          runId: raw.runId || null,
          toolUseId: raw.toolUseId || null,
          description: raw.description || '后台任务',
          subagentType: raw.subagentType || null,
          isBackgrounded: Boolean(raw.isBackgrounded),
          status: 'running',
        }
        set((state) => {
          const prev = state.tasksBySession[activeId] || []
          return {
            tasksBySession: {
              ...state.tasksBySession,
              [activeId]: [...prev.filter((t) => t.id !== nextTask.id), nextTask],
            },
          }
        })
        return
      }
      case 'task.updated': {
        const taskId = String(event.taskId || '')
        const patch = (event.patch as { is_backgrounded?: boolean; status?: string; description?: string }) || {}
        if (!taskId) return
        set((state) => {
          const prev = state.tasksBySession[activeId] || []
          return {
            tasksBySession: {
              ...state.tasksBySession,
              [activeId]: prev.map((t) =>
                t.id === taskId
                  ? {
                      ...t,
                      isBackgrounded: patch.is_backgrounded ?? t.isBackgrounded,
                      status: patch.status || t.status,
                      description: patch.description || t.description,
                    }
                  : t,
              ),
            },
          }
        })
        return
      }
      case 'task.progress': {
        const taskId = String(event.taskId || '')
        if (!taskId) return
        set((state) => {
          const prev = state.tasksBySession[activeId] || []
          return {
            tasksBySession: {
              ...state.tasksBySession,
              [activeId]: prev.map((t) =>
                t.id === taskId
                  ? {
                      ...t,
                      description: (event.description as string) || t.description,
                      lastToolName: (event.lastToolName as string) || t.lastToolName,
                      summary: (event.summary as string) || t.summary,
                    }
                  : t,
              ),
            },
          }
        })
        return
      }
      case 'task.completed': {
        const taskId = String(event.taskId || '')
        if (!taskId) return
        set((state) => {
          const prev = state.tasksBySession[activeId] || []
          return {
            tasksBySession: {
              ...state.tasksBySession,
              [activeId]: prev.filter((t) => t.id !== taskId),
            },
          }
        })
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

/**
 * Optimistically flip light/dark theme inside a circular View Transition while persisting to the server.
 * Rolls back automatically if persisting the setting fails.
 */
export function switchThemeWithTransition(
  nextTheme: Settings['theme'],
  origin?: ThemeTransitionOrigin | null,
) {
  const prevSettings = useWorkbench.getState().settings
  const prevTheme = prevSettings?.theme

  applyThemeWithTransition(nextTheme, origin, () => {
    flushSync(() => {
      useWorkbench.setState((state) => {
        if (!state.settings) return state
        const nextSettings = { ...state.settings, theme: nextTheme }
        return {
          settings: nextSettings,
          health: state.health ? { ...state.health, settings: nextSettings } : state.health,
        }
      })
    })
  })

  void useWorkbench
    .getState()
    .updateSettings({ theme: nextTheme })
    .then((ok) => {
      if (!ok && prevTheme && prevTheme !== nextTheme) {
        applyTheme(prevTheme)
        useWorkbench.setState((state) => {
          if (!state.settings) return state
          const restored = { ...state.settings, theme: prevTheme }
          return {
            settings: restored,
            health: state.health ? { ...state.health, settings: restored } : state.health,
          }
        })
      }
    })
}

