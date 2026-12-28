import { create } from 'zustand'
import { toast } from 'sonner'
import { readQuickHotkeyPref, writeQuickHotkeyPref } from '../lib/hotkey'
import { readStringPref, writeBoolPref, writeStringPref } from '../lib/ui-prefs'
import {
  blocksHaveZh,
  desktopRequest,
  type DesktopBlock,
  type DesktopBridgeStatus,
  type DesktopClaudeMode,
  type DesktopGrabMode,
  type DesktopLiveOcrItem,
  type DesktopLiveOcrState,
  type DesktopMessage,
  type DesktopRuntimeStatus,
  type DesktopScreenScale,
  type DesktopSendMode,
  type DesktopSession,
  type DesktopSessionsPayload,
  type DesktopTypeSpeed,
  type DesktopX99Meta,
} from '../lib/desktop'

export type WorkbenchChannel = 'cli' | 'desktop'

const CHANNEL_KEY = 'claude-zh-workbench-channel'
const SCALE_KEY = 'claude-zh-desktop-scale'
const TYPE_SPEED_KEY = 'claude-zh-desktop-type-speed'
const SEND_MODE_KEY = 'claude-zh-desktop-send-mode'
const A11Y_ENABLED_KEY = 'claude-zh-desktop-a11y-enabled'
const SCREEN_OPEN_KEY = 'claude-zh-desktop-screen-open'
const DESKTOP_DRAFT_KEY = 'claude-zh-desktop-draft'
const QUICK_ACTION_KEY = 'claude-zh:quick-composer-action'
export type QuickComposerSource = 'default' | 'wslg-native' | 'wslg-browser'
export type QuickComposerAction = 'send' | 'clipboard'

function readQuickActionPref(): QuickComposerAction {
  try {
    return window.localStorage.getItem(QUICK_ACTION_KEY) === 'clipboard' ? 'clipboard' : 'send'
  } catch {
    return 'send'
  }
}
export const DESKTOP_ENABLED_KEY = 'claude-zh-desktop-enabled'
export const GRAB_MODE_LAST_KEY = 'claude-zh-desktop-grab-mode-last'

function initialScreenOpen(): boolean {
  const saved = readStringPref(SCREEN_OPEN_KEY)
  if (saved === '1' || saved === 'true') return true
  if (saved === '0' || saved === 'false') return false
  return initialChannel() === 'desktop'
}
const GRAB_MODES: DesktopGrabMode[] = ['off', 'hybrid', 'a11y', 'auto-copy', 'ocr', 'sse', 'vision', 'rapid+llm', 'rapid']
const TYPE_SPEEDS: DesktopTypeSpeed[] = ['slow', 'natural', 'fast']
const SEND_MODES: DesktopSendMode[] = ['bg-x99', 'wsl-type', 'clipboard']
const EMPTY_LIVE_OCR: DesktopLiveOcrState = {
  width: 1600,
  height: 900,
  engine: '',
  elapsedMs: 0,
  pending: 0,
  error: null,
  items: [],
}
const EMPTY_META: DesktopX99Meta = {
  mode: null,
  folder: null,
  model: null,
  permissionMode: null,
  account: null,
  sidebar: { pinned: [], recents: [] },
  checkedAt: null,
}
let liveOcrInFlight = false
let lastQuickToggleAt = 0
let bridgeStatusFailures = 0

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

function initialTypeSpeed(): DesktopTypeSpeed {
  try {
    const saved = localStorage.getItem(TYPE_SPEED_KEY)
    return (TYPE_SPEEDS as string[]).includes(saved || '') ? (saved as DesktopTypeSpeed) : 'slow'
  } catch {
    return 'slow'
  }
}

function initialSendMode(): DesktopSendMode {
  try {
    const saved = localStorage.getItem(SEND_MODE_KEY)
    return (SEND_MODES as string[]).includes(saved || '') ? (saved as DesktopSendMode) : 'clipboard'
  } catch {
    return 'clipboard'
  }
}

function initialA11yEnabled(): boolean {
  try {
    return localStorage.getItem(A11Y_ENABLED_KEY) === '1'
  } catch {
    return false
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
  screenPoppedOut: boolean
  screenTopmost: boolean
  quickComposerOpen: boolean
  quickComposerSource: QuickComposerSource
  quickComposerTargetHwnd: string | null
  quickComposerTargetTitle: string
  quickComposerAction: QuickComposerAction
  wslgNativeActive: boolean
  quickComposerHotkey: string
  quickComposerHotkeyRegistered: boolean | null
  screenScale: DesktopScreenScale
  vncNonce: number
  grabMode: DesktopGrabMode
  typeSpeed: DesktopTypeSpeed
  sendMode: DesktopSendMode
  a11yEnabled: boolean
  a11yBusy: boolean
  meta: DesktopX99Meta
  metaLoading: boolean
  modeSwitching: boolean
  liveOcr: DesktopLiveOcrState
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
  renameSession: (uuid: string, newTitle: string) => Promise<boolean>
  deleteSession: (uuid: string) => Promise<boolean>
  setA11yEnabled: (enabled: boolean) => Promise<void>
  refreshMeta: (force?: boolean) => Promise<void>
  setDesktopMode: (mode: DesktopClaudeMode) => Promise<void>
  openSession: (uuid: string) => Promise<void>
  loadMessages: (uuid: string, opts?: { force?: boolean; title?: string; nameZh?: string }) => Promise<void>
  reloadMessages: (force?: boolean) => Promise<void>
  newChat: () => Promise<void>
  sendMessage: (text: string) => Promise<boolean>
  sendNativeMessage: (text: string, opts?: { action?: QuickComposerAction; targetHwnd?: string | null; silent?: boolean }) => Promise<boolean>
  clearSendError: () => void
  setScreenOpen: (open: boolean) => void
  setScreenExpanded: (expanded: boolean) => void
  setScreenPoppedOut: (open: boolean) => void
  setScreenTopmost: (topmost: boolean) => void
  setQuickComposerOpen: (open: boolean) => void
  setQuickComposerSource: (source: QuickComposerSource) => void
  setQuickComposerTarget: (target: { source: QuickComposerSource; targetHwnd?: string | null; targetTitle?: string }) => void
  setQuickComposerAction: (action: QuickComposerAction) => void
  setWslgNativeActive: (active: boolean) => void
  toggleQuickComposer: () => void
  setQuickComposerHotkey: (hotkey: string) => string
  setQuickComposerHotkeyStatus: (hotkey: string, registered: boolean | null) => void
  setScreenScale: (scale: DesktopScreenScale) => void
  setGrabMode: (mode: DesktopGrabMode) => Promise<void>
  setTypeSpeed: (speed: DesktopTypeSpeed) => void
  setSendMode: (mode: DesktopSendMode) => void
  pollLiveOcr: (frame?: { dataUrl: string; width: number; height: number }) => Promise<void>
  clearLiveOcr: () => void
  setLiveOcrError: (error: string | null) => void
  grabReply: () => Promise<void>
  translateAllMessages: () => Promise<void>
  retranslateMessage: (message: DesktopMessage) => Promise<void>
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

  let grabModeSyncInflight: Promise<void> | null = null
  let grabModeSyncedAt = 0
  let a11yModeSyncInflight: Promise<void> | null = null
  let a11yModeSyncedAt = 0
  const LEGACY_MODE_SYNC_DEDUP_MS = 30_000

  function syncGrabModeFromLegacy(force = false): Promise<void> {
    if (grabModeSyncInflight) return grabModeSyncInflight
    if (!force && Date.now() - grabModeSyncedAt < LEGACY_MODE_SYNC_DEDUP_MS) return Promise.resolve()
    grabModeSyncInflight = (async () => {
      try {
        const data = await desktopRequest<{ ok?: boolean; mode?: string; replyMode?: string }>(
          '/api/desktop/action/reply-mode',
          undefined,
          10_000,
        )
        const mode = data?.mode || data?.replyMode
        if (!isGrabMode(mode)) return
        grabModeSyncedAt = Date.now()
        set({ grabMode: mode })
        try {
          localStorage.setItem('claude-zh-desktop-grab-mode', mode)
        } catch {
          // ignore persistence failures
        }
      } catch {
        // keep the locally persisted selection when the legacy query fails
      } finally {
        grabModeSyncInflight = null
      }
    })()
    return grabModeSyncInflight
  }

  function syncA11yModeFromLegacy(force = false): Promise<void> {
    if (a11yModeSyncInflight) return a11yModeSyncInflight
    if (!force && Date.now() - a11yModeSyncedAt < LEGACY_MODE_SYNC_DEDUP_MS) return Promise.resolve()
    a11yModeSyncInflight = (async () => {
      try {
        const data = await desktopRequest<{ ok?: boolean; enabled?: boolean }>(
          '/api/desktop/action/a11y-mode',
          undefined,
          10_000,
        )
        if (typeof data?.enabled !== 'boolean') return
        a11yModeSyncedAt = Date.now()
        set({ a11yEnabled: data.enabled })
        try {
          localStorage.setItem(A11Y_ENABLED_KEY, data.enabled ? '1' : '0')
        } catch {
          // ignore persistence failures
        }
      } catch {
        // keep locally persisted toggle on transient error
      } finally {
        a11yModeSyncInflight = null
      }
    })()
    return a11yModeSyncInflight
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

  function mergeMeta(patch: Partial<DesktopX99Meta> | null | undefined, authoritative = false) {
    if (!patch || typeof patch !== 'object') return
    set((state) => {
      const next: DesktopX99Meta = { ...state.meta }
      if (patch.mode === 'chat' || patch.mode === 'code') next.mode = patch.mode
      else if (authoritative && patch.mode === null) next.mode = null
      for (const key of ['folder', 'model', 'permissionMode', 'account'] as const) {
        if (key in patch) {
          const val = patch[key]
          if (typeof val === 'string' && val.trim()) next[key] = val.trim()
          else if (authoritative && val === null) next[key] = null
        }
      }
      if (patch.sidebar && typeof patch.sidebar === 'object') {
        const pinned = Array.isArray(patch.sidebar.pinned) ? patch.sidebar.pinned : []
        const recents = Array.isArray(patch.sidebar.recents) ? patch.sidebar.recents : []
        if (authoritative || pinned.length > 0 || recents.length > 0) {
          next.sidebar = { pinned, recents }
        }
      }
      if (typeof patch.checkedAt === 'number') next.checkedAt = patch.checkedAt
      return { meta: next }
    })
  }

  function applyMessagesPayload(
    uuid: string,
    data: {
      messages?: DesktopMessage[]
      name?: string
      nameZh?: string
      message_count?: number
      updated_at?: string | null
      folder?: string | null
      model?: string | null
      permissionMode?: string | null
      account?: string | null
      sidebar?: { pinned: string[]; recents: string[] }
    },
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
    mergeMeta({
      folder: data.folder,
      model: data.model,
      permissionMode: data.permissionMode,
      account: data.account,
      sidebar: data.sidebar,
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
    draft: readStringPref(DESKTOP_DRAFT_KEY) || '',
    sending: false,
    sendError: null,
    actionBusy: null,
    newChatBusy: false,
    screenOpen: initialScreenOpen(),
    screenExpanded: false,
    screenPoppedOut: false,
    screenTopmost: false,
    quickComposerOpen: false,
    quickComposerSource: 'default',
    quickComposerTargetHwnd: null,
    quickComposerTargetTitle: '',
    quickComposerAction: readQuickActionPref(),
    wslgNativeActive: false,
    quickComposerHotkey: readQuickHotkeyPref(),
    quickComposerHotkeyRegistered: null,
    screenScale: initialScale(),
    vncNonce: Date.now(),
    grabMode: initialGrabMode(),
    typeSpeed: initialTypeSpeed(),
    sendMode: initialSendMode(),
    a11yEnabled: initialA11yEnabled(),
    a11yBusy: false,
    meta: { ...EMPTY_META },
    metaLoading: false,
    modeSwitching: false,
    liveOcr: { ...EMPTY_LIVE_OCR },
    translatingAll: false,
    translateProgress: '',

    setChannel: (channel) => {
      try {
        localStorage.setItem(CHANNEL_KEY, channel)
      } catch {
        // ignore persistence failures
      }
      set((state) => ({
        channel,
        // Preserve an explicit user screen visibility preference; only auto-open :99 on first desktop visit.
        screenOpen: channel === 'desktop' && readStringPref(SCREEN_OPEN_KEY) === null ? true : state.screenOpen,
      }))
    },

    setDraft: (draft) => {
      writeStringPref(DESKTOP_DRAFT_KEY, draft || null)
      set({ draft })
    },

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
          const wasMissingVnc = !get().bridge.vncOk
          set((state) => ({
            desktopStatus: data.status || state.desktopStatus,
            bridge: { ...state.bridge, ready: true, checked: true, error: null },
            eventState: 'open',
          }))
          if (wasMissingVnc) {
            void get().refreshBridgeStatus()
          }
          if (typeof data.a11yEnabled === 'boolean') {
            set({ a11yEnabled: data.a11yEnabled })
            try {
              localStorage.setItem(A11Y_ENABLED_KEY, data.a11yEnabled ? '1' : '0')
            } catch {
              // ignore
            }
          }
          // Hydrate unset local defaults from legacy config.json uiState without overriding explicit user choices.
          if (data.uiState && typeof data.uiState === 'object') {
            const ui = data.uiState as Record<string, unknown>
            if (readStringPref(SEND_MODE_KEY) === null && typeof ui.mode === 'string' && (SEND_MODES as string[]).includes(ui.mode)) {
              const mode = ui.mode as DesktopSendMode
              set({ sendMode: mode })
              writeStringPref(SEND_MODE_KEY, mode)
            }
            if (readStringPref(TYPE_SPEED_KEY) === null && typeof ui.speed === 'string' && (TYPE_SPEEDS as string[]).includes(ui.speed)) {
              const speed = ui.speed as DesktopTypeSpeed
              set({ typeSpeed: speed })
              writeStringPref(TYPE_SPEED_KEY, speed)
            }
            if (readStringPref(SCALE_KEY) === null && (ui.vncScaleMode === 'actual' || ui.vncScaleMode === 'scale' || ui.vncScaleMode === 'fit')) {
              const scale: DesktopScreenScale = ui.vncScaleMode === 'actual' ? 'actual' : 'fit'
              set({ screenScale: scale })
              writeStringPref(SCALE_KEY, scale)
            }
          }
          const state = get()
          if (!state.sessionsLoading && !state.sessionsLoaded) {
            void state.refreshSessions({ local: true, silent: true })
          }
          void syncGrabModeFromLegacy()
          void syncA11yModeFromLegacy()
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
          const state = get()
          if (state.desktopStatus?.state === 'switching') {
            set({
              desktopStatus: {
                state: data?.ok ? 'connected' : 'error',
                detail: data?.ok ? '已同步 :99 会话窗口' : data?.error || '切换 :99 窗口失败',
                ts: Date.now(),
              },
            })
          }
          if (!data?.ok || !data?.uuid) return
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
          folder?: string | null
          model?: string | null
          permissionMode?: string | null
          account?: string | null
          sidebar?: { pinned: string[]; recents: string[] }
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
        mergeMeta({
          folder: data.folder,
          model: data.model,
          permissionMode: data.permissionMode,
          account: data.account,
          sidebar: data.sidebar,
        })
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

      es.addEventListener('a11y_mode', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as { enabled?: boolean }
          if (typeof data?.enabled === 'boolean') {
            set({ a11yEnabled: data.enabled })
            try {
              localStorage.setItem(A11Y_ENABLED_KEY, data.enabled ? '1' : '0')
            } catch {
              // ignore
            }
          }
        } catch {
          // ignore malformed event
        }
      })

      es.addEventListener('x99_meta_updated', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as DesktopX99Meta
          if (data && typeof data === 'object') mergeMeta(data, true)
        } catch {
          // ignore malformed metadata event
        }
      })

      es.addEventListener('session_renamed', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as {
            ok?: boolean
            uuid?: string
            oldTitle?: string
            title?: string
            nameZh?: string
          }
          if (!data?.ok || !data.title) return
          const targetUuid = data.uuid
          const oldTitle = data.oldTitle
          set((state) => ({
            sessions: state.sessions.map((item) => {
              const hit = (targetUuid && item.uuid === targetUuid) || (oldTitle && item.name === oldTitle)
              if (!hit) return item
              return { ...item, name: data.title || item.name, nameZh: data.nameZh || undefined }
            }),
            ...(state.activeUuid && state.activeUuid === targetUuid
              ? { activeTitle: data.title, activeNameZh: data.nameZh || '' }
              : {}),
          }))
        } catch {
          // ignore malformed rename event
        }
      })

      es.addEventListener('session_deleted', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as { ok?: boolean; uuid?: string; title?: string }
          if (!data?.ok) return
          set((state) => {
            const removedActive = Boolean(data.uuid && state.activeUuid === data.uuid)
            return {
              sessions: state.sessions.filter(
                (item) => !(data.uuid && item.uuid === data.uuid) && !(data.title && item.name === data.title),
              ),
              ...(removedActive
                ? { activeUuid: null, activeTitle: '', activeNameZh: '', messages: [], messagesError: null }
                : {}),
            }
          })
        } catch {
          // ignore malformed delete event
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
        const prev = get().bridge
        const data = await desktopRequest<DesktopBridgeStatus>('/api/desktop/status', undefined, 10_000)
        bridgeStatusFailures = 0
        const next: DesktopBridgeStatus = { ...emptyBridge, ...data, starting: false, checked: true, error: null }
        const recoveredVnc = next.ready && next.vncOk && !(prev.ready && prev.vncOk)
        set({
          bridge: next,
          ...(next.ready ? { online: true } : {}),
          ...(recoveredVnc ? { vncNonce: Date.now() } : {}),
        })
        if (next.ready && (!prev.ready || get().eventState === 'error' || get().eventState === 'closed')) {
          if (get().eventState === 'error') get().disconnectEvents()
          get().connectEvents()
        }
        return next
      } catch (error) {
        bridgeStatusFailures += 1
        const message = error instanceof Error ? error.message : '无法读取桌面桥状态'
        const prev = get().bridge
        // Keep the previous ready state on a single transient timeout so the whole desktop UI does not flicker offline.
        if (prev.ready && bridgeStatusFailures < 2) {
          const next: DesktopBridgeStatus = { ...prev, checked: true, error: message }
          set({ bridge: next })
          return next
        }
        const next: DesktopBridgeStatus = {
          ...emptyBridge,
          checked: true,
          error: message,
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
        if (data.ready) bridgeStatusFailures = 0
        const next: DesktopBridgeStatus = {
          ...emptyBridge,
          ...data,
          starting: false,
          checked: true,
          error: data.ready ? null : '桌面桥启动超时，请确认 WSL 与旧版服务可用',
        }
        set({ bridge: next, online: Boolean(data.ready) })
        if (data.ready) {
          await syncA11yModeFromLegacy()
          await get().refreshSessions({ local: true })
          if (get().a11yEnabled) void get().refreshMeta(false)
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
        if (get().a11yEnabled) void get().refreshMeta(false)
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
      if (!get().a11yEnabled) return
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

    renameSession: async (uuid, newTitle) => {
      const target = findSession(uuid)
      const trimmed = newTitle.trim()
      if (!target || !trimmed) return false
      if (!get().a11yEnabled) {
        toast.info('AT-SPI 已关闭，请先开启后再重命名 :99 会话')
        return false
      }
      try {
        const data = await desktopRequest<{
          ok?: boolean
          error?: string
          title?: string
          nameZh?: string
        }>(
          '/api/desktop/action/x99-rename',
          { method: 'POST', body: JSON.stringify({ uuid, title: target.name || '', newTitle: trimmed }) },
          35_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || '重命名 :99 会话失败')
        const nextTitle = data.title || trimmed
        const nextZh = data.nameZh || ''
        updateSessionSummary(uuid, { name: nextTitle, nameZh: nextZh || undefined })
        if (get().activeUuid === uuid) set({ activeTitle: nextTitle, activeNameZh: nextZh })
        toast.success('已重命名 :99 会话')
        window.setTimeout(() => void get().refreshSessions({ force: true, silent: true }), 900)
        return true
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '重命名 :99 会话失败')
        return false
      }
    },

    deleteSession: async (uuid) => {
      const target = findSession(uuid)
      if (!target) return false
      if (!get().a11yEnabled) {
        toast.info('AT-SPI 已关闭，请先开启后再删除 :99 会话')
        return false
      }
      try {
        const data = await desktopRequest<{ ok?: boolean; error?: string }>(
          '/api/desktop/action/x99-delete',
          { method: 'POST', body: JSON.stringify({ uuid, title: target.name || '' }) },
          35_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || '删除 :99 会话失败')
        set((state) => ({
          sessions: state.sessions.filter((item) => item.uuid !== uuid),
          ...(state.activeUuid === uuid
            ? { activeUuid: null, activeTitle: '', activeNameZh: '', messages: [], messagesError: null }
            : {}),
        }))
        toast.success('已删除 :99 会话')
        window.setTimeout(() => void get().refreshSessions({ force: true, silent: true }), 900)
        return true
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '删除 :99 会话失败')
        return false
      }
    },

    setA11yEnabled: async (enabled) => {
      if (get().a11yBusy) return
      const previous = get().a11yEnabled
      set({ a11yBusy: true, a11yEnabled: enabled })
      try {
        localStorage.setItem(A11Y_ENABLED_KEY, enabled ? '1' : '0')
      } catch {
        // ignore
      }
      toast.message(
        enabled
          ? '正在恢复 --force-renderer-accessibility 并重启 :99 Claude…'
          : '正在去掉 --force-renderer-accessibility 并重启 :99 Claude…',
      )
      try {
        const data = await desktopRequest<{
          ok?: boolean
          enabled?: boolean
          restarted?: boolean
          flagPresent?: boolean | null
          restartError?: string | null
          error?: string
        }>(
          '/api/desktop/action/a11y-mode',
          { method: 'POST', body: JSON.stringify({ enabled }) },
          45_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || '切换 AT-SPI 状态失败')
        set({ a11yEnabled: Boolean(data.enabled) })
        if (data.restartError) {
          toast.error(`AT-SPI 开关已更新，但重启 :99 Claude 失败：${data.restartError}`)
        } else if (data.enabled) {
          toast.success(data.restarted ? '已恢复参数并重启 :99 Claude' : '已开启 AT-SPI 无障碍直读')
          window.setTimeout(() => {
            void get().refreshMeta(true)
            void get().refreshSessions({ force: true, silent: true })
          }, data.restarted ? 2500 : 100)
        } else {
          stopDesktopReplyWatch()
          mergeMeta({ mode: null }, true)
          toast.success(data.restarted ? '已去掉参数并重启 :99 Claude' : '已关闭 AT-SPI 直读')
        }
      } catch (error) {
        set({ a11yEnabled: previous })
        try {
          localStorage.setItem(A11Y_ENABLED_KEY, previous ? '1' : '0')
        } catch {
          // ignore
        }
        toast.error(error instanceof Error ? error.message : '切换 AT-SPI 状态失败')
      } finally {
        set({ a11yBusy: false })
      }
    },

    refreshMeta: async (force = false) => {
      if (!get().a11yEnabled) return
      if (get().metaLoading && !force) return
      set({ metaLoading: true })
      try {
        const data = await desktopRequest<DesktopX99Meta>(
          `/api/desktop/action/x99-meta${force ? '?refresh=1' : ''}`,
          undefined,
          20_000,
        )
        if (data && data.ok !== false) {
          if (typeof data.a11yEnabled === 'boolean') set({ a11yEnabled: data.a11yEnabled })
          mergeMeta(data, true)
        }
      } catch {
        // Keep last verified metadata; never fabricate folder/model/mode on transient errors.
      } finally {
        set({ metaLoading: false })
      }
    },

    setDesktopMode: async (mode) => {
      if (mode !== 'chat' && mode !== 'code') return
      if (!get().a11yEnabled) {
        toast.info('AT-SPI 已关闭，请先在翻译菜单开启后再切换模式')
        return
      }
      if (get().modeSwitching || !get().bridge.ready) return
      set({ modeSwitching: true })
      try {
        const data = await desktopRequest<{
          ok?: boolean
          error?: string
          mode?: DesktopClaudeMode
          meta?: DesktopX99Meta
        }>(
          '/api/desktop/action/x99-mode',
          { method: 'POST', body: JSON.stringify({ mode }) },
          25_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || '切换 :99 模式失败')
        if (data.meta && typeof data.meta === 'object') {
          mergeMeta(data.meta, true)
        } else if (data.mode === 'chat' || data.mode === 'code') {
          mergeMeta({ mode: data.mode })
        }
        toast.success(`已切到 ${mode === 'code' ? 'Code' : 'Chat'} 模式`)
        window.setTimeout(() => {
          void get().refreshSessions({ local: true, silent: true })
        }, 700)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '切换 :99 模式失败')
      } finally {
        set({ modeSwitching: false })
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
      void get().refreshMeta(force)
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
          void get().refreshMeta(true)
        }, 900)
      } catch (error) {
        const message = error instanceof Error ? error.message : '新建桌面对话失败'
        toast.error(message)
      } finally {
        set({ newChatBusy: false })
      }
    },

    setTypeSpeed: (speed) => {
      if (!(TYPE_SPEEDS as string[]).includes(speed)) return
      try {
        localStorage.setItem(TYPE_SPEED_KEY, speed)
      } catch {
        // ignore persistence failures
      }
      set({ typeSpeed: speed })
    },

    setSendMode: (mode) => {
      if (!(SEND_MODES as string[]).includes(mode)) return
      try {
        localStorage.setItem(SEND_MODE_KEY, mode)
      } catch {
        // ignore persistence failures
      }
      set({ sendMode: mode })
    },

    sendMessage: async (text) => {
      const content = text.trim()
      if (!content || get().sending) return false
      const { sendMode, typeSpeed } = get()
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
      writeStringPref(DESKTOP_DRAFT_KEY, null)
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
            body: JSON.stringify({
              text: content,
              mode: sendMode,
              speed: typeSpeed,
              autoSend: sendMode !== 'clipboard',
              autoCopy: sendMode !== 'clipboard',
            }),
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
        if (sendMode === 'clipboard') {
          toast.success('美式英文已复制到剪贴板，请到 :99 粘贴并发送')
          return true
        }
        // Discover newly created :99 sessions / updated titles, then poll AT-SPI history until the reply arrives.
        window.setTimeout(() => {
          void get().refreshSessions({ force: true, silent: true })
        }, 1500)
        startDesktopReplyWatch(previousAssistantCount)
        return true
      } catch (error) {
        const message = error instanceof Error ? error.message : '发送到 :99 失败'
        set((state) => {
          const restoredDraft = state.draft ? state.draft : content
          writeStringPref(DESKTOP_DRAFT_KEY, restoredDraft || null)
          return {
            sending: false,
            sendError: message,
            draft: restoredDraft,
            messages: state.messages.filter((item) => !(item.id === localId && item._pending)),
          }
        })
        return false
      }
    },

    clearSendError: () => set({ sendError: null }),

    setScreenOpen: (open) => {
      writeBoolPref(SCREEN_OPEN_KEY, open)
      set({ screenOpen: open, screenExpanded: open ? get().screenExpanded : false })
    },

    setScreenExpanded: (expanded) => set({ screenExpanded: expanded }),

    setScreenPoppedOut: (open) =>
      set((state) => ({
        screenPoppedOut: open,
        screenExpanded: open ? false : state.screenExpanded,
      })),

    sendNativeMessage: async (text, opts) => {
      const content = text.trim()
      if (!content || get().sending) return false
      const { typeSpeed } = get()
      const action: QuickComposerAction = opts?.action || get().quickComposerAction
      const targetHwnd = opts?.targetHwnd ?? get().quickComposerTargetHwnd
      const isClipboard = action === 'clipboard'
      writeStringPref(DESKTOP_DRAFT_KEY, null)
      set({ draft: '', sending: true, sendError: null })
      try {
        const data = await desktopRequest<{ ok?: boolean; error?: string; enText?: string }>(
          '/api/desktop/send',
          {
            method: 'POST',
            body: JSON.stringify({
              text: content,
              mode: isClipboard ? 'clipboard' : 'wsl-type',
              target: 'wslg',
              targetHwnd: isClipboard ? '' : targetHwnd || '',
              speed: typeSpeed,
              autoSend: !isClipboard,
              autoCopy: false,
            }),
          },
          180_000,
        )
        if (!data || data.ok === false) {
          throw new Error(data?.error || (isClipboard ? '翻译并复制英文失败' : '输入到 WSLg 窗口失败'))
        }
        set({ sending: false })
        return true
      } catch (error) {
        const message = error instanceof Error ? error.message : (isClipboard ? '翻译并复制英文失败' : '输入到 WSLg 窗口失败')
        writeStringPref(DESKTOP_DRAFT_KEY, content)
        set({ sending: false, sendError: message, draft: content })
        if (!opts?.silent) toast.error(message)
        return false
      }
    },

    setScreenTopmost: (topmost) => set({ screenTopmost: topmost }),

    setQuickComposerOpen: (open) => set({ quickComposerOpen: open }),

    setQuickComposerSource: (source) => set({ quickComposerSource: source }),

    setQuickComposerTarget: ({ source, targetHwnd = null, targetTitle = '' }) =>
      set({ quickComposerSource: source, quickComposerTargetHwnd: targetHwnd, quickComposerTargetTitle: targetTitle }),

    setQuickComposerAction: (action) => {
      try {
        window.localStorage.setItem(QUICK_ACTION_KEY, action)
      } catch {
        /* ignore */
      }
      set({ quickComposerAction: action })
    },

    setWslgNativeActive: (active) => set({ wslgNativeActive: active }),

    toggleQuickComposer: () => {
      const now = Date.now()
      if (now - lastQuickToggleAt < 220) return
      lastQuickToggleAt = now
      set((state) => ({ quickComposerOpen: !state.quickComposerOpen }))
    },

    setQuickComposerHotkey: (hotkey) => {
      const canonical = writeQuickHotkeyPref(hotkey)
      set({ quickComposerHotkey: canonical, quickComposerHotkeyRegistered: null })
      const wv = (window as unknown as { chrome?: { webview?: { postMessage?: (msg: unknown) => void } } }).chrome?.webview
      wv?.postMessage?.({ type: 'set-quick-hotkey', hotkey: canonical })
      return canonical
    },

    setQuickComposerHotkeyStatus: (hotkey, registered) => {
      const canonical = writeQuickHotkeyPref(hotkey)
      set({ quickComposerHotkey: canonical, quickComposerHotkeyRegistered: registered })
    },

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
      set((state) => ({
        grabMode: mode,
        ...(mode === 'ocr' ? { screenOpen: true } : {}),
        ...(mode !== 'ocr' ? { liveOcr: { ...EMPTY_LIVE_OCR } } : { liveOcr: state.liveOcr }),
      }))
      if (mode !== 'off') {
        writeStringPref(GRAB_MODE_LAST_KEY, mode)
      }
      if (mode === 'ocr') {
        writeBoolPref(SCREEN_OPEN_KEY, true)
      }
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

    pollLiveOcr: async (frame) => {
      if (liveOcrInFlight) return
      liveOcrInFlight = true
      try {
        if (!frame?.dataUrl) {
          set((state) => ({
            liveOcr: { ...state.liveOcr, error: '画面未返回 canvas 帧，请点击重连 VNC' },
          }))
          return
        }
        const data = await desktopRequest<{
          ok?: boolean
          error?: string
          width?: number
          height?: number
          engine?: string
          elapsedMs?: number
          pending?: number
          unchanged?: boolean
          items?: DesktopLiveOcrItem[]
        }>(
          '/api/desktop/action/live-ocr',
          {
            method: 'POST',
            body: JSON.stringify({ dataUrl: frame.dataUrl, width: frame.width, height: frame.height }),
          },
          25_000,
        )
        if (get().grabMode !== 'ocr') return
        if (!data || data.ok === false) {
          set((state) => ({
            liveOcr: {
              ...state.liveOcr,
              error: data?.error || '实时译屏暂不可用',
            },
          }))
          return
        }
        const prev = get().liveOcr
        const nextPending = typeof data.pending === 'number' ? data.pending : 0
        if (
          data.unchanged === true &&
          nextPending === 0 &&
          prev.error === null &&
          prev.pending === 0 &&
          prev.items.length > 0
        ) {
          // Keep existing overlay array reference intact to avoid idle DOM churn/flicker.
          return
        }
        const nextItems = Array.isArray(data.items) ? data.items : []
        const nextWidth = typeof data.width === 'number' && data.width > 0 ? data.width : frame.width || 1600
        const nextHeight = typeof data.height === 'number' && data.height > 0 ? data.height : frame.height || 900
        const nextEngine = typeof data.engine === 'string' ? data.engine : 'ppocrv6'
        const itemsIdentical =
          prev.items.length === nextItems.length &&
          prev.items.every((a, i) => {
            const b = nextItems[i]
            return (
              b &&
              a.id === b.id &&
              a.zh === b.zh &&
              a.x0 === b.x0 &&
              a.y0 === b.y0 &&
              a.x1 === b.x1 &&
              a.y1 === b.y1 &&
              (a.lineCount || 1) === (b.lineCount || 1) &&
              Boolean(a.hasBullet) === Boolean(b.hasBullet) &&
              Boolean(a.isBody) === Boolean(b.isBody) &&
              Boolean(a.isHeading) === Boolean(b.isHeading) &&
              (a.colRightEdge || 0) === (b.colRightEdge || 0) &&
              (a.lineRects?.length || 0) === (b.lineRects?.length || 0) &&
              Boolean(a.lineRects?.[0]?.patch) === Boolean(b.lineRects?.[0]?.patch) &&
              (a.bg || '') === (b.bg || '') &&
              (a.fg || '') === (b.fg || '')
            )
          })
        if (
          itemsIdentical &&
          prev.error === null &&
          prev.pending === nextPending &&
          prev.width === nextWidth &&
          prev.height === nextHeight &&
          prev.engine === nextEngine
        ) {
          return
        }
        set({
          liveOcr: {
            width: nextWidth,
            height: nextHeight,
            engine: nextEngine,
            elapsedMs: typeof data.elapsedMs === 'number' ? data.elapsedMs : 0,
            pending: nextPending,
            error: null,
            items: itemsIdentical ? prev.items : nextItems,
          },
        })
      } catch (error) {
        if (get().grabMode !== 'ocr') return
        set((state) => ({
          liveOcr: {
            ...state.liveOcr,
            error: error instanceof Error ? error.message : '实时译屏请求失败',
          },
        }))
      } finally {
        liveOcrInFlight = false
      }
    },

    clearLiveOcr: () => {
      set({ liveOcr: { ...EMPTY_LIVE_OCR } })
    },

    setLiveOcrError: (error) => {
      set((state) => ({ liveOcr: { ...state.liveOcr, error } }))
    },

    grabReply: async () => {
      const mode = get().grabMode
      if (get().actionBusy) return
      if (mode === 'hybrid') {
        set({ actionBusy: 'reload-messages' })
        try {
          if (get().activeUuid) {
            await get().reloadMessages(true)
            toast.success('已同步当前会话最新回复')
            return
          }
          const data = await desktopRequest<{ ok?: boolean; error?: string }>(
            '/api/desktop/action/auto-copy-now',
            { method: 'POST', body: '{}' },
            30_000,
          )
          if (data?.ok) {
            toast.success('已触发拟人点拷，完成后会同步最新回复')
            return
          }
          throw new Error(data?.error || '未找到可抓取内容')
        } catch (firstErr) {
          try {
            const copyData = await desktopRequest<{ ok?: boolean; error?: string }>(
              '/api/desktop/action/auto-copy-now',
              { method: 'POST', body: '{}' },
              30_000,
            )
            if (copyData?.ok) {
              toast.success('直读未命中，已切为拟人点拷同步')
              return
            }
          } catch {
            // Fall through to OCR below.
          }
          try {
            set({ actionBusy: 'ocr-read' })
            const ocrData = await desktopRequest<{ ok?: boolean; error?: string; chars?: number; engine?: string }>(
              '/api/desktop/action/ocr-read?engine=rapid%2Bllm',
              { method: 'POST', body: '{}' },
              300_000,
            )
            if (!ocrData || ocrData.ok === false) throw firstErr
            toast.success(`已通过 OCR 兜底抓取：${ocrData.chars || 0} 字符`)
            window.setTimeout(() => {
              void get().refreshSessions({ local: true, silent: true })
            }, 900)
          } catch (fallbackErr) {
            toast.error(fallbackErr instanceof Error ? fallbackErr.message : '抓取失败')
          }
        } finally {
          set({ actionBusy: null })
        }
        return
      }
      if (mode === 'off' || mode === 'sse' || mode === 'a11y') {
        set({ actionBusy: 'reload-messages' })
        toast.message('正在从 :99 直接读取当前会话最新消息…')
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
          toast.success('已触发拟人点拷，完成后会同步最新回复')
        } catch (error) {
          toast.error(error instanceof Error ? error.message : '触发自动复制失败')
        } finally {
          set({ actionBusy: null })
        }
        return
      }
      const ocrEngine = mode === 'ocr' ? 'rapid+llm' : mode
      set({ actionBusy: 'ocr-read' })
      toast.message(ocrEngine === 'vision' ? '正在静默读屏并用视觉模型还原回复…' : '正在读屏并抓取最新回复，可能需要几十秒…')
      try {
        const data = await desktopRequest<{ ok?: boolean; error?: string; chars?: number; engine?: string }>(
          `/api/desktop/action/ocr-read?engine=${encodeURIComponent(ocrEngine)}`,
          { method: 'POST', body: '{}' },
          300_000,
        )
        if (!data || data.ok === false) throw new Error(data?.error || '抓取回复失败')
        toast.success(`已抓取回复：${data.chars || 0} 字符（${data.engine || ocrEngine}）`)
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

    retranslateMessage: async (target) => {
      const raw = String(target.rawEn || target.enText || '').trim()
      if (!raw) {
        toast.info('当前回复没有可重译的英文原文')
        return
      }
      const data = await desktopRequest<{ ok?: boolean; error?: string; blocks?: DesktopBlock[] }>(
        '/api/desktop/action/translate-blocks',
        { method: 'POST', body: JSON.stringify({ text: raw }) },
        120_000,
      )
      if (!data || data.ok === false || !Array.isArray(data.blocks)) {
        const err = data?.error || '重译失败'
        toast.error(err)
        throw new Error(err)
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
      toast.success('已重新翻译')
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