import { useEffect, useRef } from 'react'
import { ArrowUp, CircleAlert, Languages, LoaderCircle, Square, X } from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { cn } from '../lib/utils'

export function Composer() {
  const session = useWorkbench((state) => state.session)
  const settings = useWorkbench((state) => state.settings)
  const sending = useWorkbench((state) => state.sending)
  const draft = useWorkbench((state) => state.composerDraft)
  const composerError = useWorkbench((state) => state.composerError)
  const setDraft = useWorkbench((state) => state.setComposerDraft)
  const setComposerError = useWorkbench((state) => state.setComposerError)
  const sendMessage = useWorkbench((state) => state.sendMessage)
  const cancelTurn = useWorkbench((state) => state.cancelTurn)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const status = session?.status || 'idle'
  const running = status === 'running' || status === 'cancelling'
  const translatingInput = status === 'translating_input'
  const translatingOutput = status === 'translating_output'
  const busy = running || translatingInput || translatingOutput || sending
  const canStop = running && status !== 'cancelling'

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 46), 220)}px`
  }, [draft])

  useEffect(() => {
    if (!busy) textareaRef.current?.focus()
  }, [session?.id, busy])

  async function submit() {
    const text = draft.trim()
    if (!text || busy) return
    await sendMessage(text)
  }

  const placeholder = translatingInput
    ? '正在把中文改写成英文，尚未发送给 Claude…'
    : translatingOutput
      ? '回答已完成，正在生成中文译文…'
      : running
        ? 'Claude 正在执行，可点击右侧停止'
        : '描述你想做的事，中文即可…'

  return (
    <div className="composer-wrap">
      {composerError && (
        <div className="composer-error" role="alert">
          <CircleAlert size={14} />
          <span>{composerError}</span>
          <button type="button" className="mini-icon-btn ml-auto" onClick={() => setComposerError(null)} title="关闭">
            <X size={13} />
          </button>
        </div>
      )}
      <div className={cn('composer', busy && 'composer-busy')}>
        <textarea
          id="composer-input"
          ref={textareaRef}
          rows={1}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void submit()
            }
          }}
          placeholder={placeholder}
          spellCheck={false}
          aria-label="输入消息"
        />
        <div className="composer-actions">
          <div className="composer-pipeline" aria-label="翻译管线">
            {translatingInput && <LoaderCircle size={13} className="animate-spin text-[var(--accent)]" />}
            {translatingOutput && <LoaderCircle size={13} className="animate-spin text-[var(--accent)]" />}
            {!translatingInput && !translatingOutput && <Languages size={13} className="opacity-65" />}
            <span className={cn(settings?.translateInput ? 'text-[var(--text-soft)]' : 'opacity-45')}>中文</span>
            <span className="composer-arrow">→</span>
            <span className="opacity-70">English</span>
            <span className="composer-arrow">→</span>
            <span className="opacity-70">Claude Code</span>
            {settings?.translateOutput && (
              <>
                <span className="composer-arrow">→</span>
                <span className="text-[var(--text-soft)]">中文</span>
              </>
            )}
          </div>
          {canStop ? (
            <button type="button" className="send-btn send-btn-stop" onClick={() => void cancelTurn()} title="停止本轮">
              <Square size={13} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              className="send-btn"
              onClick={() => void submit()}
              disabled={busy || !draft.trim()}
              title="发送 (Enter)"
            >
              {busy ? <LoaderCircle size={15} className="animate-spin" /> : <ArrowUp size={17} strokeWidth={2.2} />}
            </button>
          )}
        </div>
      </div>
      <div className="composer-hint">
        <span>Enter 发送 · Shift + Enter 换行</span>
        <span className="hidden sm:inline">WSL 只保留原版 Claude Code CLI，所有状态与翻译都在 Windows 侧</span>
      </div>
    </div>
  )
}