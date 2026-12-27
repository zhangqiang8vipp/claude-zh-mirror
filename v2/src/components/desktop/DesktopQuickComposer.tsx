import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { ArrowUp, CircleAlert, Dices, LoaderCircle, PlugZap, X } from 'lucide-react'
import { useDesktop } from '../../store/useDesktop'
import { fetchDesktopAiTopic } from '../../lib/desktop'
import { cn } from '../../lib/utils'
import { Tooltip } from '../ui/Tooltip'

const SEND_MODE_BADGE: Record<string, string> = {
  'bg-x99': ':99 无感输入',
  'wsl-type': 'WSLg 前台',
  clipboard: '仅复制英文',
}

const SPEED_LABELS: Record<string, string> = {
  slow: '慢速',
  natural: '自然',
  fast: '稍快',
}

function isBusyState(state?: string) {
  return state === 'typing' || state === 'generating' || state === 'switching'
}

/**
 * Floating hotkey-invoked Desktop Claude composer (customizable, default Ctrl+T).
 * Works across CLI mode, Desktop mode, inside the detached :99 screen window,
 * and even when focus was trapped inside the :99 noVNC iframe.
 */
export function DesktopQuickComposer({
  onSubmittedInStandalone,
}: {
  onSubmittedInStandalone?: () => void
}) {
  const open = useDesktop((state) => state.quickComposerOpen)
  const setOpen = useDesktop((state) => state.setQuickComposerOpen)
  const hotkey = useDesktop((state) => state.quickComposerHotkey)
  const draft = useDesktop((state) => state.draft)
  const setDraft = useDesktop((state) => state.setDraft)
  const sending = useDesktop((state) => state.sending)
  const sendError = useDesktop((state) => state.sendError)
  const clearSendError = useDesktop((state) => state.clearSendError)
  const sendMessage = useDesktop((state) => state.sendMessage)
  const ensureBridge = useDesktop((state) => state.ensureBridge)
  const bridge = useDesktop((state) => state.bridge)
  const desktopStatus = useDesktop((state) => state.desktopStatus)
  const sendMode = useDesktop((state) => state.sendMode)
  const typeSpeed = useDesktop((state) => state.typeSpeed)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [topicBusy, setTopicBusy] = useState(false)

  const busy = sending || isBusyState(desktopStatus?.state)
  const disabled = !bridge.ready || busy
  const modeLabel = SEND_MODE_BADGE[sendMode] || ':99 输入'
  const speedLabel = SPEED_LABELS[typeSpeed] || '自然'

  useEffect(() => {
    if (!open) return
    const focusTimer = window.setTimeout(() => {
      try {
        window.focus()
      } catch {
        // ignore
      }
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    }, 10)
    return () => window.clearTimeout(focusTimer)
  }, [open])

  useEffect(() => {
    if (!open) return
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 56), 220)}px`
  }, [open, draft])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, setOpen])

  if (!open) return null

  async function submit() {
    const text = draft.trim()
    if (!text || disabled) return
    const loadingToastId = toast.loading(
      sendMode === 'clipboard' ? '正在改写并复制英文…' : '正在翻译并发送到 :99…',
    )
    setOpen(false)
    onSubmittedInStandalone?.()
    try {
      const ok = await sendMessage(text)
      toast.dismiss(loadingToastId)
      if (!ok) {
        setOpen(true)
      }
    } catch (error) {
      toast.dismiss(loadingToastId)
      toast.error(error instanceof Error ? error.message : '发送失败')
      setOpen(true)
    }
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
    ? '桌面服务未启动，点击下方启动桌面桥…'
    : sending
      ? '正在翻译并处理…'
      : desktopStatus?.state === 'typing'
        ? '正在后台输入到 :99…'
        : desktopStatus?.state === 'generating'
          ? '等待 Claude 回复…'
          : '输入你想对桌面 Claude 说的话...'

  return createPortal(
    <div
      className="quick-composer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="桌面 Claude 快捷输入框"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false)
      }}
    >
      <div className="quick-composer-dialog">
        <div className="quick-composer-head">
          <div className="quick-composer-head-left">
            <span className={cn('runtime-dot', bridge.ready ? 'is-ok' : 'is-warn')} />
            <span className="quick-composer-title">发送到桌面 Claude</span>
            <span className="quick-composer-mode">{modeLabel}</span>
          </div>
          <div className="quick-composer-head-right">
            <kbd className="quick-composer-kbd">{hotkey}</kbd>
            <Tooltip content="关闭 (Esc)">
              <button
                type="button"
                className="mini-icon-btn"
                aria-label="关闭快捷输入框"
                onClick={() => setOpen(false)}
              >
                <X size={14} />
              </button>
            </Tooltip>
          </div>
        </div>

        {sendError && (
          <div className="composer-error quick-composer-error" role="alert">
            <CircleAlert size={14} />
            <span>{sendError}</span>
            <button type="button" className="mini-icon-btn ml-auto" onClick={clearSendError}>
              <X size={13} />
            </button>
          </div>
        )}

        <div className={cn('composer quick-composer-card', busy && 'composer-busy')}>
          <textarea
            id="quick-desktop-composer-input"
            ref={textareaRef}
            rows={2}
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
            aria-label="快捷发送到桌面 Claude"
          />
          <div className="composer-actions">
            <div className="desktop-composer-left">
              {!bridge.ready ? (
                <button
                  type="button"
                  className="desktop-topic-btn"
                  disabled={bridge.starting}
                  onClick={() => void ensureBridge()}
                >
                  {bridge.starting ? <LoaderCircle size={12} className="animate-spin" /> : <PlugZap size={12} />}
                  <span>{bridge.starting ? '正在启动…' : '启动桌面桥'}</span>
                </button>
              ) : (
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
              )}
              <div className="composer-pipeline">
                <span>中文</span>
                <span className="composer-arrow">→</span>
                <span>English</span>
              </div>
            </div>
            <Tooltip
              content={
                busy
                  ? '正在处理中'
                  : sendMode === 'clipboard'
                    ? '改写并复制美式英文 (Enter)'
                    : `翻译并输入到 :99 (Enter) · ${speedLabel}节奏`
              }
            >
              <button
                type="button"
                className="send-btn"
                aria-label="发送到桌面 Claude"
                disabled={disabled || !draft.trim()}
                onClick={() => void submit()}
              >
                {sending ? <LoaderCircle size={14} className="animate-spin" /> : <ArrowUp size={15} />}
              </button>
            </Tooltip>
          </div>
        </div>
        <div className="quick-composer-hint">
          <span>Enter 翻译发送</span>
          <span>Shift+Enter 换行</span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </div>,
    document.body,
  )
}
