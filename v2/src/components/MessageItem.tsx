import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  CircleAlert,
  CircleStop,
  Copy,
  CornerDownRight,
  FileText,
  GitFork,
  Languages,
  LoaderCircle,
  RotateCcw,
  X,
} from 'lucide-react'
import type { AssistantMessage, DisplayMode, RewindFilesResult, ToolCall, UserMessage } from '../types'
import { cn, copyText, formatRelativeTime, formatTurnDuration } from '../lib/utils'
import { useWorkbench } from '../store/useWorkbench'
import { ClaudeBrandIcon } from './ClaudeBrandIcon'
import { ToolCard } from './ToolCard'
import { PermissionCard } from './PermissionCard'
import { ElicitationCard, UserDialogCard } from './AskUserQuestionCard'
import { TurnUsagePopover } from './TurnUsagePopover'
import { StreamingStatus } from './StreamingStatus'
import { MessageTelemetryStrip } from './MessageTelemetryStrip'
import { ReplyMediaStrip } from './ReplyMediaStrip'
import type { ReplyFileRef } from '../lib/reply-files'
import { Tooltip } from './ui/Tooltip'

// Markdown/Streamdown (with syntax highlighting and diagrams) is heavy; load it on demand so the
// workbench shell, sidebar and session list paint quickly even for long conversations.
const MarkdownView = lazy(() => import('./MarkdownView').then((module) => ({ default: module.MarkdownView })))

const CJK_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/

/**
 * Strip untranslated English tail blocks shared with rawText so bilingual streaming renders
 * translated Chinese paragraphs above and the live English stream below without duplication.
 */
function stripSharedEnglishTail(zhText: string, rawText: string) {
  if (!zhText || !rawText) return zhText
  const parts = zhText.split('\n\n')
  while (parts.length > 0) {
    const tail = parts[parts.length - 1]
    if (!tail.trim()) {
      parts.pop()
      continue
    }
    if (!CJK_CHAR_RE.test(tail) && rawText.endsWith(tail)) {
      parts.pop()
      continue
    }
    break
  }
  return parts.join('\n\n').trim()
}

function LazyMarkdownView({
  text,
  streaming = false,
  baseDir,
  knownRefs,
  existingPaths,
}: {
  text: string
  streaming?: boolean
  baseDir?: string
  knownRefs?: readonly ReplyFileRef[]
  existingPaths?: ReadonlySet<string>
}) {
  return (
    <Suspense fallback={<div className={cn('markdown-body markdown-fallback', streaming && 'is-streaming')}>{text}</div>}>
      <MarkdownView text={text} streaming={streaming} baseDir={baseDir} knownRefs={knownRefs} existingPaths={existingPaths} />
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
    return <UserMessageView message={message} displayMode={displayMode} />
  }
  return <AssistantMessageView message={message} displayMode={displayMode} showThinking={showThinking} onToast={onToast} />
})

function UserMessageView({ message, displayMode }: { message: UserMessage; displayMode: DisplayMode }) {
  const [showEnglish, setShowEnglish] = useState(false)
  const [copied, setCopied] = useState(false)
  const translated = message.translationStatus === 'translated' && Boolean(message.textEn) && message.textEn !== message.textZh
  const primary = displayMode === 'en' ? message.textEn || message.textZh : message.textZh
  const showInlineEnglish = translated && (displayMode === 'bilingual' || (displayMode === 'zh' && showEnglish))

  useEffect(() => {
    setShowEnglish(false)
  }, [displayMode])

  async function handleCopy() {
    const copyValue = displayMode === 'bilingual' && translated ? `${message.textZh}\n\n${message.textEn}` : primary
    if (await copyText(copyValue)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    }
  }

  return (
    <div className="message-row message-row-user group">
      <div className="user-message-col">
        <div className="user-message-card">
          {(message.attachments?.length ?? 0) > 0 && (
            <div className="user-attachments">
              {message.attachments!.map((att) => (
                <div key={att.id} className="user-attachment-item">
                  {att.kind === 'image' && att.thumbDataUrl ? (
                    <img src={att.thumbDataUrl} alt={att.name} className="user-attachment-img" />
                  ) : (
                    <span className="user-attachment-file">
                      <FileText size={12} /> {att.name}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
          {primary && <div className="user-message-text">{primary}</div>}
          {showInlineEnglish && <div className="user-message-en">{message.textEn}</div>}
        </div>
        <div className={cn('user-message-tools', (message.queued || (showEnglish && displayMode === 'zh')) && 'is-open')}>
          {message.queued && (
            <span className={cn('user-queue-badge', message.priority === 'now' && 'is-urgent')}>
              {message.priority === 'now' ? '待插队' : '排队中'}
            </span>
          )}
          {translated && displayMode === 'zh' && (
            <Tooltip content={showEnglish ? '收起发给 Claude 的英文' : '查看发给 Claude 的英文'}>
              <button
                type="button"
                className={cn('user-tool-btn', showEnglish && 'is-active')}
                onClick={() => setShowEnglish((value) => !value)}
              >
                <Languages size={12} />
                <span>{showEnglish ? '收起英文' : '英文'}</span>
              </button>
            </Tooltip>
          )}
          <Tooltip content="复制">
            <button type="button" className="mini-icon-btn" aria-label="复制" onClick={handleCopy}>
              {copied ? <Check size={12} /> : <Copy size={12} />}
            </button>
          </Tooltip>
        </div>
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
  const [resolvedRefs, setResolvedRefs] = useState<{ refs: ReplyFileRef[]; existing: Set<string> }>({
    refs: [],
    existing: new Set(),
  })
  const handleResolvedRefs = useCallback((refs: ReplyFileRef[], existing: Set<string>) => {
    setResolvedRefs({ refs, existing })
  }, [])
  const sessionCwd = useWorkbench((state) => state.session?.cwd || '/home/claude')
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
  const streamingBilingualZh = useMemo(
    () => (streaming && mode === 'bilingual' ? stripSharedEnglishTail(zhText, rawText) : ''),
    [streaming, mode, zhText, rawText],
  )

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

  const hasPendingPrompt =
    streaming &&
    Boolean(
      message.permissions?.some((p) => p.status === 'pending') ||
        message.elicitations?.some((e) => e.status === 'pending') ||
        message.userDialogs?.some((d) => d.status === 'pending'),
    )
  const hasRunningTool = streaming && tools.some((tool) => tool.status === 'running')
  const isCompactingNow = (() => {
    if (!streaming || hasRunningTool || rawText) return false
    const statusEvents = (message.telemetry || []).filter((ev) => ev.type === 'sdk.status')
    if (!statusEvents.length) return false
    const last = statusEvents[statusEvents.length - 1]
    return !last.compactError && last.status === 'compacting'
  })()
  const assistantPhase =
    message.status === 'error'
      ? 'error'
      : message.status === 'cancelled'
        ? 'cancelled'
        : hasPendingPrompt
          ? 'waiting'
          : isCompactingNow
            ? 'compacting'
            : hasRunningTool
              ? 'tool'
              : streaming && rawText
                ? 'generating'
                : streaming
                  ? 'thinking'
                  : 'idle'
  const assistantPhaseTitle =
    assistantPhase === 'waiting'
      ? '等待你的确认'
      : assistantPhase === 'compacting'
        ? '正在压缩上下文'
        : assistantPhase === 'tool'
          ? '正在执行工具'
          : assistantPhase === 'generating'
            ? '正在生成回复'
            : assistantPhase === 'thinking'
              ? '正在思考'
              : assistantPhase === 'cancelled'
                ? '已停止'
                : assistantPhase === 'error'
                  ? '执行出错'
                  : undefined

  return (
    <div className="message-row message-row-assistant group">
      <div className={cn('assistant-avatar', `is-${assistantPhase}`)} data-phase={assistantPhase} title={assistantPhaseTitle}>
        <ClaudeBrandIcon size={18} />
      </div>
      <div className="assistant-body">
        <div className="assistant-head">
          <span className="assistant-name">Claude</span>
          {message.status === 'cancelled' && (
            <span className="assistant-state assistant-state-muted">
              <CircleStop size={12} /> 已停止
            </span>
          )}
          {message.status === 'error' && (
            <span className="assistant-state assistant-state-error">
              <CircleAlert size={12} /> 执行出错
            </span>
          )}
          {!streaming && translationLabel && (message.translationStatus === 'translating' || message.translationStatus === 'failed') && (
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
            <BlockList
              blocks={blocks}
              tools={tools}
              streaming={false}
              mode={mode}
              zhText={zhText}
              rawText={rawText}
              showThinking={showThinking}
              baseDir={sessionCwd}
              knownRefs={resolvedRefs.refs}
              existingPaths={resolvedRefs.existing}
            />
          ) : (
            <>
              {tools.map((tool) => (
                <ToolCard key={tool.id} tool={tool} />
              ))}
              {streamingZh && mode === 'bilingual' ? (
                <>
                  {streamingBilingualZh ? <LazyMarkdownView text={streamingBilingualZh} streaming={false} /> : null}
                  {rawText ? (
                    <div className={cn(streamingBilingualZh && 'desktop-en-sub')}>
                      <LazyMarkdownView text={rawText} streaming={streaming} />
                    </div>
                  ) : null}
                </>
              ) : streamingZh ? (
                <LazyMarkdownView text={zhText} streaming={streaming} />
              ) : rawText ? (
                <LazyMarkdownView text={rawText} streaming={streaming} />
              ) : null}
              {streaming && (
                <StreamingStatus
                  label={
                    assistantPhase === 'waiting'
                      ? '等待你的确认…'
                      : assistantPhase === 'compacting'
                        ? '正在压缩上下文…'
                        : assistantPhase === 'tool'
                          ? '正在执行工具…'
                          : message.translationStatus === 'translating'
                            ? '正在生成并同步翻译…'
                            : rawText
                              ? '正在生成…'
                              : message.thinkingTokens
                                ? `正在思考… (~${message.thinkingTokens} tokens)`
                                : '正在思考…'
                  }
                />
              )}
            </>
          )}
        </div>

        {!streaming && rawText && (
          <ReplyMediaStrip text={rawText} baseDir={sessionCwd} onResolvedRefs={handleResolvedRefs} />
        )}

        <MessageTelemetryStrip message={message} />

        {(message.permissions?.length ?? 0) > 0 && (
          <div className="permission-list">
            {message.permissions!.map((permission) => (
              <PermissionCard key={permission.requestId} permission={permission} />
            ))}
          </div>
        )}

        {(message.elicitations?.length ?? 0) > 0 && (
          <div className="permission-list">
            {message.elicitations!.map((elicitation) => (
              <ElicitationCard key={elicitation.requestId} elicitation={elicitation} />
            ))}
          </div>
        )}

        {(message.userDialogs?.length ?? 0) > 0 && (
          <div className="permission-list">
            {message.userDialogs!.map((dialog) => (
              <UserDialogCard key={dialog.requestId} dialog={dialog} />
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
  baseDir,
  knownRefs,
  existingPaths,
}: {
  blocks: AssistantMessage['blocks']
  tools: ToolCall[]
  streaming: boolean
  mode: DisplayMode
  zhText: string
  rawText: string
  showThinking: boolean
  baseDir?: string
  knownRefs?: readonly ReplyFileRef[]
  existingPaths?: ReadonlySet<string>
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
      {finalText ? (
        <LazyMarkdownView
          text={finalText}
          streaming={streaming}
          baseDir={baseDir}
          knownRefs={knownRefs}
          existingPaths={existingPaths}
        />
      ) : null}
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