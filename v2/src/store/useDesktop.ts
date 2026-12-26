import { create } from 'zustand'
import { toast } from 'sonner'
import {
  blocksHaveZh,
  desktopRequest,
  type DesktopBlock,
  type DesktopBridgeStatus,
  type DesktopGrabMode,
  type DesktopMessage,
  type DesktopRuntimeStatus,
  type DesktopScreenScale,
  type DesktopSession,
  type DesktopSessionsPayload,
} from '../lib/desktop'

export type WorkbenchChannel = 'cli' | 'desktop'

const CHANNEL_KEY = 'claude-zh-workbench-channel'
const SCALE_KEY = 'claude-zh-desktop-scale'
const GRAB_MODES: DesktopGrabMode[] = ['off', 'sse', 'auto-copy', 'vision', 'rapid+llm', 'rapid']

function initialScale(): DesktopScreenScale {
  try {
    return localStorage.getItem(SCALE_KEY) === 'actual' ? 'actual' : 'fit'
  } catch {
    return 'fit'
  }
}

function isGrabMode(value: unknown): value is DesktopGrabMode {
  return typeof value === 'string' && (GRAB_MODES as string[]).includes(value)
}

function initialGrabMode(): DesktopGrabMode {
  try {
    const saved = localStorage.getItem('claude-zh-desktop-grab-mode')
    return isGrabMode(saved) ? saved : 'off'
  } catch {
    return 'off'
  }
}

function initialChannel(): WorkbenchChannel {
  try {
    return localStorage.getItem(CHANNEL_KEY) === 'desktop' ? 'desktop' : 'cli'
  } catch {
    return 'cli'
  }
}

const emptyBridge: DesktopBridgeStatus = {
  ready: false,
  vncOk: false,
  sseOk: false,
  controlOk: false,
  starting: false,
  checked: false,
  error: null,
}

let desktopEventSource: EventSource | null = null
let replyWatchTimer: number | null = null
let replyWatchGeneration = 0

interface DesktopState {
  channel: WorkbenchChannel
  bridge: DesktopBridgeStatus
  activated: boolean
  eventState: 'closed' | 'connecting' | 'open' | 'error'
  online: boolean
  desktopStatus: DesktopRuntimeStatus | null
  remoteActiveUuid: string | null
  sessions: DesktopSession[]
  sessionsLoading: boolean
  sessionsLoaded: boolean
  sessionsError: string | null
  activeUuid: string | null
  activeTitle: string
  activeNameZh: string
  newChatDraft: boolean
  newChatKnownIds: string[]
  messages: DesktopMessage[]
  messagesLoading: boolean
  messagesError: string | null
  draft: string
  sending: boolean
  sendError: string | null
  actionBusy: string | null
  newChatBusy: boolean
  screenOpen: boolean
  screenExpanded: boolean
  screenScale: DesktopScreenScale
  vncNonce: number
  grabMode: DesktopGrabMode
  translatingAll: boolean
  translateProgress: string

  setChannel: (channel: WorkbenchChannel) => void
  setDraft: (draft: string) => void
  activate: () => Promise<void>
  deactivate: () => void
  connectEvents: () => void
  disconnectEvents: () => void
  refreshBridgeStatus: () => Promise<DesktopBridgeStatus>
  ensureBridge: () => Promise<void>
  refreshSessions: (opts?: { force?: boolean; local?: boolean; silent?: boolean }) => Promise<void>
  openSession: (uuid: string) => Promise<void>
  loadMessages: (uuid: string, opts?: { force?: boolean; title?: string; nameZh?: string }) => Promise<void>
  reloadMessages: (force?: boolean) => Promise<void>
  newChat: () => Promise<void>
  sendMessage: (text: string) => Promise<void>
  clearSendError: () => void
  setScreenOpen: (open: boolean) => void
  setScreenExpanded: (expanded: boolean) => void
  setScreenScale: (scale: DesktopScreenScale) => void
  setGrabMode: (mode: DesktopGrabMode) => Promise<void>
  grabReply: () => Promise<void>
  translateAllMessages: () => Promise<void>
  clearTranslationHistory: () => Promise<void>
  reconnectVnc: () => Promise<void>
  pasteToX99: () => Promise<void>
  translateClipboard: () => Promise<void>
  ocrRead: () => Promise<void>
}

export const useDesktop = create<DesktopState>((set, get) => {
  function findSession(uuid: string | null | undefined) {
    if (!uuid) return null
    return get().sessions.find((item) => item.uuid === uuid) || null
  }

  function updateSessionSummary(uuid: string | null | undefined, patch: Partial<DesktopSession>) {
    if (!uuid) return
    set((state) => ({
      sessions: state.sessions.map((item) => (item.uuid === uuid ? { ...item, ...patch } : item)),
    }))
  }

  function stopDesktopReplyWatch() {
    if (replyWatchTimer !== null) {
      window.clearTimeout(replyWatchTimer)
      replyWatchTimer = null
    }
    replyWatchGeneration += 1
  }

  async function syncGrabModeFromLegacy() {
    try {
      const data = await desktopRequest<{ ok?: boolean; mode?: string; replyMode?: string }>(
        '/api/desktop/action/reply-mode',
        undefined,
        10_000,
      )
      const mode = data?.mode || data?.replyMode
      if (!isGrabMode(mode)) return
      set({ grabMode: mode })
      try {
        localStorage.setItem('claude-zh-desktop-grab-mode', mode)
      } catch {
        // ignore persistence failures
      }
    } catch {
      // keep the locally persisted selection when the legacy query fails
    }
  }

  /**
   * After sending, keep forcing AT-SPI history snapshots until a new assistant reply appears.
   * This stays independent from the legacy replyMode setting (which defaults to off).
   */
  function startDesktopReplyWatch(previousAssistantCount: number) {
    stopDesktopReplyWatch()
    const generation = replyWatchGeneration
    const startedAt = Date.now()
    const tick = async () => {
      if (generation !== replyWatchGeneration) return
      const state = get()
      const before = state.messages.filter((message) => message.role === 'assistant').length
      if (before > previousAssistantCount) {
        stopDesktopReplyWatch()
        return
      }
      try {
        if (!state.activeUuid) {
          await get().refreshSessions({ force: true, silent: true })
        } else {
          await get().loadMessages(state.activeUuid, { force: true, title: state.activeTitle, nameZh: state.activeNameZh })
        }
      } catch {
        // keep polling until timeout
      }
      if (generation !== replyWatchGeneration) return
      const after = get()
      if (after.messages.filter((message) => message.role === 'assistant').length > previousAssistantCount) {
        stopDesktopReplyWatch()
        return
      }
      if (Date.now() - startedAt > 120_000) {
        stopDesktopReplyWatch()
        return
      }
      replyWatchTimer = window.setTimeout(() => void tick(), 2500)
    }
    replyWatchTimer = window.setTimeout(() => void tick(), 2000)
  }

    function applyMessagesPayload(
    uuid: string,
    data: { messages?: DesktopMessage[]; name?: string; nameZh?: string; message_count?: number; updated_at?: string | null },
    fallback: { title?: string; nameZh?: string } = {},
  ) {
    if (get().activeUuid !== uuid) return
    set({
      messages: Array.isArray(data.messages) ? data.messages : [],
      messagesLoading: false,
      messagesError: null,
      activeTitle: data.name || fallback.title || get().activeTitle,
      activeNameZh: data.nameZh || fallback.nameZh || get().activeNameZh,
    })
    updateSessionSummary(uuid, {
      ...(data.name ? { name: data.name } : {}),
      ...(data.nameZh ? { nameZh: data.nameZh } : {}),
      ...(data.updated_at ? { updated_at: data.updated_at } : {}),
      ...(typeof data.message_count === 'number' ? { message_count: data.message_count } : {}),
    })
  }

  async function loadMessages(uuid: string, opts: { force?: boolean; title?: string; nameZh?: string } = {}) {
    const conv = findSession(uuid)
    set((state) => ({
      activeUuid: uuid,
      activeTitle: opts.title || conv?.name || state.activeTitle,
      activeNameZh: opts.nameZh || conv?.nameZh || '',
      messagesLoading: true,
      messagesError: null,
    }))
    try {
      const data = await desktopRequest<{
        ok?: boolean
        error?: string
        messages?: DesktopMessage[]
        name?: string
        nameZh?: string
        message_count?: number
        updated_at?: string | null
      }>(
        `/api/desktop/sessions/${encodeURIComponent(uuid)}/messages${opts.force ? '?refresh=1' : ''}`,
        undefined,
        60_000,
      )
      if (!data || data.ok === false) throw new Error(data?.error || '读取桌面会话历史失败')
      applyMessagesPayload(uuid, data, { title: opts.title || conv?.name, nameZh: opts.nameZh || conv?.nameZh })
    } catch (error) {
      if (get().activeUuid === uuid) {
        set({
          messagesLoading: false,
          messagesError: error instanceof Error ? error.message : '读取桌面会话历史失败',
        })
      }
    }
  }

  return {
    channel: initialChannel(),
    bridge: { ...emptyBridge },
    activated: false,
    eventState: 'closed',
    online: false,
    desktopStatus: null,
    remoteActiveUuid: null,
    sessions: [],
    sessionsLoading: false,
    sessionsLoaded: false,
    sessionsError: null,
    activeUuid: null,
    activeTitle: '',
    activeNameZh: '',
    newChatDraft: false,
    newChatKnownIds: [],
    messages: [],
    messagesLoading: false,
    messagesError: null,
    draft: '',
    sending: false,
    sendError: null,
    actionBusy: null,
    newChatBusy: false,
    screenOpen: true,
    screenExpanded: false,
    screenScale: initialScale(),
    vncNonce: Date.now(),
    grabMode: initialGrabMode(),
    translatingAll: false,
    translateProgress: '',

    setChannel: (channel) => {
      try {
        localStorage.setItem(CHANNEL_KEY, channel)
      } catch {
        // ignore persistence failures
      }
      set((state) => ({ channel, screenExpanded: channel === 'desktop' ? state.screenExpanded : false }))
    },

    setDraft: (draft) => set({ draft }),

    connectEvents: () => {
      if (desktopEventSource) return
      set({ eventState: 'connecting' })
      const es = new EventSource('/api/desktop/events')
      desktopEventSource = es
      es.onopen = () => set({ eventState: 'open' })
      es.onerror = () => set({ eventState: 'error' })

      es.addEventListener('init', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data)
          set((state) => ({
            desktopStatus: data.status || state.desktopStatus,
            bridge: { ...state.bridge, ready: true, checked: true },
            eventState: 'open',
          }))
          const state = get()
          if (!state.sessionsLoading && !state.sessionsLoaded) {
            void state.refreshSessions({ local: true, silent: true })
          }
          void syncGrabModeFromLegacy()
        } catch {
          // ignore malformed init payload
        }
      })

      es.addEventListener('status', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data)
          set({ desktopStatus: data })
        } catch {
          // ignore
        }
      })

      es.addEventListener('message', (event) => {
        let message: DesktopMessage
        try {
          message = JSON.parse((event as MessageEvent).data)
        } catch {
          return
        }
        if (!message || (message.role !== 'user' && message.role !== 'assistant')) return
        set((state) => {
          const list = state.messages.slice()
          if (message.role === 'user') {
            const zh = String(message.zhText || '').trim()
            const pendingIndex = list.findIndex(
              (item) => item.role === 'user' && item._pending && String(item.zhText || '').trim() === zh,
            )
            if (pendingIndex >= 0) {
              const existing = list[pendingIndex]
              list[pendingIndex] = {
                ...existing,
                ...message,
                enText: message.enText || existing.enText || '',
                _pending: false,
              }
              return { messages: list }
            }
            // SSE may arrive after /api/send already reconciled the optimistic bubble.
            for (let i = list.length - 1; i >= Math.max(0, list.length - 3); i -= 1) {
              const tail = list[i]
              if (tail?.role === 'user' && String(tail.zhText || '').trim() === zh) {
                list[i] = { ...tail, ...message, enText: message.enText || tail.enText || '', _pending: false }
                return { messages: list }
              }
            }
          } else {
            const duplicateIndex = list.findIndex(
              (item) =>
                item.role === 'assistant' &&
                ((message.id && item.id === message.id) || (message.rawEn && item.rawEn === message.rawEn && !item.id)),
            )
            if (duplicateIndex >= 0) {
              list[duplicateIndex] = { ...list[duplicateIndex], ...message }
              return { messages: list }
            }
          }
          list.push(message)
          return { messages: list }
        })
      })

      es.addEventListener('session_active', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data)
          if (!data?.uuid) return
          set((state) => ({
            remoteActiveUuid: data.uuid,
            sessions: state.sessions.map((item) =>
              item.uuid === data.uuid ? { ...item, name: data.title || item.name } : item,
            ),
          }))
        } catch {
          // ignore
        }
      })

      es.addEventListener('session_switch_result', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data)
          if (!data?.ok || !data?.uuid) return
          const state = get()
          if (state.activeUuid === data.uuid) {
            set({
              activeTitle: data.title || state.activeTitle,
              activeNameZh: data.nameZh || state.activeNameZh,
            })
          }
          updateSessionSummary(data.uuid, {
            ...(data.title ? { name: data.title } : {}),
            ...(data.nameZh ? { nameZh: data.nameZh } : {}),
          })
        } catch {
          // ignore
        }
      })

      es.addEventListener('session_titles_updated', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data)
          if (!data?.ok || !Array.isArray(data.updates)) return
          set((state) => {
            const updates = new Map<string, { name?: string; nameZh?: string }>()
            for (const item of data.updates) if (item?.uuid) updates.set(item.uuid, item)
            return {
              sessions: state.sessions.map((item) => {
                const patch = updates.get(item.uuid)
                if (!patch) return item
                return { ...item, ...(patch.name ? { name: patch.name } : {}), ...(patch.nameZh ? { nameZh: patch.nameZh } : {}) }
              }),
              ...(state.activeUuid && updates.has(state.activeUuid)
                ? {
                    activeTitle: updates.get(state.activeUuid)?.name || state.activeTitle,
                    activeNameZh: updates.get(state.activeUuid)?.nameZh || state.activeNameZh,
                  }
                : {}),
            }
          })
        } catch {
          // ignore
        }
      })

      es.addEventListener('session_history_updated', (event) => {
        let data: {
          ok?: boolean
          uuid?: string
          name?: string
          nameZh?: string
          updated_at?: string | null
          message_count?: number
          delta?: boolean
          op?: string
          startIndex?: number
          messages?: DesktopMessage[]
        }
        try {
          data = JSON.parse((event as MessageEvent).data)
        } catch {
          return
        }
        if (!data?.ok || !data?.uuid) return
        updateSessionSummary(data.uuid, {
          ...(data.name ? { name: data.name } : {}),
          ...(data.nameZh ? { nameZh: data.nameZh } : {}),
          ...(data.updated_at ? { updated_at: data.updated_at } : {}),
          ...(typeof data.message_count === 'number' ? { message_count: data.message_count } : {}),
        })
        const state = get()
        if (data.uuid !== state.activeUuid) return
        const meta = {
          ...(data.name ? { activeTitle: data.name } : {}),
          ...(data.nameZh ? { activeNameZh: data.nameZh } : {}),
        }
        if (data.delta && typeof data.startIndex === 'number' && Array.isArray(data.messages)) {
          set((current) => {
            const prev = current.messages
            const start = Math.max(0, Math.min(prev.length, data.startIndex as number))
            const next = data.op === 'append' ? [...prev, ...(data.messages || [])] : [...prev.slice(0, start), ...(data.messages || [])]
            return { ...meta, messages: next, messagesLoading: false, messagesError: null }
          })
        } else if (Array.isArray(data.messages)) {
          set({ ...meta, messages: data.messages, messagesLoading: false, messagesError: null })
        } else if (Object.keys(meta).length) {
          set(meta)
        }
      })

      es.addEventListener('clear', () => {
        set({ messages: [] })
      })

      es.addEventListener('bridge_error', () => {
        set((state) => ({ bridge: { ...state.bridge, ready: false, error: '旧版桌面桥事件流不可用' } }))
      })
    },

    disconnectEvents: () => {
      if (desktopEventSource) {
        desktopEventSource.close()
        desktopEventSource = null
      }
      set({ eventState: 'closed' })
    },

    refreshBridgeStatus: async () => {
      try {
        const data = await desktopRequest<DesktopBridgeStatus>('/api/desktop/status', undefined, 5000)
        const next: DesktopBridgeStatus = { ...emptyBridge, ...data, starting: false, checked: true, error: null }
        set({ bridge: next })
        return next
      } catch (error) {
        const next: DesktopBridgeStatus = {
          ...emptyBridge,
          checked: true,
          error: error instanceof Error ? error.message : '无法读取桌面桥状态',
        }
        set({ bridge: next })
        return next
      }
    },

    ensureBridge: async () => {
      set((state) => ({
        bridge: { ...state.bridge, starting: true, checked: true, error: null },
      }))
      try {
        const data = await desktopRequest<DesktopBridgeStatus>('/api/desktop/ensure', { method: 'POST' }, 45_000)
        const next: DesktopBridgeStatus = {
          ...emptyBridge,
          ...data,
          starting: false,
          checked: true,
          error: data.ready ? null : '桌面桥启动超时，请确认 WSL 与旧版服务可用',
        }
        set({ bridge: next, online: Boolean(data.ready) })
        if (data.ready) {
          await get().refreshSessions({ local: true })
          void syncGrabModeFromLegacy()
        } else {
          set({ sessionsLoading: false, sessionsError: next.error || '桌面桥未就绪' })
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : '桌面桥启动失败'
        set((state) => ({
          bridge: { ...state.bridge, ready: false, starting: false, checked: true, error: message },
          sessionsLoading: false,
          sessionsError: message,
        }))
      }
    },

    activate: async () => {
      get().connectEvents()
      if (get().activated) {
        void get().refreshBridgeStatus()
        if (!get().sessionsLoading) void get().refreshSessions({ local: true, silent: true })
        return
      }
      set({ activated: true })
      await get().ensureBridge()
    },

    deactivate: () => {
      stopDesktopReplyWatch()
      set({ activated: false, screenExpanded: false })
      get().disconnectEvents()
    },

    refreshSessions: async ({ force = false, local = false, silent = false } = {}) => {
      if (get().sessionsLoading && !force) return
      if (!silent) set({ sessionsLoading: true, sessionsError: null })
      try {
        const qs = force ? '?refresh=1' : local ? '?local=1' : ''
        const data = await desktopRequest<DesktopSessionsPayload>(`/api/desktop/sessions${qs}`, undefined, 45_000)
        const conversations = Array.isArray(data?.conversations) ? data.conversations : []
        const activeUuid = data?.activeUuid || null
        set((current) => ({
          sessions: conversations,
          sessionsLoaded: true,
          sessionsLoading: false,
          sessionsError: data?.ok === false ? data?.error || '读取桌面会话失败' : null,
          online: Boolean(data?.online),
          remoteActiveUuid: activeUuid || current.remoteActiveUuid,
          bridge: { ...current.bridge, ready: true, checked: true },
        }))
        // Auto-focus the real active :99 conversation when the user has not picked one yet.
        // While the user explicitly started a new chat, never fall back to conversations[0]:
        // only adopt the active uuid (or a brand-new session) once the first message lands.
        const latest = get()
        if (!latest.activeUuid && !latest.messagesLoading) {
          if (latest.newChatDraft) {
            const known = new Set(latest.newChatKnownIds)
            const adoptedUuid =
              (activeUuid && !known.has(activeUuid) ? activeUuid : null) ||
              conversations.find((item) => item?.uuid && !known.has(item.uuid))?.uuid ||
              null
            if (adoptedUuid) {
              const conv = conversations.find((item) => item.uuid === adoptedUuid)
              set({ newChatDraft: false, newChatKnownIds: [] })
              void latest.loadMessages(adoptedUuid, { title: conv?.name, nameZh: conv?.nameZh })
            }
          } else {
            const preferred = activeUuid || conversations[0]?.uuid || null
            if (preferred) {
              const conv = conversations.find((item) => item.uuid === preferred)
              void latest.loadMessages(preferred, { title: conv?.name, nameZh: conv?.nameZh })
            }
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : '读取桌面会话失败'
        set((state) => ({
          sessionsLoading: false,
          sessionsLoaded: true,
          sessionsError: message,
          bridge: { ...state.bridge, ...(message.includes('桌面桥') ? { ready: false } : {}) },
        }))
      }
    },

    openSession: async (uuid) => {
      const conv = findSession(uuid)
      if (get().activeUuid === uuid && get().messagesLoading) return
      stopDesktopReplyWatch()
      set({
        activeUuid: uuid,
        activeTitle: conv?.name || get().activeTitle,
        activeNameZh: conv?.nameZh || '',
        newChatDraft: false,
        newChatKnownIds: [],
        messagesLoading: true,
        messagesError: null,
      })
      try {
        const data = await desktopRequest<{
          ok?: boolean
          error?: string
          uuid?: string
          title?: string
          nameZh?: string
          messages?: DesktopMessage[]
          pendingWindowSwitch?: boolean
          conversation?: { updated_at?: string | null; created_at?: string | null; model?: string }
        }>(
          '/api/desktop/sessions/select',
          { method: 'POST', body: JSON.stringify({ uuid, source: 'v2', fast: true }) },
          90_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || '切换桌面会话失败')
        const title = data.title || conv?.name || get().activeTitle
        const nameZh = data.nameZh || conv?.nameZh || ''
        updateSessionSummary(uuid, { ...(title ? { name: title } : {}), ...(nameZh ? { nameZh } : {}) })
        if (Array.isArray(data.messages)) {
          applyMessagesPayload(uuid, { messages: data.messages, name: title, nameZh }, { title, nameZh })
          set({
            activeUuid: uuid,
            ...(data.pendingWindowSwitch
              ? { desktopStatus: { state: 'switching', detail: '真实 :99 窗口后台切换中…', ts: Date.now() } }
              : {}),
          })
        } else {
          await loadMessages(uuid, { force: true, title, nameZh })
        }
        setTimeout(() => {
          void get().refreshSessions({ local: true, silent: true })
        }, 900)
      } catch (error) {
        const message = error instanceof Error ? error.message : '切换桌面会话失败'
        set({ messagesLoading: false, messagesError: message })
        toast.error(`切换桌面会话失败：${message}`)
      }
    },

    loadMessages,

    reloadMessages: async (force = true) => {
      const uuid = get().activeUuid
      if (!uuid) {
        await get().refreshSessions({ force, local: false })
        return
      }
      const conv = findSession(uuid)
      await loadMessages(uuid, { force, title: conv?.name, nameZh: conv?.nameZh })
    },

    newChat: async () => {
      if (get().newChatBusy) return
      stopDesktopReplyWatch()
      const knownIds = get().sessions.map((item) => item.uuid).filter(Boolean)
      set({ newChatBusy: true, messagesError: null })
      try {
        const data = await desktopRequest<{ ok?: boolean; error?: string }>('/api/desktop/new-chat', { method: 'POST', body: '{}' }, 60_000)
        if (!data || data.ok === false) throw new Error(data?.error || '新建桌面对话失败')
        set({
          activeUuid: null,
          activeTitle: '',
          activeNameZh: '',
          newChatDraft: true,
          newChatKnownIds: knownIds,
          messages: [],
          messagesLoading: false,
          messagesError: null,
          sendError: null,
        })
        toast.success('已在 :99 新建对话')
        setTimeout(() => {
          void get().refreshSessions({ local: true, silent: true })
        }, 900)
      } catch (error) {
        const message = error instanceof Error ? error.message : '新建桌面对话失败'
        toast.error(message)
      } finally {
        set({ newChatBusy: false })
      }
    },

    sendMessage: async (text) => {
      const content = text.trim()
      if (!content || get().sending) return
      const previousAssistantCount = get().messages.filter((message) => message.role === 'assistant').length
      const localId = `desktop_local_${Date.now()}`
      const optimistic: DesktopMessage = {
        id: localId,
        role: 'user',
        zhText: content,
        enText: '',
        ts: Date.now(),
        _pending: true,
      }
      set((state) => ({
        draft: '',
        sending: true,
        sendError: null,
        messages: [...state.messages, optimistic],
      }))
      try {
        const data = await desktopRequest<{ ok?: boolean; error?: string; enText?: string }>(
          '/api/desktop/send',
          {
            method: 'POST',
            body: JSON.stringify({ text: content, mode: 'bg-x99', speed: 'natural', autoSend: true, autoCopy: true }),
          },
          180_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || '发送到 :99 失败')
        const enText = data.enText || ''
        set((state) => ({
          sending: false,
          messages: state.messages.map((item) => {
            if (item.role !== 'user') return item
            if (item.id === localId || (item._pending && String(item.zhText || '').trim() === content)) {
              return { ...item, enText: enText || item.enText || '', _pending: false }
            }
            return item
          }),
        }))
        // Discover newly created :99 sessions / updated titles, then poll AT-SPI history until the reply arrives.
        window.setTimeout(() => {
          void get().refreshSessions({ force: true, silent: true })
        }, 1500)
        startDesktopReplyWatch(previousAssistantCount)
      } catch (error) {
        const message = error instanceof Error ? error.message : '发送到 :99 失败'
        set((state) => ({
          sending: false,
          sendError: message,
          draft: state.draft ? state.draft : content,
          messages: state.messages.filter((item) => !(item.id === localId && item._pending)),
        }))
      }
    },

    clearSendError: () => set({ sendError: null }),

    setScreenOpen: (open) => set({ screenOpen: open, screenExpanded: open ? get().screenExpanded : false }),

    setScreenExpanded: (expanded) => set({ screenExpanded: expanded }),

    setScreenScale: (scale) => {
      try {
        localStorage.setItem(SCALE_KEY, scale)
      } catch {
        // ignore persistence failures
      }
      set({ screenScale: scale })
    },

    setGrabMode: async (mode) => {
      if (!isGrabMode(mode)) return
      const previous = get().grabMode
      set({ grabMode: mode })
      try {
        localStorage.setItem('claude-zh-desktop-grab-mode', mode)
      } catch {
        // ignore persistence failures
      }
      try {
        const data = await desktopRequest<{ ok?: boolean; error?: string; replyMode?: string }>(
          '/api/desktop/action/reply-mode',
          { method: 'POST', body: JSON.stringify({ mode }) },
          15_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || '切换抓取方式失败')
      } catch (error) {
        set({ grabMode: previous })
        try {
          localStorage.setItem('claude-zh-desktop-grab-mode', previous)
        } catch {
          // ignore persistence failures
        }
        toast.error(error instanceof Error ? error.message : '切换抓取方式失败')
      }
    },

    grabReply: async () => {
      const mode = get().grabMode
      if (get().actionBusy) return
      if (mode === 'off' || mode === 'sse') {
        set({ actionBusy: 'reload-messages' })
        toast.message('正在从 :99 重新拉取当前会话完整消息…')
        try {
          await get().reloadMessages(true)
          toast.success('已重新拉取当前会话')
        } catch (error) {
          toast.error(error instanceof Error ? error.message : '拉取会话失败')
        } finally {
          set({ actionBusy: null })
        }
        return
      }
      if (mode === 'auto-copy') {
        set({ actionBusy: 'auto-copy-now' })
        try {
          const data = await desktopRequest<{ ok?: boolean; error?: string }>(
            '/api/desktop/action/auto-copy-now',
            { method: 'POST', body: '{}' },
            30_000,
          )
          if (!data || data.ok === false) throw new Error(data?.error || '触发自动复制失败')
          toast.success('已触发自动复制，完成后会同步最新回复')
        } catch (error) {
          toast.error(error instanceof Error ? error.message : '触发自动复制失败')
        } finally {
          set({ actionBusy: null })
        }
        return
      }
      set({ actionBusy: 'ocr-read' })
      toast.message(mode === 'vision' ? '正在静默读屏并用视觉模型还原回复…' : '正在读屏并抓取最新回复，可能需要几十秒…')
      try {
        const data = await desktopRequest<{ ok?: boolean; error?: string; chars?: number; engine?: string }>(
          `/api/desktop/action/ocr-read?engine=${encodeURIComponent(mode)}`,
          { method: 'POST', body: '{}' },
          300_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || '抓取回复失败')
        toast.success(`已抓取回复：${data.chars || 0} 字符（${data.engine || mode}）`)
        // Keep the SSE 'message' bubble in place; only refresh the session list summary.
        window.setTimeout(() => {
          void get().refreshSessions({ local: true, silent: true })
        }, 900)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '抓取回复失败')
      } finally {
        set({ actionBusy: null })
      }
    },

    translateAllMessages: async () => {
      if (get().translatingAll) return
      const targets = get().messages.filter(
        (message) =>
          message.role === 'assistant' &&
          !message.streaming &&
          Boolean(String(message.rawEn || '').trim()) &&
          !blocksHaveZh(message.blocks),
      )
      if (!targets.length) {
        toast.info('当前会话没有需要翻译的英文回复')
        return
      }
      set({ translatingAll: true, translateProgress: '' })
      let done = 0
      try {
        for (const target of targets) {
          set({ translateProgress: `翻译 ${done + 1}/${targets.length}` })
          const raw = String(target.rawEn || '')
          const data = await desktopRequest<{ ok?: boolean; error?: string; blocks?: DesktopBlock[] }>(
            '/api/desktop/action/translate-blocks',
            { method: 'POST', body: JSON.stringify({ text: raw }) },
            120_000,
          )
          if (!data || data.ok === false || !Array.isArray(data.blocks)) {
            throw new Error(data?.error || '翻译失败')
          }
          const blocks = data.blocks
          const targetId = target.id
          set((state) => ({
            messages: state.messages.map((item) =>
              item.role === 'assistant' && ((targetId && item.id === targetId) || item.rawEn === raw)
                ? { ...item, blocks }
                : item,
            ),
          }))
          done += 1
        }
        toast.success(`已翻译 ${done} 条回复`)
      } catch (error) {
        const message = error instanceof Error ? error.message : '翻译失败'
        toast.error(done ? `已翻译 ${done} 条，后续失败：${message}` : `翻译失败：${message}`)
      } finally {
        set({ translatingAll: false, translateProgress: '' })
      }
    },

    clearTranslationHistory: async () => {
      if (get().actionBusy) return
      set({ actionBusy: 'clear-history' })
      try {
        const data = await desktopRequest<{ ok?: boolean; error?: string }>(
          '/api/desktop/action/clear-history',
          { method: 'POST', body: '{}' },
          30_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || '清空翻译记录失败')
        toast.success('已清空翻译记录')
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '清空翻译记录失败')
      } finally {
        set({ actionBusy: null })
      }
    },

    reconnectVnc: async () => {
      if (get().actionBusy) return
      set({ actionBusy: 'vnc-restart', bridge: { ...get().bridge, vncOk: false } })
      try {
        const data = await desktopRequest<{ ok?: boolean; error?: string }>(
          '/api/desktop/action/vnc-restart',
          { method: 'POST', body: '{}' },
          60_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || '重启 VNC 失败')
        for (let attempt = 0; attempt < 12; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 900))
          const status = await get().refreshBridgeStatus()
          if (status.ready && status.vncOk) {
            set({ vncNonce: Date.now() })
            toast.success('VNC 已重连')
            return
          }
        }
        throw new Error('VNC 重启后仍未就绪，请稍后再试')
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '重启 VNC 失败')
      } finally {
        set({ actionBusy: null })
      }
    },

    pasteToX99: async () => {
      if (get().actionBusy) return
      set({ actionBusy: 'paste-to-x99' })
      try {
        const data = await desktopRequest<{ ok?: boolean; error?: string }>(
          '/api/desktop/action/paste-to-x99',
          { method: 'POST', body: '{}' },
          60_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || '粘贴失败')
        toast.success('已把剪贴板内容粘入 :99 输入框')
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '粘贴失败')
      } finally {
        set({ actionBusy: null })
      }
    },

    translateClipboard: async () => {
      if (get().actionBusy) return
      set({ actionBusy: 'translate-clipboard' })
      try {
        const data = await desktopRequest<{ ok?: boolean; error?: string }>(
          '/api/desktop/action/translate-clipboard',
          { method: 'POST', body: '{}' },
          60_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || '翻译剪贴板失败')
        toast.success('已触发剪贴板强制翻译')
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '翻译剪贴板失败')
      } finally {
        set({ actionBusy: null })
      }
    },

    ocrRead: async () => {
      if (get().actionBusy) return
      set({ actionBusy: 'ocr-read' })
      toast.message('正在读屏 :99 并整理回复，可能需要几十秒…')
      try {
        const data = await desktopRequest<{ ok?: boolean; error?: string; chars?: number; engine?: string }>(
          '/api/desktop/action/ocr-read?engine=rapid%2Bllm',
          { method: 'POST', body: '{}' },
          300_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || 'OCR 读屏失败')
        toast.success(`读屏完成：${data.chars || 0} 字符（${data.engine || 'rapid+llm'}）`)
        // The legacy server broadcasts the grabbed reply as an SSE 'message' event.
        // Do not overwrite the message list here, otherwise an OCR-only capture can vanish.
        window.setTimeout(() => {
          void get().refreshSessions({ local: true, silent: true })
        }, 900)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'OCR 读屏失败')
      } finally {
        set({ actionBusy: null })
      }
    },
  }
})