import { create } from 'zustand'
import { api, subscribeSessionEvents } from '../lib/api'
import { applyTheme } from '../lib/utils'
import type {
  AssistantMessage,
  ClaudeModelInfo,
  FilePreview,
  FileTree,
  Health,
  Session,
  SessionEvent,
  SessionSummary,
  Settings,
  ToastItem,
  ToastKind,
  UserMessage,
  WorkspaceProject,
} from '../types'

let closeEvents: (() => void) | null = null
let subscribedSession: string | null = null
let toastSeq = 1

interface WorkbenchState {
  booted: boolean
  loading: boolean
  bootError: string | null
  health: Health | null
  settings: Settings | null
  models: ClaudeModelInfo[]
  modelsSource: string
  sessions: SessionSummary[]
  activeId: string | null
  session: Session | null
  sseState: 'closed' | 'connecting' | 'open' | 'error'
  sending: boolean
  composerError: string | null
  composerDraft: string
  inspectorOpen: boolean
  settingsOpen: boolean
  sidebarOpen: boolean
  workspaces: WorkspaceProject[]
  files: FileTree | null
  filePreview: FilePreview | null
  fileLoading: boolean
  toasts: ToastItem[]

  bootstrap: () => Promise<void>
  refreshHealth: (force?: boolean) => Promise<void>
  refreshModels: () => Promise<void>
  refreshSessions: () => Promise<void>
  refreshWorkspaces: () => Promise<void>
  openSession: (id: string) => Promise<void>
  newSession: (cwd?: string) => Promise<void>
  deleteSession: (id: string) => Promise<void>
  sendMessage: (text: string) => Promise<void>
  cancelTurn: () => Promise<void>
  updateSettings: (patch: Partial<Settings>) => Promise<void>
  updateActiveSession: (patch: { cwd?: string; model?: string; effort?: string; permissionMode?: string; title?: string }) => Promise<void>
  setComposerDraft: (text: string) => void
  setComposerError: (error: string | null) => void
  setInspectorOpen: (open: boolean) => void
  setSettingsOpen: (open: boolean) => void
  setSidebarOpen: (open: boolean) => void
  loadFileTree: (path: string) => Promise<void>
  openFile: (path: string) => Promise<void>
  closeFile: () => void
  toast: (message: string, kind?: ToastKind) => void
  dismissToast: (id: number) => void
  applyEvent: (event: SessionEvent) => void
}

function replaceMessage(session: Session, messageId: string, replacement: AssistantMessage | UserMessage): Session {
  const index = session.messages.findIndex((item) => item.id === messageId)
  const messages = [...session.messages]
  if (index >= 0) messages[index] = replacement
  else messages.push(replacement)
  return { ...session, messages }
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
  sessions: [],
  activeId: null,
  session: null,
  sseState: 'closed',
  sending: false,
  composerError: null,
  composerDraft: '',
  inspectorOpen: false,
  settingsOpen: false,
  sidebarOpen: true,
  workspaces: [],
  files: null,
  filePreview: null,
  fileLoading: false,
  toasts: [],

  toast(message, kind = 'info') {
    const id = toastSeq++
    set((state) => ({ toasts: [...state.toasts.slice(-3), { id, kind, message }] }))
    window.setTimeout(() => get().dismissToast(id), kind === 'error' ? 7000 : 3600)
  },

  dismissToast(id) {
    set((state) => ({ toasts: state.toasts.filter((item) => item.id !== id) }))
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
      get().toast(error instanceof Error ? error.message : '打开会话失败', 'error')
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
      const targetCwd = cwd || current?.cwd || get().workspaces[0]?.posixPath || get().settings?.defaultCwd || '/home/claude'
      const res = await api.createSession({
        cwd: targetCwd,
        model: current?.model ?? get().settings?.model ?? '',
        effort: current?.effort ?? get().settings?.effort ?? 'high',
        permissionMode: current?.permissionMode ?? get().settings?.permissionMode ?? 'acceptEdits',
      })
      closeEvents?.()
      closeEvents = null
      subscribedSession = null
      set({ sessions: [summarize(res.session), ...get().sessions.filter((item) => item.id !== res.session.id)] })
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
        closeEvents?.()
        closeEvents = null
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
    } catch (error) {
      const message = error instanceof Error ? error.message : '发送失败'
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
    } catch (error) {
      get().toast(error instanceof Error ? error.message : '保存设置失败', 'error')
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
    const current = get().session
    if (!current || current.id !== activeId) return

    switch (event.type) {
      case 'message.created': {
        const message = event.message as UserMessage | AssistantMessage
        if (!message?.id) return
        if (current.messages.some((item) => item.id === message.id)) return
        set({ session: { ...current, messages: [...current.messages, message] } })
        return
      }
      case 'assistant.delta': {
        const messageId = event.messageId as string
        const text = String(event.text || '')
        if (!text) return
        set({
          session: updateAssistant(current, messageId, (message) => ({
            ...message,
            textEn: `${message.textEn || ''}${text}`,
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
            thinkingText: `${message.thinkingText || ''}${text}`,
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
        const tool = event.tool as AssistantMessage['tools'][number]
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
      default:
        return
    }
  },
}))

function summarize(session: Session): SessionSummary {
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    cwd: session.cwd,
    model: session.model,
    effort: session.effort,
    modelActual: session.modelActual || null,
    permissionMode: session.permissionMode,
    status: session.status,
    messageCount: session.messages.length,
    preview: '',
  }
}