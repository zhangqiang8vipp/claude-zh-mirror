import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState, type TouchEvent, type WheelEvent } from 'react'
import { ArrowDown, CircleAlert, LoaderCircle, RefreshCw, Sparkles } from 'lucide-react'
import { Group, Panel, Separator, useDefaultLayout } from 'react-resizable-panels'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Toaster } from 'sonner'
import { useWorkbench } from './store/useWorkbench'
import { useDesktop } from './store/useDesktop'
import { Sidebar } from './components/Sidebar'
import { TopBar } from './components/TopBar'
import { DesktopChatPane, DesktopRuntimeBridge, DesktopScreenPane } from './components/DesktopWorkspace'
import { DesktopQuickComposer } from './components/desktop/DesktopQuickComposer'
import { ConfirmDialogHost } from './components/ui/ConfirmDialog'
import { TooltipProvider } from './components/ui/Tooltip'
import { MessageItem } from './components/MessageItem'
import { EmptyState } from './components/EmptyState'
import { Composer } from './components/Composer'
import { InspectorPanel } from './components/InspectorPanel'
import { api } from './lib/api'
import { applyTheme, cn } from './lib/utils'

const SettingsDialog = lazy(() => import('./components/SettingsDialog').then((module) => ({ default: module.SettingsDialog })))
const OnboardingDialog = lazy(() => import('./components/OnboardingDialog').then((module) => ({ default: module.OnboardingDialog })))
const SdkDialog = lazy(() => import('./components/SdkDialog').then((module) => ({ default: module.SdkDialog })))
const TerminalPanel = lazy(() => import('./components/TerminalPanel').then((module) => ({ default: module.TerminalPanel })))
const CommandPalette = lazy(() => import('./components/CommandPalette').then((module) => ({ default: module.CommandPalette })))

// While dragging a splitter, stop the VNC iframe from stealing pointer moves;
// otherwise the divider sticks as soon as the cursor crosses into :99.
function holdPanelPointer() {
  document.body.classList.add('is-resizing-panels')
  const release = () => {
    document.body.classList.remove('is-resizing-panels')
    window.removeEventListener('pointerup', release)
    window.removeEventListener('pointercancel', release)
    window.removeEventListener('blur', release)
  }
  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', release)
  window.addEventListener('blur', release)
}

function StandaloneScreenApp() {
  const theme = useWorkbench((state) => state.settings?.theme)

  return (
    <TooltipProvider delayDuration={320} skipDelayDuration={120}>
      <div className="standalone-screen-shell">
        <DesktopRuntimeBridge forceActive />
        <DesktopScreenPane standalone />
        <DesktopQuickComposer
          onSubmittedInStandalone={() => {
            window.setTimeout(() => {
              document.querySelector<HTMLIFrameElement>('.desktop-vnc-frame')?.focus()
            }, 60)
          }}
        />
        <Toaster
          position="top-center"
          theme={theme === 'dark' ? 'dark' : 'light'}
          closeButton
          visibleToasts={2}
          toastOptions={{
            className: 'claude-toast',
            style: {
              background: 'var(--surface)',
              color: 'var(--text)',
              border: '1px solid var(--border-strong)',
              boxShadow: 'var(--shadow-lg)',
              fontFamily: 'var(--font-sans)',
              fontSize: '12px',
            },
          }}
        />
      </div>
    </TooltipProvider>
  )
}

function StandaloneQuickComposerApp() {
  const settingsTheme = useWorkbench((state) => state.settings?.theme)
  const [hostTheme, setHostTheme] = useState<'light' | 'dark' | null>(() => {
    try {
      const cached = localStorage.getItem('claude-zh-v2-theme')
      if (cached === 'light' || cached === 'dark') return cached
    } catch {
      // ignore
    }
    return null
  })
  const activeTheme = hostTheme ?? settingsTheme ?? 'system'

  useEffect(() => {
    // Hydrate only theme settings; avoid full workbench bootstrap (sessions/models/newSession).
    let cancelled = false
    api
      .health(false)
      .then((health) => {
        if (cancelled) return
        useWorkbench.setState({ settings: health.settings })
        setHostTheme(null)
        applyTheme(health.settings.theme)
      })
      .catch(() => {
        // Keep cached or system theme when health is briefly unavailable.
      })
    const wv = (window as unknown as {
      chrome?: {
        webview?: {
          addEventListener?: (type: string, cb: (event: { data: unknown }) => void) => void
          removeEventListener?: (type: string, cb: (event: { data: unknown }) => void) => void
        }
      }
    }).chrome?.webview
    const onHostMessage = (event: { data: unknown }) => {
      const payload = event.data as { type?: string; theme?: string } | null
      if (payload?.type === 'host-theme' && (payload.theme === 'dark' || payload.theme === 'light')) {
        setHostTheme(payload.theme)
      }
    }
    wv?.addEventListener?.('message', onHostMessage)
    return () => {
      cancelled = true
      wv?.removeEventListener?.('message', onHostMessage)
    }
  }, [])

  useLayoutEffect(() => {
    const resolved =
      activeTheme === 'dark'
        ? true
        : activeTheme === 'light'
          ? false
          : typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
    document.documentElement.classList.toggle('dark', resolved)
    document.documentElement.dataset.theme = resolved ? 'dark' : 'light'
    document.documentElement.classList.add('is-quick-overlay')
    const wv = (window as unknown as { chrome?: { webview?: { postMessage?: (msg: unknown) => void } } }).chrome?.webview
    wv?.postMessage?.({ type: 'theme-changed', theme: resolved ? 'dark' : 'light' })
  }, [activeTheme])

  const toastTheme =
    activeTheme === 'dark'
      ? 'dark'
      : activeTheme === 'light'
        ? 'light'
        : typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'

  return (
    <TooltipProvider delayDuration={280} skipDelayDuration={100}>
      <div className="quick-overlay-root">
        <DesktopQuickComposer standalone />
        <Toaster
          position="top-center"
          theme={toastTheme}
          closeButton
          visibleToasts={1}
          toastOptions={{
            className: 'claude-toast',
            style: {
              background: 'var(--surface)',
              color: 'var(--text)',
              border: '1px solid var(--border-strong)',
              boxShadow: 'var(--shadow-lg)',
              fontFamily: 'var(--font-sans)',
              fontSize: '12px',
            },
          }}
        />
      </div>
    </TooltipProvider>
  )
}

export default function App() {
  const windowKind = useMemo(
    () => (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('window') || '' : ''),
    [],
  )
  if (windowKind === 'screen') {
    return <StandaloneScreenApp />
  }
  if (windowKind === 'quick-composer') {
    return <StandaloneQuickComposerApp />
  }
  return <WorkbenchApp />
}

function WorkbenchApp() {
  const booted = useWorkbench((state) => state.booted)
  const loading = useWorkbench((state) => state.loading)
  const bootError = useWorkbench((state) => state.bootError)
  const sidebarOpen = useWorkbench((state) => state.sidebarOpen)
  const theme = useWorkbench((state) => state.settings?.theme)
  const settings = useWorkbench((state) => state.settings)
  const health = useWorkbench((state) => state.health)
  const sessions = useWorkbench((state) => state.sessions)
  const bootstrap = useWorkbench((state) => state.bootstrap)
  const newSession = useWorkbench((state) => state.newSession)
  const setSettingsOpen = useWorkbench((state) => state.setSettingsOpen)
  const setOnboardingOpen = useWorkbench((state) => state.setOnboardingOpen)
  const setSidebarOpen = useWorkbench((state) => state.setSidebarOpen)
  const setCommandOpen = useWorkbench((state) => state.setCommandOpen)
  const inspectorOpen = useWorkbench((state) => state.inspectorOpen)
  const terminalOpen = useWorkbench((state) => state.terminalOpen)
  const setTerminalOpen = useWorkbench((state) => state.setTerminalOpen)
  const channel = useDesktop((state) => state.channel)
  const screenOpen = useDesktop((state) => state.screenOpen)
  const startedRef = useRef(false)
  const outerPanelIds = useMemo(
    () => (inspectorOpen ? ['main-column', 'inspector'] : ['main-column']),
    [inspectorOpen],
  )
  const stackPanelIds = useMemo(
    () => (terminalOpen ? ['workspace', 'terminal'] : ['workspace']),
    [terminalOpen],
  )
  const workspacePanelIds = useMemo(
    () => (screenOpen ? ['chat', 'desktop-screen'] : ['chat']),
    [screenOpen],
  )
  const outerLayout = useDefaultLayout({
    id: 'claude-zh-layout-outer',
    panelIds: outerPanelIds,
    storage: localStorage,
    onlySaveAfterUserInteractions: true,
  })
  const stackLayout = useDefaultLayout({
    id: 'claude-zh-layout-stack',
    panelIds: stackPanelIds,
    storage: localStorage,
    onlySaveAfterUserInteractions: true,
  })
  const workspaceLayout = useDefaultLayout({
    id: 'claude-zh-layout-workspace',
    panelIds: workspacePanelIds,
    storage: localStorage,
    onlySaveAfterUserInteractions: true,
  })

  useEffect(() => {
    if (startedRef.current) return
    startedRef.current = true
    void bootstrap()
  }, [bootstrap])

  const onboardingCheckedRef = useRef(false)
  useEffect(() => {
    if (!booted || onboardingCheckedRef.current) return
    onboardingCheckedRef.current = true
    if (
      settings?.onboardingDone === false &&
      sessions.length === 0 &&
      !health?.translation?.llmAvailable
    ) {
      setOnboardingOpen(true)
    }
  }, [booted, settings?.onboardingDone, sessions.length, health?.translation?.llmAvailable, setOnboardingOpen])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return
      const mod = event.ctrlKey || event.metaKey
      if (event.key === 'Escape' && !mod && !event.altKey) {
        const hasOverlay = Boolean(
          document.querySelector(
            '.modal-backdrop, .picker-shell, .slash-menu, .mention-menu, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
          ),
        )
        if (!hasOverlay) {
          const st = useWorkbench.getState()
          const sid = st.activeId || ''
          if (sid && st.suggestionBySession[sid]) {
            event.preventDefault()
            st.clearSuggestion(sid)
            return
          }
          if (channel === 'cli' && st.session?.status === 'running') {
            event.preventDefault()
            void st.cancelTurn()
            return
          }
        }
        return
      }
      if (!mod || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'k') {
        event.preventDefault()
        setCommandOpen(!useWorkbench.getState().commandOpen)
      } else if (event.shiftKey && key === 'g') {
        event.preventDefault()
        useWorkbench.getState().openGitPanelTab('changes')
      } else if (event.shiftKey && key === 'd') {
        event.preventDefault()
        const desk = useDesktop.getState()
        desk.setChannel(desk.channel === 'desktop' ? 'cli' : 'desktop')
      } else if (event.shiftKey && key === 's') {
        event.preventDefault()
        const st = useWorkbench.getState()
        st.setSdkOpen(!st.sdkOpen)
      } else if (event.shiftKey && key === 'e') {
        event.preventDefault()
        window.dispatchEvent(new CustomEvent('claude-zh:toggle-env'))
      } else if (event.shiftKey && key === 'l') {
        event.preventDefault()
        if (!useWorkbench.getState().sidebarOpen) setSidebarOpen(true)
        requestAnimationFrame(() => {
          const input = document.getElementById('sidebar-search-input') as HTMLInputElement | null
          input?.focus()
          input?.select()
        })
      } else if (!event.shiftKey && key === 'e') {
        event.preventDefault()
        const st = useWorkbench.getState()
        st.setInspectorOpen(!st.inspectorOpen)
      } else if (!event.shiftKey && key === 'n') {
        event.preventDefault()
        if (channel === 'desktop') void useDesktop.getState().newChat()
        else void newSession()
      } else if (!event.shiftKey && event.key === ',') {
        event.preventDefault()
        setSettingsOpen(true)
      } else if (!event.shiftKey && key === 'b') {
        event.preventDefault()
        setSidebarOpen(!useWorkbench.getState().sidebarOpen)
      } else if (!event.shiftKey && event.key === '`') {
        event.preventDefault()
        setTerminalOpen(!useWorkbench.getState().terminalOpen)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [newSession, setSettingsOpen, setSidebarOpen, setCommandOpen, setTerminalOpen, channel])

  if (loading || !booted) {
    return (
      <div className="boot-screen">
        <div className="boot-mark">
          <Sparkles size={22} />
        </div>
        <div className="boot-title">Claude ZH 2.0</div>
        <div className="boot-sub">
          <LoaderCircle size={14} className="animate-spin" />
          正在检测 WSL 原版 Claude Code 与翻译引擎…
        </div>
      </div>
    )
  }

  if (bootError) {
    return (
      <div className="boot-screen">
        <div className="boot-mark boot-mark-error">
          <CircleAlert size={22} />
        </div>
        <div className="boot-title">无法启动本地工作台</div>
        <div className="boot-error">{bootError}</div>
        <div className="boot-actions">
          <button type="button" className="btn-primary" onClick={() => void bootstrap()}>
            <RefreshCw size={13} /> 重试
          </button>
        </div>
        <div className="boot-hint">请确认本地服务已启动：pnpm --dir v2 start，或检查 18780 端口是否被占用。</div>
      </div>
    )
  }

  return (
    <TooltipProvider delayDuration={320} skipDelayDuration={120}>
      <div className="app-shell">
      <DesktopRuntimeBridge />
      <DesktopQuickComposer />
      <div className={cn('sidebar-slot', !sidebarOpen && 'is-collapsed')}>
        <Sidebar />
      </div>
      <div className={cn('sidebar-scrim', sidebarOpen && 'is-open')} onClick={() => setSidebarOpen(false)} />
      <main className={cn('app-main', channel === 'desktop' && 'is-desktop-channel')}>
        <TopBar />
        <Group
          orientation="horizontal"
          className="app-main-body"
          defaultLayout={outerLayout.defaultLayout}
          onLayoutChanged={outerLayout.onLayoutChanged}
          style={{ flex: 1, minHeight: 0, minWidth: 0, height: 'auto' }}
        >
          <Panel id="main-column" minSize="30%" style={{ overflow: 'hidden' }}>
            <Group
              orientation="vertical"
              className="main-column-stack"
              defaultLayout={stackLayout.defaultLayout}
              onLayoutChanged={stackLayout.onLayoutChanged}
              style={{ height: '100%', minHeight: 0, minWidth: 0 }}
            >
              <Panel id="workspace" minSize="28%" style={{ overflow: 'hidden' }}>
                <Group
                  orientation="horizontal"
                  className="workspace-body"
                  defaultLayout={workspaceLayout.defaultLayout}
                  onLayoutChanged={workspaceLayout.onLayoutChanged}
                >
                  <Panel id="chat" className="app-panel-chat" minSize="0px" style={{ overflow: 'hidden' }}>
                    {channel === 'desktop' ? (
                      <div className="chat-pane">
                        <DesktopChatPane />
                      </div>
                    ) : (
                      <ChatPane />
                    )}
                  </Panel>
                  {screenOpen && (
                    <>
                      <Separator
                        className="resize-sep resize-sep-vertical"
                        title="拖动调整对话 / :99 画面宽度（原生最大 1600px）"
                        onPointerDown={holdPanelPointer}
                      />
                      <Panel
                        id="desktop-screen"
                        defaultSize="56%"
                        minSize="24%"
                        maxSize="1600px"
                        style={{ overflow: 'hidden' }}
                      >
                        <DesktopScreenPane />
                      </Panel>
                    </>
                  )}
                </Group>
              </Panel>
              {terminalOpen && (
                <>
                  <Separator className="resize-sep resize-sep-horizontal" onPointerDown={holdPanelPointer} />
                  <Panel
                    id="terminal"
                    defaultSize="286px"
                    minSize="150px"
                    maxSize="70%"
                    className="app-panel-terminal"
                    style={{ overflow: 'hidden' }}
                  >
                    <Suspense fallback={null}>
                      <TerminalPanel />
                    </Suspense>
                  </Panel>
                </>
              )}
            </Group>
          </Panel>
          {inspectorOpen && (
            <>
              <Separator className="resize-sep resize-sep-vertical" onPointerDown={holdPanelPointer} />
              <Panel
                id="inspector"
                defaultSize="306px"
                minSize="220px"
                maxSize="560px"
                className="app-panel-inspector"
                style={{ overflow: 'hidden' }}
              >
                <InspectorPanel />
              </Panel>
            </>
          )}
        </Group>
      </main>
      <Suspense fallback={null}>
        <SettingsDialog />
        <OnboardingDialog />
        <SdkDialog />
        <CommandPalette />
      </Suspense>
      <Toaster
        position="bottom-right"
        theme={theme === 'dark' ? 'dark' : 'light'}
        closeButton
        visibleToasts={2}
        toastOptions={{
          className: 'claude-toast',
          style: {
            background: 'var(--surface)',
            color: 'var(--text)',
            border: '1px solid var(--border-strong)',
            boxShadow: 'var(--shadow-lg)',
            fontFamily: 'var(--font-sans)',
            fontSize: '12px',
          },
        }}
      />
      <ConfirmDialogHost />
      </div>
    </TooltipProvider>
  )
}

function ChatPane() {
  const session = useWorkbench((state) => state.session)
  const settings = useWorkbench((state) => state.settings)
  const toast = useWorkbench((state) => state.toast)
  const scrollRef = useRef<HTMLDivElement>(null)
  const scrollFrameRef = useRef(0)
  const touchYRef = useRef<number | null>(null)
  const [pinned, setPinned] = useState(true)
  const sessionId = session?.id
  const messages = session?.messages || []
  const isEmpty = messages.length === 0
  const messageCount = messages.length
  const virtualized = messageCount > 40
  const virtualizer = useVirtualizer({
    count: messageCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      const message = messages[index]
      if (!message) return 160
      if (message.role === 'user') return 92
      return 180 + Math.min(8, Math.floor((message.textEn?.length || 0) / 600)) * 60
    },
    overscan: 5,
    enabled: virtualized,
  })
  const virtualItems = virtualizer.getVirtualItems()

  useLayoutEffect(() => {
    setPinned(true)
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
    if (virtualized && messageCount) {
      requestAnimationFrame(() => virtualizer.scrollToIndex(messageCount - 1, { align: 'end' }))
    }
    // Only reset pinning when switching sessions or transitioning out of the empty state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, isEmpty])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !pinned) return
    if (scrollFrameRef.current) return
    // Coalesce auto-scroll to one layout pass per frame while tokens stream in.
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = 0
      const node = scrollRef.current
      if (!node || !pinned) return
      if (virtualized) {
        virtualizer.scrollToIndex(messageCount - 1, { align: 'end' })
      } else {
        node.scrollTop = node.scrollHeight
      }
    })
  }, [messages, messageCount, pinned, sessionId, virtualized, virtualizer])

  useEffect(() => () => {
    if (scrollFrameRef.current) {
      cancelAnimationFrame(scrollFrameRef.current)
      scrollFrameRef.current = 0
    }
  }, [])

  function handleScroll() {
    const el = scrollRef.current
    if (!el) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    // Re-pin only when the user is truly back near the bottom so small upward scrolls stay put.
    if (distance < 40) setPinned(true)
    else if (distance > 140) setPinned(false)
  }

  function handleWheel(event: WheelEvent<HTMLDivElement>) {
    if (event.deltaY < 0 && pinned) setPinned(false)
  }

  function handleTouchStart(event: TouchEvent<HTMLDivElement>) {
    touchYRef.current = event.touches[0]?.clientY ?? null
  }

  function handleTouchMove(event: TouchEvent<HTMLDivElement>) {
    const prev = touchYRef.current
    const current = event.touches[0]?.clientY ?? null
    touchYRef.current = current
    if (prev !== null && current !== null && current > prev + 6 && pinned) {
      setPinned(false)
    }
  }

  function scrollToBottom() {
    const el = scrollRef.current
    if (!el) return
    setPinned(true)
    if (virtualized && messageCount) {
      virtualizer.scrollToIndex(messageCount - 1, { align: 'end' })
    } else {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    }
  }

  const last = messages[messages.length - 1]
  const streaming = last?.role === 'assistant' && last.status === 'streaming'
  const compactionsByAfterId = new Map<string, NonNullable<typeof session>['compactions']>()
  for (const item of session?.compactions || []) {
    const key = item.afterMessageId || '__end__'
    const list = compactionsByAfterId.get(key) || []
    list.push(item)
    compactionsByAfterId.set(key, list)
  }

  return (
    <div className="chat-pane">
      <div
        ref={scrollRef}
        className="chat-scroll"
        onScroll={handleScroll}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
      >
        <div className={cn('chat-inner', isEmpty && 'chat-inner-empty')}>
          {isEmpty ? (
            <EmptyState />
          ) : (
            <div className={cn('message-list', virtualized && 'message-list-virtual')} style={virtualized ? { height: `${virtualizer.getTotalSize()}px` } : undefined}>
              {virtualized
                ? virtualItems.map((virtualRow) => {
                    const message = messages[virtualRow.index]
                    if (!message) return null
                    const compactions = compactionsByAfterId.get(message.id)
                    return (
                      <div
                        key={message.id}
                        data-index={virtualRow.index}
                        ref={virtualizer.measureElement}
                        className="virtual-message-row"
                        style={{ transform: `translateY(${virtualRow.start}px)` }}
                      >
                        <MessageItem
                          message={message}
                          displayMode={settings?.displayMode || 'zh'}
                          showThinking={settings?.showThinking || false}
                          onToast={toast}
                        />
                        {compactions?.map((cmp) => (
                          <div key={cmp.id} className="compact-divider" role="separator" aria-label="上下文已压缩">
                            <span>上下文已压缩{cmp.preTokens ? `（压缩前 ${Math.round(cmp.preTokens / 1000)}k）` : ''}</span>
                          </div>
                        ))}
                      </div>
                    )
                  })
                : messages.map((message) => {
                    const compactions = compactionsByAfterId.get(message.id)
                    return (
                      <div key={message.id} className="message-group-slot">
                        <MessageItem
                          message={message}
                          displayMode={settings?.displayMode || 'zh'}
                          showThinking={settings?.showThinking || false}
                          onToast={toast}
                        />
                        {compactions?.map((cmp) => (
                          <div key={cmp.id} className="compact-divider" role="separator" aria-label="上下文已压缩">
                            <span>上下文已压缩{cmp.preTokens ? `（压缩前 ${Math.round(cmp.preTokens / 1000)}k）` : ''}</span>
                          </div>
                        ))}
                      </div>
                    )
                  })}
            </div>
          )}
        </div>
        {!isEmpty && !pinned && (
          <button type="button" className={cn('scroll-bottom-btn', streaming && 'is-streaming')} onClick={scrollToBottom}>
            <ArrowDown size={14} />
            {streaming ? '正在输出' : '回到底部'}
          </button>
        )}
      </div>
      <Composer />
    </div>
  )
}