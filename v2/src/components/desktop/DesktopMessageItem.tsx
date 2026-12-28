import { lazy, memo, Suspense, useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Check, Copy, RotateCw, Share2 } from 'lucide-react'
import { useDesktop } from '../../store/useDesktop'
import {
  blocksHaveZh,
  formatDesktopTime,
  messageText,
  messageTranslationReady,
  type DesktopMessage,
} from '../../lib/desktop'
import { cn, copyText, formatTime } from '../../lib/utils'
import type { DisplayMode } from '../../types'
import { Tooltip } from '../ui/Tooltip'
import { ClaudeBrandIcon } from '../ClaudeBrandIcon'
import { StreamingStatus } from '../StreamingStatus'
import { ReplyMediaStrip } from '../ReplyMediaStrip'
import type { ReplyFileRef } from '../../lib/reply-files'

const MarkdownView = lazy(() => import('../MarkdownView').then((module) => ({ default: module.MarkdownView })))

function resolveDesktopMessageTs(message: DesktopMessage) {
  if (typeof message.ts === 'number' && Number.isFinite(message.ts) && message.ts > 0) return message.ts
  const created = formatDesktopTime(typeof message.created_at === 'string' ? message.created_at : null)
  return created > 0 ? created : 0
}

function formatDesktopRelativeTime(ts: number) {
  if (!ts) return ''
  const diffMs = Date.now() - ts
  if (diffMs < 60_000) return '刚刚'
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 60) return `${mins} 分钟前`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days} 天前`
  return formatTime(ts)
}

export const DesktopMessageItem = memo(function DesktopMessageItem({
  message,
  displayMode,
}: {
  message: DesktopMessage
  displayMode: DisplayMode
}) {
  const retranslateMessage = useDesktop((state) => state.retranslateMessage)
  const desktopFolder = useDesktop((state) => state.meta?.folder || '')
  const baseDir = desktopFolder ? `/home/claude/projects/${desktopFolder}` : '/home/claude'
  const [localMode, setLocalMode] = useState<DisplayMode | null>(null)
  const [copied, setCopied] = useState(false)
  const [shared, setShared] = useState(false)
  const [retranslating, setRetranslating] = useState(false)
  const [resolvedRefs, setResolvedRefs] = useState<{ refs: ReplyFileRef[]; existing: Set<string> }>({
    refs: [],
    existing: new Set(),
  })
  const handleResolvedRefs = useCallback((refs: ReplyFileRef[], existing: Set<string>) => {
    setResolvedRefs({ refs, existing })
  }, [])

  useEffect(() => {
    setLocalMode(null)
  }, [displayMode])

  const effectiveMode = localMode ?? displayMode
  const msgTs = resolveDesktopMessageTs(message)
  const relTime = formatDesktopRelativeTime(msgTs)
  const fullTime = msgTs ? new Date(msgTs).toLocaleString('zh-CN') : ''

  async function handleCopy(text: string) {
    if (!text) return
    if (await copyText(text)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    }
  }

  async function handleShare(zhText: string, enText: string) {
    const shareBody =
      effectiveMode === 'bilingual' && zhText && enText && zhText !== enText
        ? `${zhText}\n\n---\n\n${enText}`
        : effectiveMode === 'en'
          ? enText || zhText
          : zhText || enText
    if (!shareBody) return
    if (await copyText(shareBody)) {
      setShared(true)
      toast.success('已复制可分享内容')
      window.setTimeout(() => setShared(false), 1400)
    }
  }

  if (message.role === 'user') {
    const zh = String(message.zhText || '')
    const en = String(message.enText || '')
    const primary = effectiveMode === 'en' ? en || zh : zh || en
    const secondary = effectiveMode === 'bilingual' && en && zh && en !== zh ? en : ''
    return (
      <div className="message-row message-row-user desktop-message-row">
        <div className="user-message-col">
          <div className="user-message-card desktop-user-card">
            <div className="user-message-text">{primary || '…'}</div>
            {secondary && <div className="user-message-en">{secondary}</div>}
            {message._pending && <div className="desktop-message-pending">正在输入到 :99…</div>}
          </div>
          {!message._pending && (
            <div className="user-message-tools">
              {relTime && (
                <Tooltip content={fullTime}>
                  <span className="desktop-msg-time">{relTime}</span>
                </Tooltip>
              )}
              <Tooltip content="复制消息">
                <button type="button" className="mini-icon-btn" aria-label="复制消息" onClick={() => void handleCopy(primary)}>
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                </button>
              </Tooltip>
            </div>
          )}
        </div>
      </div>
    )
  }

  const zhText = messageText(message, 'zh')
  const enText = messageText(message, 'en')
  const showZh = effectiveMode !== 'en'
  const primary = showZh ? zhText || enText : enText || zhText
  const secondary = effectiveMode === 'bilingual' && zhText && enText && zhText !== enText ? enText : ''
  const hasZh = blocksHaveZh(message.blocks)
  const hasEn = Boolean(String(message.rawEn || message.enText || '').trim())
  const translationPending = showZh && !message.streaming && !hasZh && Boolean(message.rawEn) && !messageTranslationReady(message)

  const desktopPhase = message.streaming ? 'generating' : 'idle'

  return (
    <div className="message-row message-row-assistant desktop-message-row">
      <div
        className={cn('assistant-avatar desktop-assistant-avatar', `is-${desktopPhase}`)}
        data-phase={desktopPhase}
        title={message.streaming ? '正在输出回复' : undefined}
      >
        <ClaudeBrandIcon size={14} />
      </div>
      <div className="assistant-body">
        {translationPending && (
          <div className="assistant-head desktop-assistant-head">
            <span className="translation-chip is-busy">译文准备中</span>
          </div>
        )}
        <div className="assistant-content desktop-assistant-content">
          <Suspense fallback={<div className="desktop-md-fallback">{primary}</div>}>
            <MarkdownView
              text={primary || ''}
              streaming={Boolean(message.streaming)}
              baseDir={baseDir}
              knownRefs={resolvedRefs.refs}
              existingPaths={resolvedRefs.existing}
            />
            {secondary && (
              <div className="desktop-en-sub">
                <MarkdownView
                  text={secondary}
                  baseDir={baseDir}
                  knownRefs={resolvedRefs.refs}
                  existingPaths={resolvedRefs.existing}
                />
              </div>
            )}
          </Suspense>
          {message.streaming && <StreamingStatus label="正在输出…" />}
        </div>
        {!message.streaming && (enText || zhText) && (
          <ReplyMediaStrip text={enText || zhText} baseDir={baseDir} onResolvedRefs={handleResolvedRefs} />
        )}
        {!message.streaming && (
          <div className="assistant-footer desktop-assistant-footer">
            <div className="assistant-footer-actions">
              <Tooltip content="复制回答">
                <button
                  type="button"
                  className="mini-icon-btn"
                  aria-label="复制回答"
                  onClick={() => void handleCopy(primary)}
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                </button>
              </Tooltip>
              <Tooltip content="复制为可分享内容">
                <button
                  type="button"
                  className="mini-icon-btn"
                  aria-label="分享回答"
                  onClick={() => void handleShare(zhText, enText)}
                >
                  {shared ? <Check size={13} /> : <Share2 size={13} />}
                </button>
              </Tooltip>
              {relTime && (
                <Tooltip content={fullTime}>
                  <span className="desktop-msg-time">{relTime}</span>
                </Tooltip>
              )}
            </div>
            <div className="assistant-footer-meta desktop-msg-controls">
              <div className="desktop-msg-lang" role="group" aria-label="单条显示语言">
                {(
                  [
                    ['bilingual', '双'],
                    ['zh', '中'],
                    ['en', '英'],
                  ] as Array<[DisplayMode, string]>
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={cn('desktop-msg-lang-btn', effectiveMode === mode && 'is-active')}
                    onClick={() => setLocalMode(mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {hasEn && (
                <button
                  type="button"
                  className="mini-link desktop-msg-retranslate"
                  disabled={retranslating}
                  onClick={() => {
                    setRetranslating(true)
                    void retranslateMessage(message)
                      .catch(() => {})
                      .finally(() => setRetranslating(false))
                  }}
                >
                  <RotateCw size={11} className={cn(retranslating && 'animate-spin')} />
                  <span>{retranslating ? '重译中' : '重译'}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
})
