import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  CornerDownRight,
  GitFork,
  Languages,
  LoaderCircle,
  RotateCcw,
  Square,
  UserRound,
  X,
} from 'lucide-react'
import type { AssistantMessage, DisplayMode, RewindFilesResult, ToolCall, UserMessage } from '../types'
import { cn, copyText, formatRelativeTime, formatTurnDuration } from '../lib/utils'
import { useWorkbench } from '../store/useWorkbench'
import { ClaudeBrandIcon } from './ClaudeBrandIcon'
import { ToolCard } from './ToolCard'
import { PermissionCard } from './PermissionCard'
import { TurnUsagePopover } from './TurnUsagePopover'
import { Tooltip } from './ui/Tooltip'

// Markdown/Streamdown (with syntax highlighting and diagrams) is heavy; load it on demand so the
// workbench shell, sidebar and session list paint quickly even for long conversations.
const MarkdownView = lazy(() => import('./MarkdownView').then((module) => ({ default: module.MarkdownView })))

function LazyMarkdownView({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <Suspense fallback={<div className={cn('markdown-body markdown-fallback', streaming && 'is-streaming')}>{text}</div>}>
      <MarkdownView text={text} streaming={streaming} />
    </Suspense>
  )
}

interface MessageItemProps {
  message: UserMessage | AssistantMessage
  displayMode: DisplayMode
  showThinking: boolean
  onToast: (message: string, kind?: 'info' | 'success' | 'error') => void
}

export const MessageItem = memo(function MessageItem({ message, displayMode, showThinking, onToast }: MessageItemProps) {
  if (message.role === 'user') {
    return <UserMessageView message={message} onToast={onToast} />
  }
  return <AssistantMessageView message={message} displayMode={displayMode} showThinking={showThinking} onToast={onToast} />
})

function UserMessageView({ message, onToast }: { message: UserMessage; onToast: MessageItemProps['onToast'] }) {
  const [showEnglish, setShowEnglish] = useState(false)
  const [copied, setCopied] = useState(false)
  const translated = message.translationStatus === 'translated' && message.textEn && message.textEn !== message.textZh

  async function handleCopy() {
    if (await copyText(message.textZh)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    }
  }

  return (
    <div className="message-row message-row-user group">
      <div className="user-message-card">
        <div className="user-message-text">{message.textZh}</div>
        {(translated || showEnglish) && (
          <div className="user-message-tools">
            {translated && (
              <button type="button" className="mini-link inline-flex items-center gap-1" onClick={() => setShowEnglish((value) => !value)}>
                <Languages size={12} />
                {showEnglish ? '收起英文' : '查看发给 Claude 的英文'}
              </button>
            )}
            <Tooltip content="复制">
              <button type="button" className="mini-icon-btn" onClick={handleCopy}>
                {copied ? <Check size={13} /> : <Copy size={13} />}
              </button>
            </Tooltip>
          </div>
        )}
        {showEnglish && translated && <div className="user-message-en">{message.textEn}</div>}
      </div>
    </div>
  )
}

function AssistantMessageView({
  message,
  displayMode,
  showThinking,
  onToast,
}: {
  message: AssistantMessage
  displayMode: DisplayMode
  showThinking: boolean
  onToast: MessageItemProps['onToast']
}) {
  const [localMode, setLocalMode] = useState<DisplayMode | null>(null)
  const [copied, setCopied] = useState(false)
  const [rewindPreview, setRewindPreview] = useState<RewindFilesResult | null>(null)
  const [rewindBusy, setRewindBusy] = useState(false)
  const [forkBusy, setForkBusy] = useState(false)
  const [rewindError, setRewindError] = useState<string | null>(null)
  const rewindTurn = useWorkbench((state) => state.rewindTurn)
  const forkFromMessage = useWorkbench((state) => state.forkFromMessage)
  const mode = localMode ?? displayMode
  const streaming = message.status === 'streaming'
  const hasZh = Boolean(message.textZh)
  const blocks = message.blocks || []
  const tools = message.tools || []
  const hasBlocks = !streaming && blocks.some((block) => block.type === 'text' || block.type === 'thinking' || block.type === 'tool_use')

  const rawText = message.textEn || ''
  const zhText = message.textZh || ''
  const streamingZh = streaming && mode !== 'en' && Boolean(zhText)

  async function handleRewindPreview() {
    setRewindBusy(true)
    setRewindError(null)
    const res = await rewindTurn(message.id, true)
    setRewindBusy(false)
    if (res.ok && res.result) {
      setRewindPreview(res.result)
    } else {
      setRewindError(res.error || '无法回滚该消息')
    }
  }

  async function handleRewindConfirm() {
    setRewindBusy(true)
    setRewindError(null)
    const res = await rewindTurn(message.id, false)
    setRewindBusy(false)
    if (res.ok) {
      setRewindPreview(null)
    } else {
      setRewindError(res.error || '回滚失败')
    }
  }
  const displayText = useMemo(() => {
    if (mode === 'en') return rawText
    if (mode === 'bilingual') return zhText && rawText ? `${zhText}\n\n---\n\n${rawText}` : zhText || rawText
    return zhText || rawText
  }, [mode, rawText, zhText])

  async function handleCopy() {
    if (await copyText(displayText)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
      onToast('已复制回答', 'success')
    }
  }

  const translationLabel = (() => {
    if (streaming) return message.translationStatus === 'translating' ? '同步翻译中' : null
    if (message.translationStatus === 'translating') return '正在翻译为中文…'
    if (message.translationStatus === 'failed') return '中文翻译失败，显示原文'
    if (message.translationStatus === 'skipped' && rawText) return '未翻译'
    if (message.translationStatus === 'translated') return '已译'
    return null
  })()

  return (
    <div className="message-row message-row-assistant group">
      <div className="assistant-avatar">
        <ClaudeBrandIcon size={17} />
      </div>
      <div className="assistant-body">
        <div className="assistant-head">
          <span className="assistant-name">Claude</span>
          {streaming && (
            <span className="assistant-state">
              <span className="pulse-dot" />
              {tools.some((tool) => tool.status === 'running') ? '正在使用工具' : '正在思考'}
            </span>
          )}
          {message.status === 'cancelled' && (
            <span className="assistant-state assistant-state-muted">
              <Square size={11} /> 已停止
            </span>
          )}
          {message.status === 'error' && (
            <span className="assistant-state assistant-state-error">
              <CircleAlert size={12} /> 执行出错
            </span>
          )}
          {translationLabel && (message.translationStatus === 'translating' || message.translationStatus === 'failed') && (
            <Tooltip content={message.translationError} side="bottom">
              <span
                className={cn(
                  'translation-chip',
                  message.translationStatus === 'translating' && 'is-busy',
                  message.translationStatus === 'failed' && 'is-failed',
                )}
              >
                {message.translationStatus === 'translating' && <LoaderCircle size={11} className="animate-spin" />}
                {translationLabel}
              </span>
            </Tooltip>
          )}
        </div>

        {showThinking && message.thinkingText && streaming && <ThinkingView text={message.thinkingText} defaultOpen={false} />}

        <div className="assistant-content">
          {hasBlocks ? (
            <BlockList blocks={blocks} tools={tools} streaming={false} mode={mode} zhText={zhText} rawText={rawText} showThinking={showThinking} />
          ) : (
            <>
              {tools.map((tool) => (
                <ToolCard key={tool.id} tool={tool} />
              ))}
              {streamingZh ? (
                <LazyMarkdownView
                  text={mode === 'bilingual' && rawText ? `${zhText}\n\n---\n\n${rawText}` : zhText}
                  streaming={streaming}
                />
              ) : rawText ? (
                <LazyMarkdownView text={rawText} streaming={streaming} />
              ) : message.error ? null : streaming ? (
                <div className="thinking-skeleton" aria-label="Claude 正在思考">
                  <span />
                  <span />
                  <span />
                </div>
              ) : null}
            </>
          )}
        </div>

        {(message.permissions?.length ?? 0) > 0 && (
          <div className="permission-list">
            {message.permissions!.map((permission) => (
              <PermissionCard key={permission.requestId} permission={permission} />
            ))}
          </div>
        )}

        {message.status === 'error' && message.error && (
          <div className="assistant-error">
            <CircleAlert size={14} />
            <div>
              <div className="font-medium">Claude Code 未能完成本轮</div>
              <div className="mt-0.5 whitespace-pre-wrap break-words opacity-85">{message.error}</div>
            </div>
          </div>
        )}

        {rewindPreview && (
          <div className="rewind-panel" role="dialog" aria-label="确认回滚文件改动">
            <div className="rewind-panel-head">
              <div className="rewind-panel-title">
                <RotateCcw size={13} />
                <span>回滚此轮文件改动</span>
              </div>
              <Tooltip content="取消">
                <button type="button" className="mini-icon-btn" onClick={() => setRewindPreview(null)} disabled={rewindBusy}>
                  <X size={13} />
                </button>
              </Tooltip>
            </div>
            <div className="rewind-panel-stats">
              <span>{(rewindPreview.filesChanged || []).length} 个文件</span>
              {rewindPreview.insertions != null && <span className="rewind-add">+{rewindPreview.insertions}</span>}
              {rewindPreview.deletions != null && <span className="rewind-del">-{rewindPreview.deletions}</span>}
            </div>
            {(rewindPreview.filesChanged || []).length > 0 && (
              <div className="rewind-file-list">
                {(rewindPreview.filesChanged || []).slice(0, 6).map((file) => (
                  <Tooltip key={file} content={file}>
                    <code>{file}</code>
                  </Tooltip>
                ))}
                {(rewindPreview.filesChanged || []).length > 6 && (
                  <span className="rewind-more">等 {(rewindPreview.filesChanged || []).length} 个文件</span>
                )}
              </div>
            )}
            {(rewindPreview.skippedLinks?.length || rewindPreview.skippedForFailedBackup?.length) ? (
              <div className="rewind-panel-note">部分链接或备份失败项会被跳过。</div>
            ) : null}
            <div className="rewind-panel-note">文件将恢复到该消息发送前的状态，对话记录保留。</div>
            {rewindError && <div className="rewind-panel-error">{rewindError}</div>}
            <div className="rewind-panel-actions">
              <button type="button" className="btn-ghost btn-compact" onClick={() => setRewindPreview(null)} disabled={rewindBusy}>
                取消
              </button>
              <button type="button" className="btn-danger btn-compact" onClick={() => void handleRewindConfirm()} disabled={rewindBusy}>
                {rewindBusy ? '正在回滚…' : '确认回滚'}
              </button>
            </div>
          </div>
        )}

        {rewindError && !rewindPreview && (
          <div className="rewind-inline-error">
            <CircleAlert size={12} />
            <span>{rewindError}</span>
            {message.userMessageUuid && !message.rewind && (
              <button type="button" className="mini-link" onClick={() => void handleRewindPreview()}>
                重试
              </button>
            )}
          </div>
        )}

        {!streaming && message.status === 'completed' && (
          <div className="assistant-footer">
            <div className="assistant-footer-actions">
              <Tooltip content="复制回答">
                <button type="button" className="mini-icon-btn" aria-label="复制回答" onClick={handleCopy}>
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                </button>
              </Tooltip>
              <Tooltip content="从此回复分叉为新会话">
                <button
                  type="button"
                  className="mini-icon-btn"
                  aria-label="分叉新会话"
                  disabled={forkBusy}
                  onClick={() => {
                    setForkBusy(true)
                    void forkFromMessage(message.id).finally(() => setForkBusy(false))
                  }}
                >
                  {forkBusy ? <LoaderCircle size={13} className="animate-spin" /> : <GitFork size={13} />}
                </button>
              </Tooltip>
              {(message.updatedAt || message.createdAt) ? (
                <Tooltip content={new Date(message.updatedAt || message.createdAt).toLocaleString('zh-CN')}>
                  <span className="reply-foot-time">{formatRelativeTime(message.updatedAt || message.createdAt)}</span>
                </Tooltip>
              ) : null}
              {message.durationMs != null && (
                <>
                  <span className="reply-meta-sep">·</span>
                  <span className="reply-foot-time">{formatTurnDuration(message.durationMs)}</span>
                </>
              )}
              {(message.costUsd != null || message.usage) && (
                <>
                  <span className="reply-meta-sep">·</span>
                  <TurnUsagePopover
                    usage={message.usage}
                    modelUsage={message.modelUsage}
                    costUsd={message.costUsd}
                  />
                </>
              )}
              {message.userMessageUuid && !message.rewind && (
                <Tooltip content="预览并回滚该消息产生的文件改动">
                  <button
                    type="button"
                    className="mini-link rewind-trigger"
                    onClick={() => void handleRewindPreview()}
                    disabled={rewindBusy}
                  >
                    <RotateCcw size={11} />
                    {rewindBusy && !rewindPreview ? '检查中…' : '回滚改动'}
                  </button>
                </Tooltip>
              )}
              {message.translationStatus === 'failed' && (
                <span className="text-[11px] text-[var(--warn)]">{message.translationError || '翻译服务暂不可用'}</span>
              )}
            </div>
            <div className="assistant-footer-meta">
              {message.rewind?.status === 'rewound' && (
                <Tooltip
                  content={`${new Date(message.rewind.at).toLocaleString('zh-CN')} · +${message.rewind.insertions} -${message.rewind.deletions}`}
                >
                  <span className="rewind-badge">
                    已回滚 {message.rewind.filesChanged?.length || 0} 个文件
                  </span>
                </Tooltip>
              )}
              <div className="assistant-footer-lang">
                {message.translationStatus === 'skipped' && rawText && (
                  <span className="translation-chip">未翻译</span>
                )}
                <div className="desktop-msg-lang" role="group" aria-label="单条显示语言">
                  {(
                    [
                      ['bilingual', '双'],
                      ['zh', '中'],
                      ['en', '英'],
                    ] as const
                  ).map(([value, label]) => (
                    <Tooltip
                      key={value}
                      content={
                        value !== 'en' && !hasZh
                          ? '暂无中文译文'
                          : value === 'bilingual'
                            ? '中英对照'
                            : value === 'zh'
                              ? '仅中文'
                              : '仅原文'
                      }
                    >
                      <button
                        type="button"
                        className={cn('desktop-msg-lang-btn', mode === value && 'is-active')}
                        onClick={() => setLocalMode(value)}
                        disabled={value !== 'en' && !hasZh}
                      >
                        {label}
                      </button>
                    </Tooltip>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function BlockList({
  blocks,
  tools,
  streaming,
  mode,
  zhText,
  rawText,
  showThinking,
}: {
  blocks: AssistantMessage['blocks']
  tools: ToolCall[]
  streaming: boolean
  mode: DisplayMode
  zhText: string
  rawText: string
  showThinking: boolean
}) {
  const toolById = new Map(tools.map((tool) => [tool.id, tool]))
  const flowBlocks = blocks.filter((block) => block.type === 'thinking' || block.type === 'tool_use')
  const sourceText = blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n\n')
    .trim()
  const rawBody = sourceText || rawText
  const finalText =
    mode === 'en'
      ? rawBody
      : zhText
        ? mode === 'bilingual' && rawBody
          ? `${zhText}\n\n---\n\n${rawBody}`
          : zhText
        : rawBody

  return (
    <>
      {flowBlocks.map((block, index) => {
        if (block.type === 'thinking' && typeof block.text === 'string') {
          if (!showThinking || !block.text.trim()) return null
          return <ThinkingView key={`thinking-${index}`} text={block.text} defaultOpen={false} />
        }
        if (block.type === 'tool_use' && typeof block.toolId === 'string') {
          const tool = toolById.get(block.toolId)
          return tool ? <ToolCard key={tool.id} tool={tool} /> : null
        }
        return null
      })}
      {finalText ? <LazyMarkdownView text={finalText} streaming={streaming} /> : null}
    </>
  )
}

function ThinkingView({ text, defaultOpen = false }: { text: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (open && ref.current) ref.current.scrollTop = ref.current.scrollHeight
  }, [text, open])
  return (
    <div className="thinking-box">
      <button type="button" className="thinking-head" onClick={() => setOpen((value) => !value)}>
        <CornerDownRight size={13} />
        <span>思考过程</span>
        <ChevronDown size={13} className={cn('transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div ref={ref} className="thinking-body">
          {text}
        </div>
      )}
    </div>
  )
}