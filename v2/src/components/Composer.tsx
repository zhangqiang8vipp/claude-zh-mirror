import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, ChevronDown, CircleAlert, Folder, Languages, LoaderCircle, Square, X } from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { compactPath, cn } from '../lib/utils'
import type { EffortLevel, PermissionMode } from '../types'
import { ModelPicker, PermissionPicker } from './ComposerPickers'
import { FolderPickerDialog } from './FolderPickerDialog'
import { filterSlashCommands, SlashCommandMenu } from './SlashCommandMenu'
import type { SlashCommandInfo } from '../types'
import { Tooltip } from './ui/Tooltip'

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
  const slashCommands = useWorkbench((state) => state.slashCommands)
  const slashCommandsLoading = useWorkbench((state) => state.slashCommandsLoading)
  const slashCommandsError = useWorkbench((state) => state.slashCommandsError)
  const loadSlashCommands = useWorkbench((state) => state.loadSlashCommands)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [folderOpen, setFolderOpen] = useState(false)
  const [slashActive, setSlashActive] = useState(0)
  const [slashDismissed, setSlashDismissed] = useState(false)

  const status = session?.status || 'idle'
  const running = status === 'running' || status === 'cancelling'
  const translatingInput = status === 'translating_input'
  const translatingOutput = status === 'translating_output'
  const busy = running || translatingInput || translatingOutput || sending
  const canStop = running && status !== 'cancelling'
  const cwd = session?.cwd || settings?.defaultCwd || '/home/claude'
  const model = session?.model ?? settings?.model ?? ''
  const effort = (session?.effort ?? settings?.effort ?? 'high') as EffortLevel
  const fastMode = Boolean(session?.fastMode ?? settings?.fastMode ?? false)
  const ultracode = Boolean(session?.ultracode ?? settings?.ultracode ?? false)
  const permissionMode = (session?.permissionMode ?? settings?.permissionMode ?? 'acceptEdits') as PermissionMode
  const hasMessages = (session?.messages.length || 0) > 0
  const slashMatch = /^\/([^\s]*)$/.exec(draft)
  const slashQuery = slashMatch?.[1] || ''
  const slashOpen = Boolean(slashMatch) && !slashDismissed && !busy
  const slashFiltered = useMemo(() => filterSlashCommands(slashCommands, slashQuery), [slashCommands, slashQuery])
  const safeSlashActive = slashFiltered.length ? Math.min(slashActive, slashFiltered.length - 1) : 0

  useEffect(() => {
    void loadSlashCommands(cwd)
  }, [cwd, loadSlashCommands])

  useEffect(() => {
    setSlashActive(0)
  }, [slashQuery, slashOpen])

  function applySlashCommand(command: SlashCommandInfo) {
    const next = `/${command.name} `
    setDraft(next)
    setSlashDismissed(true)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(next.length, next.length)
    })
  }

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
            <Tooltip content="关闭">
              <button type="button" className="mini-icon-btn ml-auto" onClick={() => setComposerError(null)}>
                <X size={13} />
              </button>
            </Tooltip>
          </div>
        )}
        <div className="composer-shell">
          {slashOpen && (
            <SlashCommandMenu
              query={slashQuery}
              commands={slashCommands}
              loading={slashCommandsLoading}
              error={slashCommandsError}
              activeIndex={safeSlashActive}
              onActiveIndexChange={setSlashActive}
              onSelect={applySlashCommand}
              onRefresh={() => void loadSlashCommands(cwd, true)}
            />
          )}
          <div className={cn('composer', busy && 'composer-busy')}>
            <textarea
              id="composer-input"
              ref={textareaRef}
              rows={1}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value)
                setSlashDismissed(false)
              }}
              onKeyDown={(event) => {
                if (slashOpen) {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    if (slashFiltered.length) setSlashActive((index) => (index + 1) % slashFiltered.length)
                    return
                  }
                  if (event.key === 'ArrowUp') {
                    event.preventDefault()
                    if (slashFiltered.length) setSlashActive((index) => (index - 1 + slashFiltered.length) % slashFiltered.length)
                    return
                  }
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    setSlashDismissed(true)
                    return
                  }
                  if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.nativeEvent.isComposing) {
                    if (slashFiltered.length) {
                      event.preventDefault()
                      applySlashCommand(slashFiltered[safeSlashActive])
                      return
                    }
                    if (event.key === 'Tab') {
                      event.preventDefault()
                      return
                    }
                  }
                }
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
                  fastMode={fastMode}
                  ultracode={ultracode}
                  modelActual={session?.modelActual}
                  models={models}
                  modelsSource={modelsSource}
                  disabled={busy || !session}
                  onModelChange={(next) => void updateActiveSession({ model: next })}
                  onEffortChange={(next) => void updateActiveSession({ effort: next })}
                  onFastModeChange={(next) => void updateActiveSession({ fastMode: next })}
                  onUltracodeChange={(next) => void updateActiveSession({ ultracode: next })}
                />
                {canStop ? (
                  <Tooltip content="停止本轮">
                    <button type="button" className="send-btn send-btn-stop" onClick={() => void cancelTurn()}>
                      <Square size={13} fill="currentColor" />
                    </button>
                  </Tooltip>
                ) : (
                  <Tooltip content="发送 (Enter)">
                    <button
                      type="button"
                      className="send-btn"
                      onClick={() => void submit()}
                      disabled={busy || !draft.trim()}
                    >
                      {busy ? <LoaderCircle size={15} className="animate-spin" /> : <ArrowUp size={17} strokeWidth={2.2} />}
                    </button>
                  </Tooltip>
                )}
              </div>
            </div>
          </div>

          <div className="composer-underbar">
            <Tooltip content="选择工作文件夹">
              <button
                type="button"
                className="folder-chip"
                onClick={() => setFolderOpen(true)}
                disabled={!session}
              >
                <Folder size={14} />
                <span className="folder-chip-name">{folderTitle(cwd)}</span>
                <span className="folder-chip-path">{compactPath(cwd)}</span>
                <ChevronDown size={12} className="folder-chip-chevron" />
              </button>
            </Tooltip>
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
          <span>Enter 发送 · Shift + Enter 换行 · / 命令</span>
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