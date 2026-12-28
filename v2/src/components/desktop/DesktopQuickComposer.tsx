import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { ArrowUp, Check, CircleAlert, Copy, Dices, GripVertical, LoaderCircle, PlugZap, X } from 'lucide-react'
import { useDesktop, type QuickComposerSource } from '../../store/useDesktop'
import { fetchDesktopAiTopic } from '../../lib/desktop'
import { cn } from '../../lib/utils'
import { Tooltip } from '../ui/Tooltip'

const SPEED_LABELS: Record<string, string> = {
  slow: '慢速',
  natural: '自然',
  fast: '稍快',
}

const PORTAL_OFFSET_KEY = 'claude-zh:quick-composer-offset'

interface PortalOffset {
  dx: number
  dy: number
}

function readPortalOffset(): PortalOffset {
  try {
    const raw = window.localStorage.getItem(PORTAL_OFFSET_KEY)
    if (!raw) return { dx: 0, dy: 0 }
    const parsed = JSON.parse(raw) as Partial<PortalOffset>
    if (typeof parsed.dx === 'number' && typeof parsed.dy === 'number' && Number.isFinite(parsed.dx) && Number.isFinite(parsed.dy)) {
      return { dx: parsed.dx, dy: parsed.dy }
    }
  } catch {
    // ignore
  }
  return { dx: 0, dy: 0 }
}

function savePortalOffset(offset: PortalOffset | null) {
  try {
    if (!offset || (offset.dx === 0 && offset.dy === 0)) window.localStorage.removeItem(PORTAL_OFFSET_KEY)
    else window.localStorage.setItem(PORTAL_OFFSET_KEY, JSON.stringify(offset))
  } catch {
    // ignore
  }
}

function clampPortalOffset(offset: PortalOffset, cardEl: HTMLElement | null): PortalOffset {
  if (typeof window === 'undefined') return offset
  const w = cardEl?.offsetWidth || Math.min(600, window.innerWidth - 32)
  const h = cardEl?.offsetHeight || 104
  const bottomPad = Math.max(28, window.innerHeight * 0.06)
  const maxDx = Math.max(0, (window.innerWidth - w) / 2 - 12)
  const minDy = -(window.innerHeight - bottomPad - h - 12)
  const maxDy = Math.max(0, bottomPad - 12)
  return {
    dx: Math.round(Math.min(Math.max(offset.dx, -maxDx), maxDx)),
    dy: Math.round(Math.min(Math.max(offset.dy, minDy), maxDy)),
  }
}

function isBusyState(state?: string) {
  return state === 'typing' || state === 'generating' || state === 'switching'
}

/**
 * Floating hotkey-invoked Desktop Claude composer (customizable, default Ctrl+T).
 * Works across CLI mode, Desktop mode, inside the detached :99 screen window,
 * and even when focus was trapped inside the :99 noVNC iframe.
 */
function postHostMessage(msg: unknown) {
  const wv = (window as unknown as { chrome?: { webview?: { postMessage?: (msg: unknown) => void } } }).chrome?.webview
  wv?.postMessage?.(msg)
}

export function DesktopQuickComposer({
  standalone = false,
  onSubmittedInStandalone,
}: {
  standalone?: boolean
  onSubmittedInStandalone?: () => void
}) {
  const open = useDesktop((state) => state.quickComposerOpen)
  const setOpen = useDesktop((state) => state.setQuickComposerOpen)
  const quickComposerSource = useDesktop((state) => state.quickComposerSource)
  const quickComposerTargetHwnd = useDesktop((state) => state.quickComposerTargetHwnd)
  const quickComposerTargetTitle = useDesktop((state) => state.quickComposerTargetTitle)
  const quickComposerAction = useDesktop((state) => state.quickComposerAction)
  const setQuickComposerTarget = useDesktop((state) => state.setQuickComposerTarget)
  const setQuickComposerAction = useDesktop((state) => state.setQuickComposerAction)
  const setQuickComposerHotkeyStatus = useDesktop((state) => state.setQuickComposerHotkeyStatus)
  const wslgNativeActive = useDesktop((state) => state.wslgNativeActive)
  const draft = useDesktop((state) => state.draft)
  const setDraft = useDesktop((state) => state.setDraft)
  const sending = useDesktop((state) => state.sending)
  const sendError = useDesktop((state) => state.sendError)
  const clearSendError = useDesktop((state) => state.clearSendError)
  const sendMessage = useDesktop((state) => state.sendMessage)
  const sendNativeMessage = useDesktop((state) => state.sendNativeMessage)
  const ensureBridge = useDesktop((state) => state.ensureBridge)
  const bridge = useDesktop((state) => state.bridge)
  const desktopStatus = useDesktop((state) => state.desktopStatus)
  const sendMode = useDesktop((state) => state.sendMode)
  const typeSpeed = useDesktop((state) => state.typeSpeed)

  const dialogRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [topicBusy, setTopicBusy] = useState(false)
  const [copiedFlash, setCopiedFlash] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [portalOffset, setPortalOffset] = useState<PortalOffset>(() => readPortalOffset())
  const dragPointerIdRef = useRef<number | null>(null)
  const portalDragRef = useRef<{ startX: number; startY: number; baseDx: number; baseDy: number; moved: boolean } | null>(null)

  // Standalone overlay listens directly to host WebView2 messages.
  useEffect(() => {
    if (!standalone) return
    const wv = (window as unknown as {
      chrome?: {
        webview?: {
          addEventListener?: (type: string, cb: (event: { data: unknown }) => void) => void
          removeEventListener?: (type: string, cb: (event: { data: unknown }) => void) => void
        }
      }
    }).chrome?.webview
    if (!wv?.addEventListener) return
    const onMessage = (event: { data: unknown }) => {
      const payload = event.data as {
        type?: string
        source?: string
        targetHwnd?: string
        targetTitle?: string
        hotkey?: string
        registered?: boolean
        error?: string
      } | null
      if (!payload || typeof payload !== 'object') return
      if (payload.type === 'quick-composer-open') {
        const src: QuickComposerSource =
          payload.source === 'wslg-browser'
            ? 'wslg-browser'
            : payload.source === 'wslg-native'
              ? 'wslg-native'
              : 'default'
        setQuickComposerTarget({
          source: src,
          targetHwnd: payload.targetHwnd || null,
          targetTitle: payload.targetTitle || '',
        })
        if (src === 'wslg-native') useDesktop.getState().setWslgNativeActive(true)
        if (typeof payload.hotkey === 'string') setQuickComposerHotkeyStatus(payload.hotkey, true)
        setCopiedFlash(false)
        clearSendError()
        setOpen(true)
        const focusNow = () => {
          const el = textareaRef.current
          if (!el || el.disabled || document.activeElement === el) return
          el.focus()
          el.setSelectionRange(el.value.length, el.value.length)
        }
        window.requestAnimationFrame(focusNow)
        window.setTimeout(focusNow, 80)
      } else if (payload.type === 'quick-composer-error' && payload.error) {
        useDesktop.setState({ sendError: payload.error })
        setOpen(true)
      } else if (payload.type === 'quick-hotkey-status' && typeof payload.hotkey === 'string') {
        setQuickComposerHotkeyStatus(payload.hotkey, typeof payload.registered === 'boolean' ? payload.registered : null)
      }
    }
    wv.addEventListener('message', onMessage)
    postHostMessage({ type: 'get-quick-hotkey' })
    return () => wv.removeEventListener?.('message', onMessage)
  }, [standalone, setQuickComposerTarget, setQuickComposerHotkeyStatus, setOpen, clearSendError])

  // Keep the frameless QuickComposerForm snug to the card height as the textarea grows.
  useEffect(() => {
    if (!standalone) return
    const el = dialogRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const report = () => {
      const h = Math.ceil(el.getBoundingClientRect().height)
      if (h > 48) postHostMessage({ type: 'quick-composer-resize', height: h })
    }
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    return () => ro.disconnect()
  }, [standalone, sendError, draft, copiedFlash])

  const isWslgTarget =
    standalone ||
    quickComposerSource === 'wslg-native' ||
    quickComposerSource === 'wslg-browser'
  const isBrowserTarget = quickComposerSource === 'wslg-browser'
  const x99Ready = bridge.ready && Boolean(bridge.vncOk || bridge.sseOk || bridge.controlOk)
  const targetNative = isWslgTarget || (wslgNativeActive && !x99Ready)
  const isClipboardAction = targetNative && quickComposerAction === 'clipboard'
  const canSend = targetNative || x99Ready
  const busy = sending || (!targetNative && isBusyState(desktopStatus?.state))
  const disabled = !canSend || busy
  const targetLabel = isBrowserTarget
    ? '浏览器'
    : targetNative
      ? 'Claude'
      : !canSend
        ? '未启动'
        : sendMode === 'clipboard'
          ? '剪贴板'
          : sendMode === 'wsl-type'
            ? 'WSLg'
            : ':99'
  const speedLabel = SPEED_LABELS[typeSpeed] || '自然'
  const headingText = isBrowserTarget
    ? '输入到 WSLg 浏览器'
    : targetNative
      ? '发送到 WSLg 原生 Claude'
      : '发送到桌面 Claude'

  function closeComposer(restoreFocus = true) {
    if (standalone) {
      setCopiedFlash(false)
      postHostMessage({ type: 'quick-composer-dismiss', restoreFocus })
      return
    }
    setOpen(false)
    if (isWslgTarget) {
      setQuickComposerTarget({ source: 'default', targetHwnd: null, targetTitle: '' })
      postHostMessage({ type: 'quick-composer-dismiss', restoreFocus })
    }
  }

  useEffect(() => {
    if (!open && !standalone) return
    const focusNow = () => {
      const el = textareaRef.current
      if (!el || el.disabled || document.activeElement === el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    }
    const rafId = window.requestAnimationFrame(focusNow)
    const t1 = window.setTimeout(focusNow, 80)
    return () => {
      window.cancelAnimationFrame(rafId)
      window.clearTimeout(t1)
    }
  }, [open, standalone])

  useEffect(() => {
    if (!open && !standalone) return
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 44), 168)}px`
  }, [open, standalone, draft])

  useEffect(() => {
    if (standalone || !open) return
    const reclamp = () => setPortalOffset((prev) => clampPortalOffset(prev, dialogRef.current))
    const id = window.requestAnimationFrame(reclamp)
    window.addEventListener('resize', reclamp)
    return () => {
      window.cancelAnimationFrame(id)
      window.removeEventListener('resize', reclamp)
    }
  }, [standalone, open, sendError, draft])

  useEffect(() => {
    if (!open && !standalone) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeComposer(true)
        return
      }
      // Single-hand Tab toggle for send <-> clipboard (never touches Shift/IME; ignored while composing).
      if (
        event.key === 'Tab' &&
        targetNative &&
        !busy &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !event.isComposing
      ) {
        event.preventDefault()
        event.stopPropagation()
        setQuickComposerAction(quickComposerAction === 'send' ? 'clipboard' : 'send')
        textareaRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  if (!open && !standalone) return null

  async function submit(overrideAction?: 'send' | 'clipboard') {
    const text = draft.trim()
    if (!text || disabled) return
    const effectiveClipboard = overrideAction ? overrideAction === 'clipboard' : isClipboardAction
    if (targetNative) {
      if (effectiveClipboard) {
        const ok = await sendNativeMessage(text, { action: 'clipboard', silent: standalone })
        if (ok) {
          if (standalone) {
            setCopiedFlash(true)
            window.setTimeout(() => {
              setCopiedFlash(false)
              postHostMessage({ type: 'quick-composer-dismiss', restoreFocus: true })
            }, 520)
          } else {
            toast.success('美式英文已复制到剪贴板，按 Ctrl+V 即可粘贴')
            closeComposer(true)
          }
        } else if (standalone) {
          postHostMessage({ type: 'quick-composer-show' })
        }
        return
      }
      const loadingToastId = standalone ? undefined : toast.loading('正在翻译并输入到 WSLg 窗口…')
      if (standalone) {
        // Restore WSLg window focus immediately while translation runs so it is already foreground for typing.
        postHostMessage({ type: 'quick-composer-dismiss', restoreFocus: true })
        await new Promise((resolve) => window.setTimeout(resolve, 60))
      } else {
        setOpen(false)
        if (isWslgTarget) postHostMessage({ type: 'quick-composer-dismiss', restoreFocus: false })
      }
      const ok = await sendNativeMessage(text, { action: 'send', targetHwnd: quickComposerTargetHwnd, silent: standalone })
      if (loadingToastId !== undefined) toast.dismiss(loadingToastId)
      if (!ok) {
        if (standalone) postHostMessage({ type: 'quick-composer-show' })
        else setOpen(true)
      }
      return
    }
    const loadingToastId = toast.loading(
      sendMode === 'clipboard' ? '正在改写并复制英文…' : '正在翻译并发送到 :99…',
    )
    setOpen(false)
    onSubmittedInStandalone?.()
    try {
      const ok = await sendMessage(text)
      toast.dismiss(loadingToastId)
      if (!ok) setOpen(true)
    } catch (error) {
      toast.dismiss(loadingToastId)
      toast.error(error instanceof Error ? error.message : '发送失败')
      setOpen(true)
    }
  }

  async function loadAiTopic() {
    if (topicBusy || busy || !x99Ready) return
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

  const inputPlaceholder = !canSend
    ? '桌面服务未启动…'
    : sending
      ? isClipboardAction
        ? '正在翻译并复制英文…'
        : '正在翻译并输入…'
      : isClipboardAction
        ? '输入中文，Enter 翻译并复制英文…'
        : isBrowserTarget
          ? '输入中文，Enter 敲入浏览器…'
          : targetNative
            ? '输入中文，Enter 敲入 Claude…'
            : desktopStatus?.state === 'typing'
              ? '正在后台输入到 :99…'
              : desktopStatus?.state === 'generating'
                ? '等待 Claude 回复…'
                : '输入你想对桌面 Claude 说的话…'

  const actionSegmented = targetNative ? (
    <Tooltip content="Tab 单手切换发送/复制 · Ctrl+Enter 仅本次反用">
      <div className="quick-action-segmented" role="group" aria-label="发送方式">
        <button
          type="button"
          className={cn(quickComposerAction === 'send' && 'is-active')}
          aria-pressed={quickComposerAction === 'send'}
          disabled={busy}
          onClick={() => {
            setQuickComposerAction('send')
            textareaRef.current?.focus()
          }}
        >
          直接发送
        </button>
        <button
          type="button"
          className={cn(quickComposerAction === 'clipboard' && 'is-active')}
          aria-pressed={quickComposerAction === 'clipboard'}
          disabled={busy}
          onClick={() => {
            setQuickComposerAction('clipboard')
            textareaRef.current?.focus()
          }}
        >
          复制英文
        </button>
      </div>
    </Tooltip>
  ) : null

  const submitTooltip = busy
    ? '正在处理中'
    : copiedFlash
      ? '已复制到剪贴板'
      : isClipboardAction
        ? '翻译并复制英文 (Enter · Tab 切换 · Ctrl+Enter 仅本次发送)'
        : isBrowserTarget
          ? `翻译并输入到 WSLg 浏览器 (Enter · Tab 切换 · Ctrl+Enter 仅本次复制) · ${speedLabel}节奏`
          : targetNative
            ? `翻译并输入到 WSLg 原生 Claude (Enter · Tab 切换 · Ctrl+Enter 仅本次复制) · ${speedLabel}节奏`
            : sendMode === 'clipboard'
              ? '改写并复制美式英文 (Enter)'
              : `翻译并输入到 :99 (Enter) · ${speedLabel}节奏`

  const canDragFromTarget = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return false
    return !target.closest('textarea, button, input, select, a, .quick-action-segmented')
  }

  const onCardPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !canDragFromTarget(event.target)) return
    event.preventDefault()
    dragPointerIdRef.current = event.pointerId
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // ignore
    }
    setDragging(true)
    if (standalone) {
      postHostMessage({ type: 'quick-composer-drag-start' })
    } else {
      portalDragRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        baseDx: portalOffset.dx,
        baseDy: portalOffset.dy,
        moved: false,
      }
    }
  }

  const onCardPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragPointerIdRef.current !== event.pointerId) return
    if (standalone) {
      postHostMessage({ type: 'quick-composer-drag-move' })
      return
    }
    const drag = portalDragRef.current
    if (!drag) return
    const rawDx = drag.baseDx + (event.clientX - drag.startX)
    const rawDy = drag.baseDy + (event.clientY - drag.startY)
    if (Math.abs(rawDx - drag.baseDx) >= 3 || Math.abs(rawDy - drag.baseDy) >= 3) {
      drag.moved = true
    }
    setPortalOffset(clampPortalOffset({ dx: rawDx, dy: rawDy }, dialogRef.current))
  }

  const onCardPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragPointerIdRef.current !== event.pointerId) return
    dragPointerIdRef.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // ignore
    }
    setDragging(false)
    if (standalone) {
      postHostMessage({ type: 'quick-composer-drag-end' })
    } else {
      const drag = portalDragRef.current
      portalDragRef.current = null
      if (drag?.moved) {
        const finalOffset = clampPortalOffset(
          {
            dx: drag.baseDx + (event.clientX - drag.startX),
            dy: drag.baseDy + (event.clientY - drag.startY),
          },
          dialogRef.current,
        )
        setPortalOffset(finalOffset)
        savePortalOffset(finalOffset)
      }
    }
    textareaRef.current?.focus()
  }

  const onCardDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!canDragFromTarget(event.target)) return
    if (standalone) {
      postHostMessage({ type: 'quick-composer-reset-pos' })
    } else {
      setPortalOffset({ dx: 0, dy: 0 })
      savePortalOffset(null)
    }
    textareaRef.current?.focus()
  }

  const card = (
    <div
      ref={dialogRef}
      className={cn(
        'composer quick-composer-card is-standalone-card',
        !standalone && 'is-portal-card',
        busy && 'composer-busy',
        dragging && 'is-dragging',
      )}
      role="region"
      aria-label={headingText}
      onPointerDown={onCardPointerDown}
      onPointerMove={onCardPointerMove}
      onPointerUp={onCardPointerEnd}
      onPointerCancel={onCardPointerEnd}
      onDoubleClick={onCardDoubleClick}
    >
      {sendError && (
        <div className="composer-error quick-composer-error is-inline" role="alert">
          <CircleAlert size={13} />
          <span>{sendError}</span>
          <button type="button" className="mini-icon-btn ml-auto" aria-label="清除错误" onClick={clearSendError}>
            <X size={12} />
          </button>
        </div>
      )}
      <textarea
        id="quick-desktop-composer-input"
        ref={textareaRef}
        rows={1}
        value={draft}
        disabled={!canSend}
        placeholder={inputPlaceholder}
        onChange={(event) => {
          setDraft(event.target.value)
          if (sendError) clearSendError()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            if (targetNative && (event.ctrlKey || event.metaKey)) {
              void submit(quickComposerAction === 'send' ? 'clipboard' : 'send')
            } else {
              void submit()
            }
          }
        }}
        aria-label={headingText}
      />
      <div className="composer-actions">
        <div className="desktop-composer-left">
          <span
            className="quick-target-pill is-drag-handle"
            title={
              quickComposerTargetTitle
                ? `${quickComposerTargetTitle} · 按住拖动，双击恢复默认位置`
                : '按住拖动浮窗位置（位置自动记住，双击恢复默认位置）'
            }
          >
            <GripVertical size={11} className="quick-drag-grip" aria-hidden="true" />
            <span className={cn('runtime-dot', canSend ? 'is-ok' : 'is-warn')} />
            <span>{targetLabel}</span>
          </span>
          {actionSegmented}
          {!canSend ? (
            <button
              type="button"
              className="desktop-topic-btn"
              disabled={bridge.starting}
              onClick={() => void ensureBridge()}
            >
              {bridge.starting ? <LoaderCircle size={12} className="animate-spin" /> : <PlugZap size={12} />}
              <span>{bridge.starting ? '正在启动…' : '启动桌面桥'}</span>
            </button>
          ) : !targetNative && x99Ready ? (
            <Tooltip content="抓取今日美国 AI / 科技热点，生成一句工程师开场白">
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
          ) : null}
          <div className="composer-pipeline">
            <span>中</span>
            <span className="composer-arrow">→</span>
            <span>EN</span>
          </div>
        </div>
        <div className="quick-actions-right">
          {copiedFlash && <span className="quick-copied-label">已复制</span>}
          <Tooltip content={submitTooltip}>
            <button
              type="button"
              className={cn('send-btn', copiedFlash && 'is-copied')}
              aria-label={isClipboardAction ? '翻译并复制英文' : headingText}
              disabled={disabled || !draft.trim()}
              onClick={() => void submit()}
            >
              {sending ? (
                <LoaderCircle size={14} className="animate-spin" />
              ) : copiedFlash ? (
                <Check size={15} />
              ) : isClipboardAction ? (
                <Copy size={14} />
              ) : (
                <ArrowUp size={15} />
              )}
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  )

  if (standalone) return card

  return createPortal(
    <div
      className="quick-composer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="桌面 Claude 快捷输入框"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeComposer(true)
      }}
    >
      <div
        className="quick-composer-portal-pos"
        style={portalOffset.dx || portalOffset.dy ? { transform: `translate(${portalOffset.dx}px, ${portalOffset.dy}px)` } : undefined}
      >
        {card}
      </div>
    </div>,
    document.body,
  )
}
