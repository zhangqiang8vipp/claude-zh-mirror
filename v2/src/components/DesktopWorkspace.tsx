import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Group, Panel, Separator } from 'react-resizable-panels'
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleAlert,
  ClipboardPaste,
  Eraser,
  Languages,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Monitor,
  MonitorOff,
  PanelLeftClose,
  PanelLeftOpen,
  PlugZap,
  RefreshCw,
  ScanText,
  Settings2,
  Sparkles,
  SquarePen,
  WifiOff,
  X,
} from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { useDesktop } from '../store/useDesktop'
import {
  blocksHaveZh,
  buildVncUrl,
  messageText,
  messageTranslationReady,
  type DesktopGrabMode,
  type DesktopMessage,
} from '../lib/desktop'
import { cn } from '../lib/utils'
import type { DisplayMode } from '../types'
import { Button } from './ui/Button'
import { Select } from './ui/Select'
import { Tooltip } from './ui/Tooltip'

const MarkdownView = lazy(() => import('./MarkdownView').then((module) => ({ default: module.MarkdownView })))

const GRAB_MODE_OPTIONS: Array<{ value: DesktopGrabMode; label: string }> = [
  { value: 'off', label: '关闭自动抓取' },
  { value: 'sse', label: 'SSE 自动同步' },
  { value: 'auto-copy', label: '自动复制' },
  { value: 'vision', label: '静默读屏' },
  { value: 'rapid+llm', label: 'OCR 整理' },
  { value: 'rapid', label: '纯 OCR' },
]

function grabButtonLabel(mode: DesktopGrabMode) {
  if (mode === 'auto-copy') return '立即复制'
  if (mode === 'vision') return '静默读屏'
  if (mode === 'rapid+llm') return 'OCR 整理'
  if (mode === 'rapid') return '纯 OCR'
  return '拉取历史'
}

function grabButtonTitle(mode: DesktopGrabMode) {
  if (mode === 'auto-copy') return '立即滚到底并拟人点击复制最新回复'
  if (mode === 'vision') return '滚动截长图 → 视觉模型还原 Markdown'
  if (mode === 'rapid+llm') return '滚动截长图 → 本地 OCR + 语言模型整理 Markdown'
  if (mode === 'rapid') return '滚动截长图 → 纯本地 RapidOCR 识别'
  return '从 :99 重新拉取当前会话完整消息（恢复漏抓的回复）'
}

function desktopBusyState(state?: string) {
  return state === 'typing' || state === 'generating' || state === 'switching'
}

export function DesktopTopBar() {
  const sidebarOpen = useWorkbench((state) => state.sidebarOpen)
  const setSidebarOpen = useWorkbench((state) => state.setSidebarOpen)
  const settings = useWorkbench((state) => state.settings)
  const updateSettings = useWorkbench((state) => state.updateSettings)
  const setSettingsOpen = useWorkbench((state) => state.setSettingsOpen)

  const activeUuid = useDesktop((state) => state.activeUuid)
  const activeTitle = useDesktop((state) => state.activeTitle)
  const activeNameZh = useDesktop((state) => state.activeNameZh)
  const online = useDesktop((state) => state.online)
  const bridge = useDesktop((state) => state.bridge)
  const desktopStatus = useDesktop((state) => state.desktopStatus)
  const sending = useDesktop((state) => state.sending)
  const actionBusy = useDesktop((state) => state.actionBusy)
  const newChatBusy = useDesktop((state) => state.newChatBusy)
  const screenOpen = useDesktop((state) => state.screenOpen)
  const reloadMessages = useDesktop((state) => state.reloadMessages)
  const refreshSessions = useDesktop((state) => state.refreshSessions)
  const newChat = useDesktop((state) => state.newChat)
  const setScreenOpen = useDesktop((state) => state.setScreenOpen)
  const pasteToX99 = useDesktop((state) => state.pasteToX99)
  const translateClipboard = useDesktop((state) => state.translateClipboard)
  const ensureBridge = useDesktop((state) => state.ensureBridge)
  const grabMode = useDesktop((state) => state.grabMode)
  const setGrabMode = useDesktop((state) => state.setGrabMode)
  const grabReply = useDesktop((state) => state.grabReply)
  const translatingAll = useDesktop((state) => state.translatingAll)
  const translateProgress = useDesktop((state) => state.translateProgress)
  const translateAllMessages = useDesktop((state) => state.translateAllMessages)
  const clearTranslationHistory = useDesktop((state) => state.clearTranslationHistory)
  const hasActiveSession = useDesktop((state) => Boolean(state.activeUuid))

  if (!settings) return <header className="topbar" />

  const state = desktopStatus?.state
  const busy = desktopBusyState(state) || sending
  const label = bridge.starting
    ? '启动桌面桥…'
    : !bridge.ready
      ? '桌面桥未启动'
      : state === 'typing'
        ? ':99 输入中'
        : state === 'generating'
          ? '等待回复'
          : state === 'switching'
            ? '切换中'
            : online
              ? '桌面在线'
              : '桌面离线'
  const displayTitle = activeNameZh || activeTitle || '桌面 Claude'
  const originalTitle = activeNameZh && activeTitle && activeNameZh !== activeTitle ? activeTitle : ''
  const refreshBusy = sending || busy

  async function handleRefresh() {
    if (useDesktop.getState().activeUuid) await reloadMessages(true)
    else await refreshSessions({ force: true })
  }

  return (
    <header className="topbar desktop-topbar">
      <div className="topbar-left">
        <Tooltip content={sidebarOpen ? '收起侧栏' : '展开侧栏'}>
          <button type="button" className="icon-btn" onClick={() => setSidebarOpen(!sidebarOpen)}>
            {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
          </button>
        </Tooltip>
        <div className="topbar-title-wrap">
          <Tooltip content={originalTitle ? `原名：${originalTitle}` : '当前 :99 真实桌面会话'}>
            <span className="desktop-topbar-title">{displayTitle}</span>
          </Tooltip>
          <span
            className={cn(
              'status-pill',
              busy && 'is-busy',
              (bridge.starting || (!bridge.ready && bridge.checked)) && 'is-warn',
              (bridge.checked && !bridge.ready) || (bridge.ready && !online && !bridge.starting) ? 'is-error' : '',
            )}
          >
            {busy && <span className="pulse-dot" />}
            {label}
          </span>
        </div>
      </div>

      <div className="topbar-right">
        <div className="mode-switch hide-sm" role="group" aria-label="回答显示模式">
          <Languages size={12} className="opacity-55" />
          {(
            [
              ['zh', '中'],
              ['en', '原'],
              ['bilingual', '对照'],
            ] as Array<[DisplayMode, string]>
          ).map(([mode, itemLabel]) => (
            <Tooltip key={mode} content={mode === 'zh' ? '仅中文' : mode === 'en' ? '仅原文' : '中英对照'}>
              <button
                type="button"
                className={cn('mode-switch-btn', settings.displayMode === mode && 'is-active')}
                onClick={() => void updateSettings({ displayMode: mode })}
              >
                {itemLabel}
              </button>
            </Tooltip>
          ))}
        </div>

        <span className="topbar-divider desktop-only-divider" />

        <Tooltip content="把剪贴板内容粘入 :99 输入框">
          <button
            type="button"
            className="icon-btn"
            disabled={!bridge.ready || Boolean(actionBusy)}
            onClick={() => void pasteToX99()}
          >
            <ClipboardPaste size={16} />
          </button>
        </Tooltip>
        <Tooltip content="强制翻译当前剪贴板">
          <button
            type="button"
            className="icon-btn"
            disabled={!bridge.ready || Boolean(actionBusy)}
            onClick={() => void translateClipboard()}
          >
            <Languages size={16} />
          </button>
        </Tooltip>
        <Tooltip content="把当前会话里的英文回复逐条翻译为中文">
          <button
            type="button"
            className="desktop-text-btn"
            disabled={!bridge.ready || !hasActiveSession || translatingAll || Boolean(actionBusy)}
            onClick={() => void translateAllMessages()}
          >
            {translatingAll ? (
              <LoaderCircle size={13} className="animate-spin" />
            ) : (
              <Languages size={13} />
            )}
            <span>{translatingAll ? translateProgress || '翻译中…' : '译中文'}</span>
          </button>
        </Tooltip>
        <Tooltip content="清空右侧中文翻译记录（不删除 :99 会话）">
          <button
            type="button"
            className="icon-btn"
            disabled={!bridge.ready || Boolean(actionBusy)}
            onClick={() => void clearTranslationHistory()}
          >
            {actionBusy === 'clear-history' ? (
              <LoaderCircle size={16} className="animate-spin" />
            ) : (
              <Eraser size={16} />
            )}
          </button>
        </Tooltip>

        <span className="topbar-divider" />

        <Tooltip content="选择从 :99 获取 Claude 回复的方式（沿用 v1 回复获取引擎）">
          <div className="desktop-grab-mode">
            <Select
              value={grabMode}
              onValueChange={(value) => void setGrabMode(value as DesktopGrabMode)}
              options={GRAB_MODE_OPTIONS}
              ariaLabel="回复抓取方式"
              className="desktop-grab-select"
              disabled={!bridge.ready || Boolean(actionBusy)}
            />
          </div>
        </Tooltip>
        <Tooltip content={grabButtonTitle(grabMode)}>
          <button
            type="button"
            className="desktop-text-btn desktop-grab-btn"
            disabled={!bridge.ready || Boolean(actionBusy) || (grabMode !== 'off' && grabMode !== 'sse' && !hasActiveSession)}
            onClick={() => void grabReply()}
          >
            {actionBusy === 'ocr-read' || actionBusy === 'auto-copy-now' || actionBusy === 'reload-messages' ? (
              <LoaderCircle size={13} className="animate-spin" />
            ) : (
              <ScanText size={13} />
            )}
            <span>{grabButtonLabel(grabMode)}</span>
          </button>
        </Tooltip>

        <span className="topbar-divider" />

        <Tooltip content="刷新当前桌面会话与历史">
          <button type="button" className="icon-btn" disabled={refreshBusy} onClick={() => void handleRefresh()}>
            <RefreshCw size={16} className={cn(refreshBusy && 'animate-spin')} />
          </button>
        </Tooltip>
        <Tooltip content="在 :99 新建桌面会话">
          <button type="button" className="icon-btn" disabled={newChatBusy || !bridge.ready} onClick={() => void newChat()}>
            {newChatBusy ? <LoaderCircle size={16} className="animate-spin" /> : <SquarePen size={16} />}
          </button>
        </Tooltip>
        <Tooltip content={screenOpen ? '隐藏 :99 后台屏' : '显示 :99 后台屏'}>
          <button
            type="button"
            className={cn('icon-btn', screenOpen && 'is-active')}
            onClick={() => setScreenOpen(!screenOpen)}
          >
            {screenOpen ? <Monitor size={16} /> : <MonitorOff size={16} />}
          </button>
        </Tooltip>
        <Tooltip content="设置 (Ctrl ,)">
          <button type="button" className="icon-btn" onClick={() => setSettingsOpen(true)}>
            <Settings2 size={16} />
          </button>
        </Tooltip>
      </div>
    </header>
  )
}

export function DesktopWorkspace() {
  const activate = useDesktop((state) => state.activate)
  const deactivate = useDesktop((state) => state.deactivate)
  const bridgeReady = useDesktop((state) => state.bridge.ready)
  const bridgeVncOk = useDesktop((state) => state.bridge.vncOk)
  const screenOpen = useDesktop((state) => state.screenOpen)
  const screenExpanded = useDesktop((state) => state.screenExpanded)
  const setScreenExpanded = useDesktop((state) => state.setScreenExpanded)

  useEffect(() => {
    void activate()
    return () => deactivate()
  }, [activate, deactivate])

  useEffect(() => {
    if (!bridgeReady) return
    const statusTimer = window.setInterval(() => {
      const state = useDesktop.getState()
      if (!state.bridge.vncOk || !state.bridge.sseOk || !state.bridge.controlOk) {
        void state.refreshBridgeStatus()
      }
    }, 2000)
    const sessionsTimer = window.setInterval(() => {
      const state = useDesktop.getState()
      if (!state.sessionsLoading && !state.sending && document.visibilityState !== 'hidden') {
        void state.refreshSessions({ local: true, silent: true })
      }
    }, 8000)
    return () => {
      window.clearInterval(statusTimer)
      window.clearInterval(sessionsTimer)
    }
  }, [bridgeReady, bridgeVncOk])

  useEffect(() => {
    if (!screenExpanded) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setScreenExpanded(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [screenExpanded, setScreenExpanded])

  return (
    <div className="desktop-workspace">
      <Group orientation="horizontal" className="desktop-workspace-body">
        <Panel id="desktop-chat" defaultSize="44%" minSize="32%" style={{ overflow: 'hidden' }}>
          <DesktopChatPane />
        </Panel>
        {screenOpen && (
          <>
            <Separator className="resize-sep resize-sep-vertical" />
            <Panel id="desktop-screen" defaultSize="56%" minSize="30%" style={{ overflow: 'hidden' }}>
              <DesktopScreenPane />
            </Panel>
          </>
        )}
      </Group>
      {screenOpen && screenExpanded && <ExpandedScreenOverlay />}
    </div>
  )
}

function DesktopChatPane() {
  const messages = useDesktop((state) => state.messages)
  const activeUuid = useDesktop((state) => state.activeUuid)
  const activeTitle = useDesktop((state) => state.activeTitle)
  const activeNameZh = useDesktop((state) => state.activeNameZh)
  const messagesLoading = useDesktop((state) => state.messagesLoading)
  const messagesError = useDesktop((state) => state.messagesError)
  const bridge = useDesktop((state) => state.bridge)
  const online = useDesktop((state) => state.online)
  const desktopStatus = useDesktop((state) => state.desktopStatus)
  const newChatBusy = useDesktop((state) => state.newChatBusy)
  const newChat = useDesktop((state) => state.newChat)
  const ensureBridge = useDesktop((state) => state.ensureBridge)
  const reloadMessages = useDesktop((state) => state.reloadMessages)
  const openSession = useDesktop((state) => state.openSession)
  const refreshSessions = useDesktop((state) => state.refreshSessions)
  const remoteActiveUuid = useDesktop((state) => state.remoteActiveUuid)
  const sessions = useDesktop((state) => state.sessions)

  const displayMode = useWorkbench((state) => state.settings?.displayMode || 'zh')
  const scrollRef = useRef<HTMLDivElement>(null)
  const [pinned, setPinned] = useState(true)

  useLayoutEffect(() => {
    setPinned(true)
    requestAnimationFrame(() => {
      const el = scrollRef.current
      if (el) el.scrollTop = el.scrollHeight
    })
  }, [activeUuid])

  useEffect(() => {
    if (!pinned) return
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, pinned])

  function handleScroll() {
    const el = scrollRef.current
    if (!el) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    setPinned(distance < 120)
  }

  function scrollToBottom() {
    setPinned(true)
    const el = scrollRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  const isEmpty = messages.length === 0
  const last = messages[messages.length - 1]
  const replyStreaming = last?.role === 'assistant' && Boolean(last.streaming)
  const displayTitle = activeNameZh || activeTitle || '桌面 Claude'
  const runtimeLabel =
    desktopStatus?.state === 'typing'
      ? '正在后台拟人输入 :99…'
      : desktopStatus?.state === 'generating'
        ? 'Claude 正在生成回复…'
        : desktopStatus?.state === 'translating'
          ? '正在处理回复…'
          : desktopStatus?.state === 'switching'
            ? '真实 :99 窗口后台切换中…'
            : ''
  const subtitle = messagesLoading
    ? '正在从 :99 读取历史消息…'
    : activeUuid
      ? `${messages.length} 条消息${bridge.ready && online ? ' · 已与 :99 同步' : ''}`
      : bridge.ready
        ? '选择左侧会话，或直接输入开始新对话'
        : '等待桌面桥连接'

  return (
    <div className="chat-pane desktop-chat-pane">
      <div className="desktop-chat-meta">
        <div className="desktop-chat-meta-main">
          <span className="desktop-chat-title">{displayTitle}</span>
          <span className="desktop-chat-sub">{subtitle}</span>
        </div>
        {runtimeLabel && (
          <span className="desktop-chat-runtime">{runtimeLabel}</span>
        )}
      </div>

      <div ref={scrollRef} className="chat-scroll desktop-chat-scroll" onScroll={handleScroll}>
        <div className={cn('chat-inner desktop-chat-inner', isEmpty && 'chat-inner-empty')}>
          {isEmpty ? (
            <DesktopEmptyState
              bridge={bridge}
              online={online}
              loading={messagesLoading}
              error={messagesError}
              activeUuid={activeUuid}
              newChatBusy={newChatBusy}
              onEnsure={() => void ensureBridge()}
              onRetry={() => (activeUuid ? void reloadMessages(true) : void refreshSessions({ force: true }))}
              onNewChat={() => void newChat()}
              remoteActiveUuid={remoteActiveUuid}
              sessions={sessions}
              onOpenSession={(uuid) => void openSession(uuid)}
            />
          ) : (
            <div className="message-list desktop-message-list">
              {messages.map((message, index) => (
                <DesktopMessageItem
                  key={message.id || `${message.role}_${message.ts || 0}_${index}`}
                  message={message}
                  displayMode={displayMode}
                />
              ))}
            </div>
          )}
        </div>
        {!isEmpty && !pinned && (
          <button
            type="button"
            className={cn('scroll-bottom-btn', replyStreaming && 'is-streaming')}
            onClick={scrollToBottom}
          >
            <ArrowDown size={14} />
            {replyStreaming ? '正在输出' : '回到底部'}
          </button>
        )}
      </div>
      <DesktopComposer />
    </div>
  )
}

function DesktopEmptyState({
  bridge,
  online,
  loading,
  error,
  activeUuid,
  newChatBusy,
  onEnsure,
  onRetry,
  onNewChat,
  remoteActiveUuid,
  sessions,
  onOpenSession,
}: {
  bridge: ReturnType<typeof useDesktop.getState>['bridge']
  online: boolean
  loading: boolean
  error: string | null
  activeUuid: string | null
  newChatBusy: boolean
  onEnsure: () => void
  onRetry: () => void
  onNewChat: () => void
  remoteActiveUuid: string | null
  sessions: ReturnType<typeof useDesktop.getState>['sessions']
  onOpenSession: (uuid: string) => void
}) {
  if (bridge.starting) {
    return (
      <div className="desktop-empty-card">
        <div className="desktop-empty-icon">
          <LoaderCircle size={20} className="animate-spin" />
        </div>
        <div className="desktop-empty-title">正在启动桌面桥…</div>
        <div className="desktop-empty-desc">按需拉起旧版 18765 服务与 WSL 中的 VNC / 剪贴板监听，不会影响 CLI 通道。</div>
      </div>
    )
  }

  if (!bridge.ready) {
    return (
      <div className="desktop-empty-card">
        <div className="desktop-empty-icon desktop-empty-icon-warn">
          <PlugZap size={20} />
        </div>
        <div className="desktop-empty-title">桌面桥尚未启动</div>
        <div className="desktop-empty-desc">
          {bridge.error || error || '桌面通道复用旧版 :99、VNC、AT-SPI、剪贴板与 OCR 链路，需要时按需启动。'}
        </div>
        <div className="desktop-empty-actions">
          <Button variant="primary" onClick={onEnsure}>
            <PlugZap size={13} /> 启动桌面桥
          </Button>
        </div>
      </div>
    )
  }

  if (loading) {
    return (
      <div className="desktop-empty-card">
        <div className="desktop-empty-icon">
          <LoaderCircle size={20} className="animate-spin" />
        </div>
        <div className="desktop-empty-title">正在读取桌面会话…</div>
        <div className="desktop-empty-desc">{online ? '正在同步 :99 真实 Claude 窗口的会话与消息。' : '桌面桥已响应，正在等待 :99 中的 Claude Desktop 就绪。'}</div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="desktop-empty-card">
        <div className="desktop-empty-icon desktop-empty-icon-warn">
          <CircleAlert size={20} />
        </div>
        <div className="desktop-empty-title">读取桌面会话失败</div>
        <div className="desktop-empty-desc">{error}</div>
        <div className="desktop-empty-actions">
          <Button variant="primary" onClick={onRetry}>
            <RefreshCw size={13} /> 重试
          </Button>
        </div>
      </div>
    )
  }

  if (activeUuid) {
    return (
      <div className="desktop-empty-card">
        <div className="desktop-empty-icon">
          <Sparkles size={20} />
        </div>
        <div className="desktop-empty-title">这个会话还没有消息</div>
        <div className="desktop-empty-desc">可以直接在下方输入中文，也可以用右上角读屏 OCR 从 :99 重新抓取回复。</div>
        <div className="desktop-empty-actions">
          <Button onClick={onRetry}>
            <RefreshCw size={13} /> 刷新历史
          </Button>
        </div>
      </div>
    )
  }

  const remoteConv = sessions.find((item) => item.uuid === remoteActiveUuid)
  return (
    <div className="desktop-empty-card">
      <div className="desktop-empty-icon">
        {online ? <Sparkles size={20} /> : <WifiOff size={20} />}
      </div>
      <div className="desktop-empty-title">{online ? '桌面 Claude 通道已连接' : '等待 :99 中的 Claude Desktop'}</div>
      <div className="desktop-empty-desc">
        {online
          ? '这里直接复用 :99 的真实 Claude Desktop、VNC 后台屏、AT-SPI 读屏、剪贴板与 OCR。选择左侧会话，或新建桌面对话。'
          : '桌面桥已启动，但 :99 里的 Claude Desktop 还没就绪。确认 WSL 虚拟屏已唤醒，或刷新重试。'}
      </div>
      {remoteConv && (
        <button type="button" className="desktop-empty-link" onClick={() => onOpenSession(remoteConv.uuid)}>
          打开 :99 当前会话：{remoteConv.nameZh || remoteConv.name || '新对话'}
        </button>
      )}
      <div className="desktop-empty-actions">
        <Button variant="primary" disabled={newChatBusy || !bridge.ready} onClick={onNewChat}>
          {newChatBusy ? <LoaderCircle size={13} className="animate-spin" /> : <SquarePen size={13} />}
          新建桌面对话
        </Button>
        <Button onClick={onRetry}>
          <RefreshCw size={13} /> 刷新会话
        </Button>
      </div>
    </div>
  )
}

function DesktopMessageItem({ message, displayMode }: { message: DesktopMessage; displayMode: DisplayMode }) {
  if (message.role === 'user') {
    const zh = String(message.zhText || '')
    const en = String(message.enText || '')
    const primary = displayMode === 'en' ? en || zh : zh || en
    const secondary = displayMode === 'bilingual' && en && zh && en !== zh ? en : ''
    return (
      <div className="message-row message-row-user desktop-message-row">
        <div className="user-message-card desktop-user-card">
          <div className="user-message-text">{primary || '…'}</div>
          {secondary && <div className="user-message-en">{secondary}</div>}
          {message._pending && <div className="desktop-message-pending">正在输入到 :99…</div>}
        </div>
      </div>
    )
  }

  const zhText = messageText(message, 'zh')
  const enText = messageText(message, 'en')
  const showZh = displayMode !== 'en'
  const primary = showZh ? zhText || enText : enText || zhText
  const secondary = displayMode === 'bilingual' && zhText && enText && zhText !== enText ? enText : ''
  const hasZh = blocksHaveZh(message.blocks)
  const translationPending = showZh && !message.streaming && !hasZh && Boolean(message.rawEn) && !messageTranslationReady(message)

  return (
    <div className="message-row message-row-assistant desktop-message-row">
      <div className="assistant-avatar">
        <Sparkles size={15} />
      </div>
      <div className="assistant-body">
        <div className="assistant-head">
          <span className="assistant-name">Claude · 桌面</span>
          {message.streaming && (
            <span className="assistant-state">
              <LoaderCircle size={11} className="animate-spin" /> 正在输出
            </span>
          )}
          {translationPending && <span className="translation-chip is-busy">译文准备中</span>}
          {message.history && !message.streaming && <span className="translation-chip">:99 历史</span>}
        </div>
        <div className="assistant-content desktop-assistant-content">
          <Suspense fallback={<div className="desktop-md-fallback">{primary}</div>}>
            <MarkdownView text={primary || ''} streaming={Boolean(message.streaming)} />
            {secondary && (
              <div className="desktop-en-sub">
                <div className="desktop-en-label">EN</div>
                <MarkdownView text={secondary} />
              </div>
            )}
          </Suspense>
        </div>
      </div>
    </div>
  )
}

function DesktopComposer() {
  const draft = useDesktop((state) => state.draft)
  const setDraft = useDesktop((state) => state.setDraft)
  const sending = useDesktop((state) => state.sending)
  const sendError = useDesktop((state) => state.sendError)
  const clearSendError = useDesktop((state) => state.clearSendError)
  const sendMessage = useDesktop((state) => state.sendMessage)
  const desktopStatus = useDesktop((state) => state.desktopStatus)
  const bridge = useDesktop((state) => state.bridge)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const runtimeState = desktopStatus?.state
  const busy = sending || desktopBusyState(runtimeState)
  const disabled = !bridge.ready || busy

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 46), 180)}px`
  }, [draft])

  useEffect(() => {
    if (!disabled) textareaRef.current?.focus()
  }, [disabled])

  async function submit() {
    const text = draft.trim()
    if (!text || disabled) return
    await sendMessage(text)
  }

  const placeholder = !bridge.ready
    ? '桌面桥未就绪，启动后在下方输入…'
    : sending
      ? '正在把消息拟人输入到 :99…'
      : runtimeState === 'typing'
        ? ':99 正在敲字中，请稍候…'
        : runtimeState === 'generating'
          ? '已发送，正在等待 Claude 回复并自动复制…'
          : '输入你想对桌面 Claude 说的话，中文即可…'

  return (
    <div className="composer-wrap desktop-composer-wrap">
      {sendError && (
        <div className="composer-error" role="alert">
          <CircleAlert size={14} />
          <span>{sendError}</span>
          <Tooltip content="关闭">
            <button type="button" className="mini-icon-btn ml-auto" onClick={clearSendError}>
              <X size={13} />
            </button>
          </Tooltip>
        </div>
      )}
      <div className="composer-shell">
        <div className={cn('composer', busy && 'composer-busy')}>
          <textarea
            id="desktop-composer-input"
            ref={textareaRef}
            rows={1}
            value={draft}
            disabled={!bridge.ready}
            placeholder={placeholder}
            onChange={(event) => {
              setDraft(event.target.value)
              if (sendError) clearSendError()
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void submit()
              }
            }}
            aria-label="发送到桌面 Claude"
          />
          <div className="composer-actions">
            <div className="composer-pipeline">
              <span>中文直输</span>
              <span className="composer-arrow">→</span>
              <span>自动改写英文</span>
              <span className="composer-arrow">→</span>
              <span>:99 真实桌面</span>
            </div>
            <Tooltip content={busy ? '正在处理中' : '发送到 :99 (Enter)'}>
              <button
                type="button"
                className="send-btn"
                disabled={disabled || !draft.trim()}
                onClick={() => void submit()}
              >
                {sending ? <LoaderCircle size={14} className="animate-spin" /> : <ArrowUp size={15} />}
              </button>
            </Tooltip>
          </div>
        </div>
        <div className="composer-hint">
          <span>回复自动翻译并同步为 v2 气泡 · Enter 发送 · Shift+Enter 换行</span>
        </div>
      </div>
    </div>
  )
}

function VncFrame({ className, style }: { className?: string; style?: CSSProperties }) {
  const nonce = useDesktop((state) => state.vncNonce)
  const scale = useDesktop((state) => state.screenScale)
  const frameRef = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    return () => {
      try {
        if (frameRef.current) frameRef.current.src = 'about:blank'
      } catch {
        // ignore unmount cleanup failures
      }
    }
  }, [])

  return (
    <iframe
      ref={frameRef}
      key={nonce}
      className={cn('desktop-vnc-frame', className)}
      style={style}
      src={buildVncUrl(nonce, scale)}
      title="Claude Desktop :99"
      allow="clipboard-read; clipboard-write"
    />
  )
}

function DesktopScreenPane() {
  const bridge = useDesktop((state) => state.bridge)
  const actionBusy = useDesktop((state) => state.actionBusy)
  const screenExpanded = useDesktop((state) => state.screenExpanded)
  const setScreenExpanded = useDesktop((state) => state.setScreenExpanded)
  const screenScale = useDesktop((state) => state.screenScale)
  const setScreenScale = useDesktop((state) => state.setScreenScale)
  const reconnectVnc = useDesktop((state) => state.reconnectVnc)
  const ensureBridge = useDesktop((state) => state.ensureBridge)
  const refreshBridgeStatus = useDesktop((state) => state.refreshBridgeStatus)

  const vncReady = bridge.ready && bridge.vncOk

  return (
    <div className="desktop-screen-pane">
      <div className="desktop-screen-head">
        <div className="desktop-screen-title">
          <span className={cn('runtime-dot', vncReady ? 'is-ok' : 'is-warn')} />
          <span>:99 后台屏</span>
          <span className="desktop-screen-note">
            {vncReady ? `1600×900 · ${screenScale === 'fit' ? '自适应' : '1:1（滚轮平移）'} · noVNC` : '等待 VNC 就绪…'}
          </span>
        </div>
        <div className="desktop-screen-actions">
          <div className="desktop-scale-switch" role="group" aria-label="画面比例">
            {(
              [
                ['fit', '自适应', '整屏缩放到面板，适合快速浏览'],
                ['actual', '1:1', '原始像素；画面静止，用滚轮或滚动条平移，点击位置不漂移'],
              ] as const
            ).map(([value, label, tip]) => (
              <Tooltip key={value} content={tip}>
                <button
                  type="button"
                  className={cn('desktop-scale-btn', screenScale === value && 'is-active')}
                  onClick={() => setScreenScale(value)}
                >
                  {label}
                </button>
              </Tooltip>
            ))}
          </div>
          <Tooltip content="重启 VNC 服务并重连">
            <button
              type="button"
              className="icon-btn"
              disabled={actionBusy === 'vnc-restart'}
              onClick={() => void reconnectVnc()}
            >
              <RefreshCw size={14} className={cn(actionBusy === 'vnc-restart' && 'animate-spin')} />
            </button>
          </Tooltip>
          <Tooltip content="展开大屏（完整 1600×900）">
            <button type="button" className="icon-btn" onClick={() => setScreenExpanded(true)}>
              <Maximize2 size={14} />
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="desktop-vnc-stage">
        {vncReady ? (
          screenExpanded ? (
            <div className="desktop-vnc-hold">大屏已展开</div>
          ) : (
            <VncFrame />
          )
        ) : (
          <div className="desktop-vnc-placeholder">
            {bridge.starting ? (
              <LoaderCircle size={22} className="animate-spin" />
            ) : !bridge.ready ? (
              <PlugZap size={22} />
            ) : (
              <Monitor size={22} />
            )}
            <div className="desktop-vnc-placeholder-title">
              {bridge.starting
                ? '正在启动桌面桥…'
                : !bridge.ready
                  ? '桌面桥尚未启动'
                  : '正在等待 :99 VNC 就绪…'}
            </div>
            <div className="desktop-vnc-placeholder-desc">
              {bridge.error || '旧版 VNC、剪贴板监听与 :99 控制服务保持原样，仅由 v2 按需拉起。'}
            </div>
            <div className="desktop-vnc-placeholder-actions">
              {!bridge.ready && (
                <Button variant="primary" size="sm" onClick={() => void ensureBridge()}>
                  <PlugZap size={12} /> 启动桌面桥
                </Button>
              )}
              {bridge.ready && (
                <>
                  <Button size="sm" onClick={() => void refreshBridgeStatus()}>
                    <RefreshCw size={12} /> 刷新状态
                  </Button>
                  <Button size="sm" onClick={() => void reconnectVnc()}>
                    <RefreshCw size={12} /> 重连 VNC
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function ExpandedScreenOverlay() {
  const bridge = useDesktop((state) => state.bridge)
  const actionBusy = useDesktop((state) => state.actionBusy)
  const setScreenExpanded = useDesktop((state) => state.setScreenExpanded)
  const screenScale = useDesktop((state) => state.screenScale)
  const setScreenScale = useDesktop((state) => state.setScreenScale)
  const reconnectVnc = useDesktop((state) => state.reconnectVnc)
  const stageRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<{ width: number; height: number }>({ width: 0, height: 0 })
  const vncReady = bridge.ready && bridge.vncOk

  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = () => {
      if (screenScale === 'actual') {
        setBox({ width: 1600, height: 900 })
        return
      }
      const rect = el.getBoundingClientRect()
      const scale = Math.min(1, Math.max(0, rect.width - 32) / 1600, Math.max(0, rect.height - 32) / 900)
      setBox({
        width: Math.max(160, Math.round(1600 * scale)),
        height: Math.max(90, Math.round(900 * scale)),
      })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [screenScale])

  return (
    <div className="desktop-screen-overlay" role="dialog" aria-modal="true" aria-label=":99 大屏">
      <div className="desktop-screen-overlay-head">
        <div className="desktop-screen-title">
          <span className={cn('runtime-dot', vncReady ? 'is-ok' : 'is-warn')} />
          <span>:99 后台屏 · 大屏展开</span>
          <span className="desktop-screen-note">
            {box.width && box.height ? `${box.width}×${box.height}${box.width === 1600 && box.height === 900 ? ' · 1:1' : ' · 自适应'}` : '1600×900'}
          </span>
        </div>
        <div className="desktop-screen-actions">
          <div className="desktop-scale-switch" role="group" aria-label="画面比例">
            {(
              [
                ['fit', '自适应', '整屏缩放到窗口，适合快速浏览'],
                ['actual', '1:1', '原始像素；画面静止，用滚轮或滚动条平移，点击位置不漂移'],
              ] as const
            ).map(([value, label, tip]) => (
              <Tooltip key={value} content={tip}>
                <button
                  type="button"
                  className={cn('desktop-scale-btn', screenScale === value && 'is-active')}
                  onClick={() => setScreenScale(value)}
                >
                  {label}
                </button>
              </Tooltip>
            ))}
          </div>
          <Tooltip content="重启 VNC 并重连">
            <button
              type="button"
              className="icon-btn"
              disabled={actionBusy === 'vnc-restart'}
              onClick={() => void reconnectVnc()}
            >
              <RefreshCw size={15} className={cn(actionBusy === 'vnc-restart' && 'animate-spin')} />
            </button>
          </Tooltip>
          <Tooltip content="收起大屏 (Esc)">
            <button type="button" className="icon-btn" onClick={() => setScreenExpanded(false)}>
              <Minimize2 size={16} />
            </button>
          </Tooltip>
          <Tooltip content="关闭">
            <button type="button" className="icon-btn" onClick={() => setScreenExpanded(false)}>
              <X size={16} />
            </button>
          </Tooltip>
        </div>
      </div>
      <div ref={stageRef} className="desktop-screen-overlay-stage">
        {vncReady ? (
          <VncFrame style={{ width: box.width || undefined, height: box.height || undefined }} className="desktop-vnc-frame-expanded" />
        ) : (
          <div className="desktop-vnc-placeholder">
            {bridge.starting ? <LoaderCircle size={24} className="animate-spin" /> : <Monitor size={24} />}
            <div className="desktop-vnc-placeholder-title">
              {bridge.starting ? '正在启动桌面桥…' : '正在等待 :99 VNC 就绪…'}
            </div>
            <div className="desktop-vnc-placeholder-actions">
              <Button size="sm" onClick={() => void reconnectVnc()}>
                <RefreshCw size={12} /> 重连 VNC
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export function DesktopRuntimeCard() {
  const online = useDesktop((state) => state.online)
  const bridge = useDesktop((state) => state.bridge)
  const checked = bridge.checked
  const bridgeOk = bridge.ready && bridge.vncOk
  const eventOk = bridge.ready && bridge.sseOk

  return (
    <div className="runtime-card desktop-runtime-card">
      <div className="runtime-row">
        <span className={cn('runtime-dot', online ? 'is-ok' : 'is-down')} />
        <span className="runtime-label">:99 桌面 Claude</span>
        <span className="runtime-value">{online ? '在线' : checked ? '离线' : '检测中'}</span>
      </div>
      <div className="runtime-row">
        <span className={cn('runtime-dot', bridge.starting ? 'is-warn' : bridgeOk ? 'is-ok' : 'is-warn')} />
        <span className="runtime-label">桌面桥 / VNC</span>
        <span className="runtime-value">
          {bridge.starting ? '启动中' : bridgeOk ? '就绪' : bridge.ready ? '等待 VNC' : '未启动'}
        </span>
      </div>
      <div className="runtime-row">
        <span className={cn('runtime-dot', eventOk ? 'is-ok' : 'is-warn')} />
        <span className="runtime-label">AT-SPI · OCR · 剪贴板</span>
        <span className="runtime-value">{eventOk ? '原样保留' : '待连接'}</span>
      </div>
      <div className="runtime-note">
        {bridgeOk ? (
          <>
            <Check size={11} /> 第二通道独立运行 · 不影响 CLI
          </>
        ) : (
          <>
            <WifiOff size={11} /> 进入桌面通道时按需启动旧版链路
          </>
        )}
      </div>
    </div>
  )
}