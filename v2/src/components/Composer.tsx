import { useEffect, useRef, useState } from 'react'
import { ArrowUp, ChevronDown, CircleAlert, Folder, Languages, LoaderCircle, Square, X } from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { compactPath, cn } from '../lib/utils'
import type { EffortLevel, PermissionMode } from '../types'
import { ModelPicker, PermissionPicker } from './ComposerPickers'
import { FolderPickerDialog } from './FolderPickerDialog'

function folderTitle(posixPath: string) {
  if (posixPath === '/home/claude') return '主目录'
  if (posixPath === '/home/claude/projects') return 'projects'
  const parts = posixPath.split('/').filter(Boolean)
  return parts[parts.length - 1] || posixPath
}

export function Composer() {
  const session = useWorkbench((state) => state.session)
  const settings = useWorkbench((state) => state.settings)
  const models = useWorkbench((state) => state.models)
  const modelsSource = useWorkbench((state) => state.modelsSource)
  const sending = useWorkbench((state) => state.sending)
  const draft = useWorkbench((state) => state.composerDraft)
  const composerError = useWorkbench((state) => state.composerError)
  const setDraft = useWorkbench((state) => state.setComposerDraft)
  const setComposerError = useWorkbench((state) => state.setComposerError)
  const sendMessage = useWorkbench((state) => state.sendMessage)
  const cancelTurn = useWorkbench((state) => state.cancelTurn)
  const updateActiveSession = useWorkbench((state) => state.updateActiveSession)
  const newSession = useWorkbench((state) => state.newSession)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [folderOpen, setFolderOpen] = useState(false)

  const status = session?.status || 'idle'
  const running = status === 'running' || status === 'cancelling'
  const translatingInput = status === 'translating_input'
  const translatingOutput = status === 'translating_output'
  const busy = running || translatingInput || translatingOutput || sending
  const canStop = running && status !== 'cancelling'
  const cwd = session?.cwd || settings?.defaultCwd || '/home/claude'
  const model = session?.model ?? settings?.model ?? ''
  const effort = (session?.effort ?? settings?.effort ?? 'high') as EffortLevel
  const permissionMode = (session?.permissionMode ?? settings?.permissionMode ?? 'acceptEdits') as PermissionMode
  const hasMessages = (session?.messages.length || 0) > 0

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

  async function handleFolderSelect(posixPath: string) {
    setFolderOpen(false)
    if (hasMessages) {
      await newSession(posixPath)
    } else {
      await updateActiveSession({ cwd: posixPath })
    }
  }

  const placeholder = translatingInput
    ? '正在把中文改写成英文，尚未发送给 Claude…'
    : translatingOutput
      ? '回答已完成，正在生成中文译文…'
      : running
        ? 'Claude 正在执行，可点击右侧停止'
        : '描述你想做的事，中文即可…'

  return (
    <>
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
        <div className="composer-shell">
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
            <div className="composer-toolbar">
              <div className="composer-tools-left">
                <PermissionPicker
                  value={permissionMode}
                  disabled={busy || !session}
                  onChange={(mode) => void updateActiveSession({ permissionMode: mode })}
                />
              </div>
              <div className="composer-tools-right">
                <ModelPicker
                  model={model}
                  effort={effort}
                  modelActual={session?.modelActual}
                  models={models}
                  modelsSource={modelsSource}
                  disabled={busy || !session}
                  onModelChange={(next) => void updateActiveSession({ model: next })}
                  onEffortChange={(next) => void updateActiveSession({ effort: next })}
                />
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
          </div>

          <div className="composer-underbar">
            <button
              type="button"
              className="folder-chip"
              onClick={() => setFolderOpen(true)}
              disabled={!session}
              title="选择工作文件夹"
            >
              <Folder size={14} />
              <span className="folder-chip-name">{folderTitle(cwd)}</span>
              <span className="folder-chip-path">{compactPath(cwd)}</span>
              <ChevronDown size={12} className="folder-chip-chevron" />
            </button>
            <div className="composer-pipeline" aria-label="翻译管线">
              {translatingInput || translatingOutput ? (
                <LoaderCircle size={12} className="animate-spin text-[var(--accent)]" />
              ) : (
                <Languages size={12} className="opacity-65" />
              )}
              <span className={cn(settings?.translateInput ? 'text-[var(--text-soft)]' : 'opacity-45')}>中文</span>
              <span className="composer-arrow">⇄</span>
              <span className="opacity-70">English</span>
              <span className="composer-arrow">·</span>
              <span className="opacity-60">Windows 侧翻译</span>
            </div>
          </div>
        </div>
        <div className="composer-hint">
          <span>Enter 发送 · Shift + Enter 换行</span>
          <span className="hidden sm:inline">官方 Claude Agent SDK · 自定义 spawn → WSL CLI · 非 ACP</span>
        </div>
      </div>
      <FolderPickerDialog
        open={folderOpen}
        currentCwd={cwd}
        hasMessages={hasMessages}
        onClose={() => setFolderOpen(false)}
        onSelect={(posixPath) => void handleFolderSelect(posixPath)}
      />
    </>
  )
}