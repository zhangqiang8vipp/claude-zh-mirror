import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  CornerDownRight,
  Languages,
  LoaderCircle,
  Sparkles,
  Square,
  UserRound,
} from 'lucide-react'
import type { AssistantMessage, DisplayMode, ToolCall, UserMessage } from '../types'
import { cn, copyText, formatDuration } from '../lib/utils'
import { MarkdownView } from './MarkdownView'
import { ToolCard } from './ToolCard'
import { PermissionCard } from './PermissionCard'

interface MessageItemProps {
  message: UserMessage | AssistantMessage
  displayMode: DisplayMode
  showThinking: boolean
  onToast: (message: string, kind?: 'info' | 'success' | 'error') => void
}

export function MessageItem({ message, displayMode, showThinking, onToast }: MessageItemProps) {
  if (message.role === 'user') {
    return <UserMessageView message={message} onToast={onToast} />
  }
  return <AssistantMessageView message={message} displayMode={displayMode} showThinking={showThinking} onToast={onToast} />
}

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
            <button type="button" className="mini-icon-btn" title="复制" onClick={handleCopy}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
            </button>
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
  const mode = localMode ?? displayMode
  const streaming = message.status === 'streaming'
  const hasZh = Boolean(message.textZh)
  const blocks = message.blocks || []
  const tools = message.tools || []
  const hasBlocks = !streaming && blocks.some((block) => block.type === 'text' || block.type === 'thinking' || block.type === 'tool_use')

  const rawText = message.textEn || ''
  const zhText = message.textZh || ''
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
    if (streaming) return null
    if (message.translationStatus === 'translating') return '正在翻译为中文…'
    if (message.translationStatus === 'failed') return '中文翻译失败，显示原文'
    if (message.translationStatus === 'skipped' && rawText) return '未翻译'
    if (message.translationStatus === 'translated') return '已译'
    return null
  })()

  return (
    <div className="message-row message-row-assistant group">
      <div className="assistant-avatar">
        <Sparkles size={15} />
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
          {!streaming && message.status === 'completed' && (
            <div className="view-switch" role="group" aria-label="显示语言">
              {(
                [
                  ['zh', '中文'],
                  ['en', '原文'],
                  ['bilingual', '对照'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={cn('view-switch-btn', mode === value && 'is-active')}
                  onClick={() => setLocalMode(value)}
                  disabled={value !== 'en' && !hasZh}
                  title={value !== 'en' && !hasZh ? '暂无中文译文' : label}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {translationLabel && (
            <span
              className={cn(
                'translation-chip',
                message.translationStatus === 'translating' && 'is-busy',
                message.translationStatus === 'failed' && 'is-failed',
              )}
              title={message.translationError || undefined}
            >
              {message.translationStatus === 'translating' && <LoaderCircle size={11} className="animate-spin" />}
              {translationLabel}
            </span>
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
              {rawText ? (
                <MarkdownView text={rawText} streaming={streaming} />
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

        {!streaming && message.status === 'completed' && (
          <div className="assistant-footer">
            <div className="assistant-footer-actions">
              <button type="button" className="mini-icon-btn" title="复制回答" onClick={handleCopy}>
                {copied ? <Check size={13} /> : <Copy size={13} />}
              </button>
              {hasZh && mode !== 'en' && rawText && (
                <button type="button" className="mini-link" onClick={() => setLocalMode('en')}>
                  原文
                </button>
              )}
              {message.translationStatus === 'failed' && (
                <span className="text-[11px] text-[var(--warn)]">{message.translationError || '翻译服务暂不可用'}</span>
              )}
            </div>
            <div className="assistant-footer-meta">
              {message.durationMs != null && <span>{formatDuration(message.durationMs)}</span>}
              {message.costUsd != null && <span>${message.costUsd.toFixed(4)}</span>}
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
  let translatedTextRendered = false
  return (
    <>
      {blocks.map((block, index) => {
        if (block.type === 'text' && typeof block.text === 'string') {
          let text = block.text
          if (zhText && mode !== 'en') {
            if (translatedTextRendered) return null
            translatedTextRendered = true
            text = mode === 'bilingual' && rawText ? `${zhText}\n\n---\n\n${rawText}` : zhText
          }
          return <MarkdownView key={`text-${index}`} text={text} streaming={streaming} />
        }
        if (block.type === 'thinking' && typeof block.text === 'string') {
          return showThinking ? <ThinkingView key={`thinking-${index}`} text={block.text} defaultOpen={false} /> : null
        }
        if (block.type === 'tool_use' && typeof block.toolId === 'string') {
          const tool = toolById.get(block.toolId)
          return tool ? <ToolCard key={tool.id} tool={tool} /> : null
        }
        return null
      })}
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