import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Group, Panel, Separator } from 'react-resizable-panels'
import { toast } from 'sonner'
import {
  ArrowDown,
  ArrowUp,
  CircleAlert,
  ClipboardPaste,
  Dices,
  Eraser,
  Eye,
  EyeOff,
  Folder,
  Languages,
  LoaderCircle,
  Monitor,
  MonitorOff,
  PanelLeftClose,
  PanelLeftOpen,
  PlugZap,
  RefreshCw,
  ScanText,
  Settings2,
  ShieldCheck,
  Sparkles,
  SquarePen,
  Terminal,
  UserRound,
  WifiOff,
  X,
} from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { useDesktop, DESKTOP_ENABLED_KEY, GRAB_MODE_LAST_KEY } from '../store/useDesktop'
import { readStringPref, writeBoolPref, writeStringPref } from '../lib/ui-prefs'
import { matchesHotkey } from '../lib/hotkey'
import {
  fetchDesktopAiTopic,
  setDesktopServices,
  type DesktopGrabMode,
  type DesktopSendMode,
  type DesktopTypeSpeed,
} from '../lib/desktop'
import { cn } from '../lib/utils'
import type { DisplayMode } from '../types'
import { Button } from './ui/Button'
import { Switch } from './ui/Switch'
import { Tooltip } from './ui/Tooltip'
import { ClaudeBrandIcon } from './ClaudeBrandIcon'
import { DesktopMessageItem } from './desktop/DesktopMessageItem'
import { DesktopScreenPaneView, ExpandedScreenOverlay } from './desktop/DesktopScreenPane'

const GRAB_MODES: Array<{ value: 'hybrid' | 'a11y' | 'auto-copy' | 'ocr'; short: string; hint: string }> = [
  { value: 'hybrid', short: '混合', hint: '直读优先，缺时自动点拷并监听剪贴板' },
  { value: 'a11y', short: '直读', hint: '仅 AT-SPI 事件流与剪贴板，不动鼠标' },
  { value: 'auto-copy', short: '点拷', hint: '仅拟人点击复制按钮，保留完整格式' },
  { value: 'ocr', short: '译屏', hint: '仅本机画面实时译屏，不碰桌面进程' },
]

const TYPE_SPEED_OPTIONS: Array<{ value: DesktopTypeSpeed; label: string; title: string }> = [
  { value: 'slow', label: '慢速', title: '拟人打字慢速（68ms 基准间隔）' },
  { value: 'natural', label: '自然', title: '拟人打字自然节奏（38ms 基准间隔，推荐）' },
  { value: 'fast', label: '稍快', title: '拟人打字稍快（22ms 基准间隔）' },
]

const SEND_MODE_OPTIONS: Array<{ value: DesktopSendMode; label: string; short: string; title: string }> = [
  { value: 'bg-x99', label: '后台 :99 无感', short: ':99 真实桌面', title: '后台 :99 无感输入：不抢焦点、不碰 Windows 剪贴板' },
  { value: 'wsl-type', label: '前台 WSLg', short: 'WSLg 前台', title: '通过 Windows 原生 type-claude.exe 输入到前台 WSLg 窗口' },
  { value: 'clipboard', label: '仅复制英文', short: '复制英文', title: '默认安全模式：仅改写为美式英文并写入剪贴板，不自动输入、不自动发送' },
]

function normalizeCoreGrabMode(mode: DesktopGrabMode): 'hybrid' | 'a11y' | 'auto-copy' | 'ocr' {
  if (mode === 'a11y' || mode === 'sse') return 'a11y'
  if (mode === 'auto-copy') return 'auto-copy'
  if (mode === 'ocr' || mode === 'vision' || mode === 'rapid+llm' || mode === 'rapid') return 'ocr'
  return 'hybrid'
}

function grabButtonLabel(mode: DesktopGrabMode) {
  if (mode === 'auto-copy') return '立即点拷'
  if (mode === 'a11y' || mode === 'sse') return '直读一次'
  if (mode === 'ocr' || mode === 'vision' || mode === 'rapid+llm' || mode === 'rapid') return '抓图识别'
  return '抓一次'
}

function grabButtonTitle(mode: DesktopGrabMode) {
  if (mode === 'auto-copy') return '立即滚到底并拟人点击复制最新回复'
  if (mode === 'a11y' || mode === 'sse') return '通过 AT-SPI 直接读取当前会话最新消息（不动鼠标）'
  if (mode === 'ocr' || mode === 'vision' || mode === 'rapid+llm' || mode === 'rapid') return '滚动截长图并用 RapidOCR + 模型整理 Markdown 写入聊天框'
  return '优先直读，失败自动拟人点拷，仍失败再 OCR 兜底'
}

function desktopBusyState(state?: string) {
  return state === 'typing' || state === 'generating' || state === 'switching'
}

function DesktopTranslateMenu() {
  const bridge = useDesktop((state) => state.bridge)
  const actionBusy = useDesktop((state) => state.actionBusy)
  const grabMode = useDesktop((state) => state.grabMode)
  const setGrabMode = useDesktop((state) => state.setGrabMode)
  const typeSpeed = useDesktop((state) => state.typeSpeed)
  const setTypeSpeed = useDesktop((state) => state.setTypeSpeed)
  const sendMode = useDesktop((state) => state.sendMode)
  const setSendMode = useDesktop((state) => state.setSendMode)
  const a11yEnabled = useDesktop((state) => state.a11yEnabled)
  const a11yBusy = useDesktop((state) => state.a11yBusy)
  const setA11yEnabled = useDesktop((state) => state.setA11yEnabled)
  const grabReply = useDesktop((state) => state.grabReply)
  const translatingAll = useDesktop((state) => state.translatingAll)
  const translateProgress = useDesktop((state) => state.translateProgress)
  const translateAllMessages = useDesktop((state) => state.translateAllMessages)
  const translateClipboard = useDesktop((state) => state.translateClipboard)
  const pasteToX99 = useDesktop((state) => state.pasteToX99)
  const clearTranslationHistory = useDesktop((state) => state.clearTranslationHistory)
  const hasActiveSession = useDesktop((state) => Boolean(state.activeUuid))
  const [menuOpen, setMenuOpen] = useState(false)
  const menuWrapRef = useRef<HTMLDivElement>(null)
  const [selectedGrabMode, setSelectedGrabMode] = useState<'hybrid' | 'a11y' | 'auto-copy' | 'ocr'>(() => {
    if (grabMode !== 'off') return normalizeCoreGrabMode(grabMode)
    const savedLast = readStringPref(GRAB_MODE_LAST_KEY)
    if (savedLast) return normalizeCoreGrabMode(savedLast as DesktopGrabMode)
    return 'hybrid'
  })

  useEffect(() => {
    if (grabMode !== 'off') {
      const normalized = normalizeCoreGrabMode(grabMode)
      setSelectedGrabMode(normalized)
      writeStringPref(GRAB_MODE_LAST_KEY, normalized)
    }
  }, [grabMode])

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  return (
    <div className="desktop-menu-wrap" ref={menuWrapRef}>
      <Tooltip content={grabMode === 'off' ? '翻译' : `翻译已开启：${GRAB_MODES.find((m) => m.value === grabMode)?.short ?? grabMode}`}>
        <button
          type="button"
          className={cn('icon-btn', (grabMode !== 'off' || menuOpen) && 'is-active')}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label="桌面翻译"
          onClick={() => setMenuOpen((open) => !open)}
        >
          {translatingAll || actionBusy === 'ocr-read' || actionBusy === 'auto-copy-now' || actionBusy === 'reload-messages' || actionBusy === 'clear-history' ? (
            <LoaderCircle size={15} className="animate-spin" />
          ) : (
            <Languages size={16} />
          )}
        </button>
      </Tooltip>

      {menuOpen && (
        <div className="desktop-menu-popover" role="menu" aria-label="桌面翻译菜单">
          <div className="desktop-menu-head">
            <div className="desktop-menu-head-title">
              <Languages size={14} className={grabMode !== 'off' ? 'is-accent' : 'opacity-60'} />
              <span>桌面翻译</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={grabMode !== 'off'}
              aria-label="开关桌面翻译"
              disabled={!bridge.ready || Boolean(actionBusy)}
              className={cn('desktop-switch', grabMode !== 'off' && 'is-on')}
              onClick={() => {
                const next = grabMode === 'off' ? selectedGrabMode : 'off'
                void setGrabMode(next)
              }}
            >
              <span className="desktop-switch-thumb" />
            </button>
          </div>

          <div className="desktop-mode-grid" role="group" aria-label="回复抓取模式">
            {GRAB_MODES.map((item) => {
              const selected = selectedGrabMode === item.value
              const active = grabMode !== 'off' && normalizeCoreGrabMode(grabMode) === item.value
              return (
                <button
                  key={item.value}
                  type="button"
                  disabled={!bridge.ready || Boolean(actionBusy)}
                  className={cn('desktop-mode-pill', selected && 'is-selected', active && 'is-on')}
                  onClick={() => {
                    setSelectedGrabMode(item.value)
                    writeStringPref(GRAB_MODE_LAST_KEY, item.value)
                    void setGrabMode(item.value)
                  }}
                >
                  {item.short}
                </button>
              )
            })}
          </div>

          <p className="desktop-menu-hint">
            {GRAB_MODES.find((item) => item.value === selectedGrabMode)?.hint ?? ''}
          </p>

          <div className="desktop-menu-sep" />

          <div className="desktop-menu-head desktop-menu-subhead">
            <div className="desktop-menu-head-title">
              {a11yEnabled ? <Eye size={14} className="is-accent" /> : <EyeOff size={14} className="opacity-60" />}
              <span>AT-SPI 直读</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={a11yEnabled}
              aria-label="开关 AT-SPI 直读"
              disabled={a11yBusy || Boolean(actionBusy)}
              className={cn('desktop-switch', a11yEnabled && 'is-on')}
              onClick={() => void setA11yEnabled(!a11yEnabled)}
            >
              <span className="desktop-switch-thumb" />
            </button>
          </div>

          <div className="desktop-menu-sep" />

          <div className="desktop-menu-label">打字节奏</div>
          <div className="desktop-mode-grid is-three" role="group" aria-label="打字节奏">
            {TYPE_SPEED_OPTIONS.map((item) => (
              <Tooltip key={item.value} content={item.title}>
                <button
                  type="button"
                  disabled={Boolean(actionBusy)}
                  aria-pressed={typeSpeed === item.value}
                  className={cn('desktop-mode-pill', typeSpeed === item.value && 'is-selected is-on')}
                  onClick={() => setTypeSpeed(item.value)}
                >
                  {item.label}
                </button>
              </Tooltip>
            ))}
          </div>

          <div className="desktop-menu-label">发送方式</div>
          <div className="desktop-mode-grid is-three" role="group" aria-label="发送方式">
            {SEND_MODE_OPTIONS.map((item) => (
              <Tooltip key={item.value} content={item.title}>
                <button
                  type="button"
                  disabled={Boolean(actionBusy)}
                  aria-pressed={sendMode === item.value}
                  className={cn('desktop-mode-pill', sendMode === item.value && 'is-selected is-on')}
                  onClick={() => setSendMode(item.value)}
                >
                  {item.label}
                </button>
              </Tooltip>
            ))}
          </div>

          <div className="desktop-menu-sep" />

          <Tooltip content={grabButtonTitle(grabMode)}>
            <button
              type="button"
              role="menuitem"
              className="desktop-menu-item"
              disabled={!bridge.ready || Boolean(actionBusy) || (grabMode !== 'off' && grabMode !== 'sse' && !hasActiveSession)}
              onClick={() => {
                setMenuOpen(false)
                void grabReply()
              }}
            >
              <ScanText size={14} />
              <span>{grabButtonLabel(grabMode)}</span>
            </button>
          </Tooltip>

          <button
            type="button"
            role="menuitem"
            className="desktop-menu-item"
            disabled={!bridge.ready || !hasActiveSession || translatingAll || Boolean(actionBusy)}
            onClick={() => {
              setMenuOpen(false)
              void translateAllMessages()
            }}
          >
            <Sparkles size={14} />
            <span>{translatingAll ? translateProgress || '翻译中…' : '译当前会话'}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="desktop-menu-item"
            disabled={!bridge.ready || Boolean(actionBusy)}
            onClick={() => {
              setMenuOpen(false)
              void translateClipboard()
            }}
          >
            <Languages size={14} />
            <span>译剪贴板</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="desktop-menu-item"
            disabled={!bridge.ready || Boolean(actionBusy)}
            onClick={() => {
              setMenuOpen(false)
              void pasteToX99()
            }}
          >
            <ClipboardPaste size={14} />
            <span>粘入 :99 输入框</span>
          </button>

          <div className="desktop-menu-sep" />

          <Tooltip content="清空右侧中文翻译记录（不删除 :99 会话）">
            <button
              type="button"
              role="menuitem"
              className="desktop-menu-item is-danger"
              disabled={!bridge.ready || Boolean(actionBusy)}
              onClick={() => {
                setMenuOpen(false)
                void clearTranslationHistory()
              }}
            >
              <Eraser size={14} />
              <span>清空中文记录</span>
            </button>
          </Tooltip>
        </div>
      )}
    </div>
  )
}

export function DesktopTopBar() {
  const sidebarOpen = useWorkbench((state) => state.sidebarOpen)
  const setSidebarOpen = useWorkbench((state) => state.setSidebarOpen)
  const settings = useWorkbench((state) => state.settings)
  const updateSettings = useWorkbench((state) => state.updateSettings)
  const setSettingsOpen = useWorkbench((state) => state.setSettingsOpen)

  const activeTitle = useDesktop((state) => state.activeTitle)
  const activeNameZh = useDesktop((state) => state.activeNameZh)
  const online = useDesktop((state) => state.online)
  const bridge = useDesktop((state) => state.bridge)
  const desktopStatus = useDesktop((state) => state.desktopStatus)
  const sending = useDesktop((state) => state.sending)
  const screenOpen = useDesktop((state) => state.screenOpen)
  const setScreenOpen = useDesktop((state) => state.setScreenOpen)

  if (!settings) return <header className="topbar" />

  const state = desktopStatus?.state
  const busy = desktopBusyState(state) || sending
  const label = bridge.starting
    ? '启动中…'
    : !bridge.ready
      ? '未启动'
      : state === 'typing'
        ? '输入中'
        : state === 'generating'
          ? '等待回复'
          : state === 'switching'
            ? '切换中'
            : online
              ? '在线'
              : '离线'
  const displayTitle = activeNameZh || activeTitle || '桌面 Claude'
  const originalTitle = activeNameZh && activeTitle && activeNameZh !== activeTitle ? activeTitle : ''

  return (
    <header className="topbar desktop-topbar">
      <div className="topbar-left">
        <Tooltip content={sidebarOpen ? '收起侧栏' : '展开侧栏'}>
          <button type="button" className="icon-btn" onClick={() => setSidebarOpen(!sidebarOpen)}>
            {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
          </button>
        </Tooltip>
        <div className="topbar-title-wrap">
          <Tooltip content={originalTitle ? `原名：${originalTitle}` : '桌面会话'}>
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
        <Tooltip content={screenOpen ? '隐藏右侧画面' : '显示右侧画面'}>
          <button
            type="button"
            className={cn('icon-btn', screenOpen && 'is-active')}
            aria-pressed={screenOpen}
            onClick={() => setScreenOpen(!screenOpen)}
          >
            {screenOpen ? <Monitor size={16} /> : <MonitorOff size={16} />}
          </button>
        </Tooltip>
        <Tooltip content="设置">
          <button type="button" className="icon-btn" onClick={() => setSettingsOpen(true)}>
            <Settings2 size={16} />
          </button>
        </Tooltip>
      </div>
    </header>
  )
}

function useDesktopBridgePolling(active: boolean, bridgeReady: boolean, bridgeVncOk: boolean) {
  useEffect(() => {
    if (!active) return
    // Bridge health polling is centralized in SidebarRuntimeCard; keep only light session sync here.
    const sessionsTimer = window.setInterval(() => {
      const state = useDesktop.getState()
      if (!state.bridge.ready || state.sessionsLoading || state.sending || document.visibilityState === 'hidden') return
      void state.refreshSessions({ local: true, silent: true })
    }, 15_000)
    return () => {
      window.clearInterval(sessionsTimer)
    }
  }, [active, bridgeReady, bridgeVncOk])
}

export function DesktopRuntimeBridge({ forceActive = false }: { forceActive?: boolean }) {
  const channel = useDesktop((state) => state.channel)
  const screenOpen = useDesktop((state) => state.screenOpen)
  const activate = useDesktop((state) => state.activate)
  const deactivate = useDesktop((state) => state.deactivate)
  const bridgeReady = useDesktop((state) => state.bridge.ready)
  const bridgeVncOk = useDesktop((state) => state.bridge.vncOk)
  const eventState = useDesktop((state) => state.eventState)
  const refreshBridgeStatus = useDesktop((state) => state.refreshBridgeStatus)
  const screenExpanded = useDesktop((state) => state.screenExpanded)
  const setScreenExpanded = useDesktop((state) => state.setScreenExpanded)
  const setScreenPoppedOut = useDesktop((state) => state.setScreenPoppedOut)
  const setScreenTopmost = useDesktop((state) => state.setScreenTopmost)
  const setQuickComposerHotkeyStatus = useDesktop((state) => state.setQuickComposerHotkeyStatus)
  const setQuickComposerOpen = useDesktop((state) => state.setQuickComposerOpen)
  const toggleQuickComposer = useDesktop((state) => state.toggleQuickComposer)
  // The desktop bridge is shared by both channels: desktop chat needs it, and
  // CLI keeps working as soon as the shared :99 screen panel is open.
  const active = forceActive || channel === 'desktop' || screenOpen

  useEffect(() => {
    if (!active) return
    void activate()
    return () => deactivate()
  }, [active, activate, deactivate])

  useDesktopBridgePolling(active, bridgeReady, bridgeVncOk)

  // Standalone ?window=screen does not mount SidebarRuntimeCard; keep a passive reconnect check
  // so recovering from a server/bridge restart restores :99 automatically without waking stopped services.
  useEffect(() => {
    if (!forceActive) return
    let lastRefresh = Date.now()
    const checkNow = () => {
      const state = useDesktop.getState()
      if (state.bridge.starting) return
      void refreshBridgeStatus()
    }
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'hidden') return
      const now = Date.now()
      if (now - lastRefresh < 2500) return
      lastRefresh = now
      checkNow()
    }
    const degraded = !bridgeReady || !bridgeVncOk || eventState !== 'open'
    const timer = degraded
      ? window.setInterval(() => {
          if (document.visibilityState === 'hidden') return
          checkNow()
        }, 3000)
      : null
    window.addEventListener('focus', onFocusOrVisible)
    document.addEventListener('visibilitychange', onFocusOrVisible)
    return () => {
      if (timer !== null) window.clearInterval(timer)
      window.removeEventListener('focus', onFocusOrVisible)
      document.removeEventListener('visibilitychange', onFocusOrVisible)
    }
  }, [forceActive, bridgeReady, bridgeVncOk, eventState, refreshBridgeStatus])

  // Listen to native WebView2 messages (companion window lifecycle, topmost state, customizable hotkey).
  useEffect(() => {
    const wv = (window as unknown as {
      chrome?: {
        webview?: {
          addEventListener?: (type: string, cb: (event: { data: unknown }) => void) => void
          removeEventListener?: (type: string, cb: (event: { data: unknown }) => void) => void
          postMessage?: (msg: unknown) => void
        }
      }
    }).chrome?.webview
    if (!wv?.addEventListener) return
    const onMessage = (event: { data: unknown }) => {
      const payload = event.data as {
        type?: string
        source?: string
        screenPoppedOut?: boolean
        topmost?: boolean
        hotkey?: string
        registered?: boolean
      } | null
      if (!payload || typeof payload !== 'object') return
      if (payload.type === 'page-state' && typeof payload.screenPoppedOut === 'boolean') {
        setScreenPoppedOut(payload.screenPoppedOut)
      } else if (payload.type === 'screen-topmost' && typeof payload.topmost === 'boolean') {
        setScreenTopmost(payload.topmost)
      } else if (payload.type === 'quick-composer-toggle') {
        if (document.body.dataset.hotkeyRecording !== '1') {
          const fromNative = payload.source === 'wslg-native'
          useDesktop.getState().setQuickComposerSource(fromNative ? 'wslg-native' : 'default')
          if (fromNative) useDesktop.getState().setWslgNativeActive(true)
          toggleQuickComposer()
        }
      } else if (payload.type === 'quick-composer-open') {
        if (document.body.dataset.hotkeyRecording !== '1') {
          const fromNative = payload.source === 'wslg-native'
          useDesktop.getState().setQuickComposerSource(fromNative ? 'wslg-native' : 'default')
          if (fromNative) useDesktop.getState().setWslgNativeActive(true)
          setQuickComposerOpen(true)
        }
      } else if (payload.type === 'quick-hotkey-status' && typeof payload.hotkey === 'string') {
        setQuickComposerHotkeyStatus(
          payload.hotkey,
          typeof payload.registered === 'boolean' ? payload.registered : null,
        )
      }
    }
    wv.addEventListener('message', onMessage)
    wv.postMessage?.({ type: 'get-quick-hotkey' })
    if (forceActive) {
      wv.postMessage?.({ type: 'screen-ready' })
    }
    return () => wv.removeEventListener?.('message', onMessage)
  }, [forceActive, setScreenPoppedOut, setScreenTopmost, setQuickComposerHotkeyStatus, setQuickComposerOpen, toggleQuickComposer])

  // Highest-priority JS capture-phase shortcut (also serves browser / CDP mode).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (document.body.dataset.hotkeyRecording === '1') return
      if (matchesHotkey(event, useDesktop.getState().quickComposerHotkey)) {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation?.()
        toggleQuickComposer()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [toggleQuickComposer])

  useEffect(() => {
    if (!screenExpanded) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setScreenExpanded(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [screenExpanded, setScreenExpanded])

  return !forceActive && screenOpen && screenExpanded ? (
    <ExpandedScreenOverlay translateMenu={<DesktopTranslateMenu />} />
  ) : null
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

  useDesktopBridgePolling(true, bridgeReady, bridgeVncOk)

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
        <Panel id="desktop-chat" className="desktop-chat-panel" defaultSize="44%" minSize="0px" style={{ overflow: 'hidden' }}>
          <DesktopChatPane />
        </Panel>
        {screenOpen && (
          <>
            <Separator
              className="resize-sep resize-sep-vertical"
              aria-label="拖动调整对话 / VNC 宽度（VNC 原生最大 1600px）"
            />
            <Panel id="desktop-screen" defaultSize="56%" minSize="30%" maxSize="1600px" style={{ overflow: 'hidden' }}>
              <DesktopScreenPane showStartCta={false} />
            </Panel>
          </>
        )}
      </Group>
      {screenOpen && screenExpanded && (
        <ExpandedScreenOverlay translateMenu={<DesktopTranslateMenu />} />
      )}
    </div>
  )
}

export function DesktopChatPane() {
  const messages = useDesktop((state) => state.messages)
  const activeUuid = useDesktop((state) => state.activeUuid)
  const activeTitle = useDesktop((state) => state.activeTitle)
  const activeNameZh = useDesktop((state) => state.activeNameZh)
  const messagesLoading = useDesktop((state) => state.messagesLoading)
  const messagesError = useDesktop((state) => state.messagesError)
  const bridge = useDesktop((state) => state.bridge)
  const online = useDesktop((state) => state.online)
  const a11yEnabled = useDesktop((state) => state.a11yEnabled)
  const desktopStatus = useDesktop((state) => state.desktopStatus)
  const newChatBusy = useDesktop((state) => state.newChatBusy)
  const newChat = useDesktop((state) => state.newChat)
  const ensureBridge = useDesktop((state) => state.ensureBridge)
  const reloadMessages = useDesktop((state) => state.reloadMessages)
  const openSession = useDesktop((state) => state.openSession)
  const refreshSessions = useDesktop((state) => state.refreshSessions)
  const remoteActiveUuid = useDesktop((state) => state.remoteActiveUuid)
  const sessions = useDesktop((state) => state.sessions)
  const meta = useDesktop((state) => state.meta)
  const modeSwitching = useDesktop((state) => state.modeSwitching)
  const setDesktopMode = useDesktop((state) => state.setDesktopMode)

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
        <div className="desktop-chat-meta-right">
          {runtimeLabel && (
            <span className="desktop-chat-runtime">{runtimeLabel}</span>
          )}
          <div className="desktop-scale-switch desktop-claude-mode-switch" role="group" aria-label=":99 Claude 模式">
            {(['chat', 'code'] as const).map((mode) => {
              const label = mode === 'chat' ? 'Chat' : 'Code'
              const isActive = a11yEnabled && meta.mode === mode
              return (
                <Tooltip
                  key={mode}
                  content={
                    !a11yEnabled
                      ? 'AT-SPI 已关闭，无法自动定位 :99 模式按钮'
                      : isActive
                        ? `当前处于 :99 ${label} 模式`
                        : `拟人点击切换 :99 真实 Claude 窗口到 ${label} 模式`
                  }
                >
                  <button
                    type="button"
                    disabled={!bridge.ready || !a11yEnabled || modeSwitching}
                    aria-pressed={isActive}
                    className={cn('desktop-scale-btn', isActive && 'is-active')}
                    onClick={() => void setDesktopMode(mode)}
                  >
                    {modeSwitching && !isActive ? (
                      <LoaderCircle size={10} className="animate-spin" />
                    ) : (
                      label
                    )}
                  </button>
                </Tooltip>
              )
            })}
          </div>
        </div>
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
        <div className="desktop-empty-title">正在启动桌面服务…</div>
        <div className="desktop-empty-desc">首次启动需要几秒钟，完成后即可继续对话。</div>
      </div>
    )
  }

  if (!bridge.ready) {
    return (
      <div className="desktop-empty-card">
        <div className="desktop-empty-icon desktop-empty-icon-warn">
          <PlugZap size={20} />
        </div>
        <div className="desktop-empty-title">桌面服务尚未启动</div>
        <div className="desktop-empty-desc">
          {bridge.error || error || '开启桌面版后即可同步会话。'}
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
        <div className="desktop-empty-desc">{online ? '正在同步桌面会话…' : '正在等待 Claude Desktop 就绪…'}</div>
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
          <ClaudeBrandIcon size={22} />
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
        {online ? <ClaudeBrandIcon size={22} /> : <WifiOff size={20} />}
      </div>
      <div className="desktop-empty-title">{online ? '桌面 Claude 已连接' : '等待桌面 Claude 就绪'}</div>
      <div className="desktop-empty-desc">
        {online
          ? '选择左侧会话，或新建桌面对话。'
          : '桌面服务已启动，Claude Desktop 就绪后会自动显示会话。'}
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

function DesktopComposer() {
  const draft = useDesktop((state) => state.draft)
  const setDraft = useDesktop((state) => state.setDraft)
  const sending = useDesktop((state) => state.sending)
  const sendError = useDesktop((state) => state.sendError)
  const clearSendError = useDesktop((state) => state.clearSendError)
  const sendMessage = useDesktop((state) => state.sendMessage)
  const desktopStatus = useDesktop((state) => state.desktopStatus)
  const bridge = useDesktop((state) => state.bridge)
  const typeSpeed = useDesktop((state) => state.typeSpeed)
  const sendMode = useDesktop((state) => state.sendMode)
  const meta = useDesktop((state) => state.meta)
  const metaLoading = useDesktop((state) => state.metaLoading)
  const a11yEnabled = useDesktop((state) => state.a11yEnabled)
  const refreshMeta = useDesktop((state) => state.refreshMeta)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [topicBusy, setTopicBusy] = useState(false)

  const runtimeState = desktopStatus?.state
  const busy = sending || desktopBusyState(runtimeState)
  const disabled = !bridge.ready || busy
  const sendModeOption = SEND_MODE_OPTIONS.find((item) => item.value === sendMode) || SEND_MODE_OPTIONS[2]
  const speedLabel = TYPE_SPEED_OPTIONS.find((item) => item.value === typeSpeed)?.label || '自然'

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

  async function loadAiTopic() {
    if (topicBusy || busy || !bridge.ready) return
    setTopicBusy(true)
    try {
      const data = await fetchDesktopAiTopic()
      setDraft(data.zhPrompt)
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el) return
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      })
      const source = data.source ? `${data.source}${data.sourceTitle ? ` · ${data.sourceTitle}` : ''}` : ''
      toast.success(source ? `已填入美国 AI 热点：${source.slice(0, 72)}` : '已填入美国 AI 热点开场白')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '抓取 AI 热点失败')
    } finally {
      setTopicBusy(false)
    }
  }

  const placeholder = !bridge.ready
    ? '桌面服务未启动'
    : sending
      ? '正在处理…'
      : runtimeState === 'typing'
        ? '正在输入…'
        : runtimeState === 'generating'
          ? '等待 Claude 回复…'
          : sendMode === 'clipboard'
            ? '输入你想说的话，自动生成英文'
            : '输入你想对桌面 Claude 说的话…'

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
            <div className="desktop-composer-left">
              <Tooltip content="抓取今日美国 AI / 科技热点（HN / TechCrunch / The Verge），生成一句工程师视角的开场白填入输入框">
                <button
                  type="button"
                  className="desktop-topic-btn"
                  disabled={disabled || topicBusy}
                  onClick={() => void loadAiTopic()}
                >
                  {topicBusy ? <LoaderCircle size={12} className="animate-spin" /> : <Dices size={12} />}
                  <span>{topicBusy ? '抓热点中…' : 'AI 热点'}</span>
                </button>
              </Tooltip>
              <div className="composer-pipeline">
                <span>中文</span>
                <span className="composer-arrow">→</span>
                <span>English</span>
              </div>
            </div>
            <Tooltip content={busy ? '正在处理中' : sendMode === 'clipboard' ? '改写并复制美式英文 (Enter)' : `发送到 :99 (Enter) · ${speedLabel}节奏`}>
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
        <div className="composer-underbar desktop-composer-foot" aria-label="桌面 Claude 当前环境">
          <div className="desktop-composer-foot-left">
            <Tooltip content={meta.folder ? `当前目录：${meta.folder}` : '当前目录'}>
              <span className={cn('desktop-foot-chip', meta.folder && 'is-folder')}>
                <Folder size={13} className="desktop-folder-icon" />
                <span className="desktop-foot-ellipsis">
                  {meta.folder || (bridge.ready ? '桌面会话' : '未连接')}
                </span>
              </span>
            </Tooltip>
            {meta.model && (
              <Tooltip content={`当前模型：${meta.model}`}>
                <span className="desktop-foot-chip">
                  <Sparkles size={12} />
                  <span className="desktop-foot-ellipsis">{meta.model}</span>
                </span>
              </Tooltip>
            )}
            {meta.permissionMode && (
              <Tooltip content={`权限模式：${meta.permissionMode}`}>
                <span className="desktop-foot-chip">
                  <ShieldCheck size={12} />
                  <span className="desktop-foot-ellipsis">{meta.permissionMode}</span>
                </span>
              </Tooltip>
            )}
          </div>
          <div className="desktop-composer-foot-right">
            {meta.account && (
              <Tooltip content={`当前账号：${meta.account}`}>
                <span className="desktop-foot-chip is-muted">
                  <UserRound size={11} />
                  <span className="desktop-foot-ellipsis">{meta.account}</span>
                </span>
              </Tooltip>
            )}
            <Tooltip content="刷新状态">
              <button
                type="button"
                className="desktop-foot-refresh"
                aria-label="刷新状态"
                disabled={!bridge.ready || !a11yEnabled || metaLoading}
                onClick={() => void refreshMeta(true)}
              >
                <RefreshCw size={11} className={cn(metaLoading && 'animate-spin')} />
              </button>
            </Tooltip>
          </div>
        </div>
      </div>
    </div>
  )
}

export function DesktopScreenPane({
  standalone = false,
  showStartCta = true,
}: {
  standalone?: boolean
  showStartCta?: boolean
}) {
  return <DesktopScreenPaneView standalone={standalone} showStartCta={showStartCta} translateMenu={<DesktopTranslateMenu />} />
}

export function DesktopRuntimeCard() {
  const online = useDesktop((state) => state.online)
  const bridge = useDesktop((state) => state.bridge)
  const refreshBridgeStatus = useDesktop((state) => state.refreshBridgeStatus)
  const live = bridge.ready && (bridge.vncOk || bridge.sseOk || bridge.controlOk)
  const [powered, setPowered] = useState(live)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!busy) setPowered(live)
  }, [live, busy])

  async function togglePower() {
    if (busy) return
    const next = !powered
    setBusy(true)
    try {
      await setDesktopServices(next ? 'start' : 'stop')
      if (next) {
        for (let attempt = 0; attempt < 10; attempt += 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 700))
          const status = await refreshBridgeStatus()
          if (status.ready && status.vncOk) {
            useDesktop.setState({ vncNonce: Date.now() })
            break
          }
        }
        setPowered(true)
        writeBoolPref(DESKTOP_ENABLED_KEY, true)
        toast.success('noVNC 与桌面桥接已连接')
      } else {
        await new Promise((resolve) => window.setTimeout(resolve, 500))
        await refreshBridgeStatus()
        useDesktop.getState().clearLiveOcr()
        useDesktop.setState({
          bridge: { ...useDesktop.getState().bridge, vncOk: false, sseOk: false, controlOk: false },
        })
        setPowered(false)
        writeBoolPref(DESKTOP_ENABLED_KEY, false)
        toast.success('已关闭 noVNC 与桥接（Claude Desktop 窗口保持运行）')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '切换 noVNC 与桥接失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="runtime-card runtime-card-switch">
      <div className="runtime-switch-row">
        <span className={cn('runtime-dot', busy ? 'is-warn' : powered && online ? 'is-ok' : powered ? 'is-warn' : 'is-down')} />
        <div className="runtime-switch-copy">
          <span className="runtime-label">noVNC 画面</span>
          <span className="runtime-sub">{busy ? '处理中…' : powered ? '已连接' : '已关闭'}</span>
        </div>
        <Switch
          checked={powered}
          aria-label="开关桌面版 noVNC"
          disabled={busy}
          onCheckedChange={() => void togglePower()}
        />
      </div>
    </div>
  )
}