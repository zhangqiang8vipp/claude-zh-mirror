import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  ArrowUp,
  ChevronDown,
  CircleAlert,
  FileText,
  Folder,
  Gauge,
  Languages,
  Layers,
  LoaderCircle,
  Paperclip,
  Sparkles,
  Square,
  X,
  Zap,
} from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { api } from '../lib/api'
import { readDraftAttachments, type DraftAttachment } from '../lib/attachments'
import { compactPath, cn } from '../lib/utils'
import type { EffortLevel, FileSearchEntry, PermissionMode, SlashCommandInfo } from '../types'
import { ModelPicker, PermissionPicker } from './ComposerPickers'
import { FolderPickerDialog } from './FolderPickerDialog'
import { FileMentionMenu } from './FileMentionMenu'
import { ComposerMentionInput, type ComposerMentionInputHandle } from './ComposerMentionInput'
import { ComposerGitChip } from './git/ComposerGitChip'
import { QuotaPopover } from './QuotaPopover'
import { filterSlashCommands, SlashCommandMenu } from './SlashCommandMenu'
import { Tooltip } from './ui/Tooltip'

const PERMISSION_CYCLE: PermissionMode[] = ['manual', 'acceptEdits', 'auto', 'plan']
const PERMISSION_CYCLE_LABELS: Record<PermissionMode, string> = {
  manual: '逐项确认',
  acceptEdits: '自动改文件',
  auto: '智能自动',
  plan: '仅规划',
  dontAsk: '免打扰',
  bypassPermissions: '完全访问',
}

function folderTitle(posixPath: string) {
  if (posixPath === '/home/claude') return '主目录'
  if (posixPath === '/home/claude/projects') return 'projects'
  const parts = posixPath.split('/').filter(Boolean)
  return parts[parts.length - 1] || posixPath
}

function formatRateLimitText(status: string, utilization?: number) {
  const pct = typeof utilization === 'number' ? `${Math.round(utilization * 100)}%` : ''
  if (status === 'rejected') return '已触发限流'
  if (status === 'allowed_warning') return pct ? `配额预警 ${pct}` : '配额预警'
  return pct ? `配额 ${pct}` : ''
}

export function Composer() {
  const session = useWorkbench((state) => state.session)
  const settings = useWorkbench((state) => state.settings)
  const models = useWorkbench((state) => state.models)
  const modelsSource = useWorkbench((state) => state.modelsSource)
  const sending = useWorkbench((state) => state.sending)
  const queuedBySession = useWorkbench((state) => state.queuedBySession)
  const tasksBySession = useWorkbench((state) => state.tasksBySession)
  const suggestionBySession = useWorkbench((state) => state.suggestionBySession)
  const rateLimitBySession = useWorkbench((state) => state.rateLimitBySession)
  const contextUsageBySession = useWorkbench((state) => state.contextUsageBySession)
  const draft = useWorkbench((state) => state.composerDraft)
  const composerError = useWorkbench((state) => state.composerError)
  const setDraft = useWorkbench((state) => state.setComposerDraft)
  const setComposerError = useWorkbench((state) => state.setComposerError)
  const sendMessage = useWorkbench((state) => state.sendMessage)
  const cancelTurn = useWorkbench((state) => state.cancelTurn)
  const stopTask = useWorkbench((state) => state.stopTask)
  const backgroundTasks = useWorkbench((state) => state.backgroundTasks)
  const clearSuggestion = useWorkbench((state) => state.clearSuggestion)
  const refreshContextUsage = useWorkbench((state) => state.refreshContextUsage)
  const updateActiveSession = useWorkbench((state) => state.updateActiveSession)
  const newSession = useWorkbench((state) => state.newSession)
  const slashCommands = useWorkbench((state) => state.slashCommands)
  const slashCommandsLoading = useWorkbench((state) => state.slashCommandsLoading)
  const slashCommandsError = useWorkbench((state) => state.slashCommandsError)
  const loadSlashCommands = useWorkbench((state) => state.loadSlashCommands)
  const toast = useWorkbench((state) => state.toast)

  const editorRef = useRef<ComposerMentionInputHandle>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [textBeforeCaret, setTextBeforeCaret] = useState(draft)
  const [folderOpen, setFolderOpen] = useState(false)
  const [attachments, setAttachments] = useState<DraftAttachment[]>([])
  const [dragOver, setDragOver] = useState(false)
  const [slashActive, setSlashActive] = useState(0)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [mentionActive, setMentionActive] = useState(0)
  const [mentionDismissed, setMentionDismissed] = useState(false)
  const [mentionResults, setMentionResults] = useState<FileSearchEntry[]>([])
  const [mentionLoading, setMentionLoading] = useState(false)
  const historyCursorRef = useRef(-1)
  const historyStashRef = useRef('')

  const sessionId = session?.id || ''
  const status = session?.status || 'idle'
  const running = status === 'running' || status === 'cancelling'
  const translatingInput = status === 'translating_input'
  const translatingOutput = status === 'translating_output'
  const busy = running || translatingInput || translatingOutput || sending
  const canStop = running && status !== 'cancelling'
  const canStreamEnqueue = canStop
  const inputLocked = translatingInput || sending || status === 'cancelling'
  const controlsDisabled = translatingInput || status === 'cancelling' || !session
  const queuedItems = sessionId ? queuedBySession[sessionId] || [] : []
  const runningTasks = sessionId ? tasksBySession[sessionId] || [] : []
  const suggestion = sessionId ? suggestionBySession[sessionId] || null : null
  const rateLimit = sessionId ? rateLimitBySession[sessionId] || null : null
  const contextUsage = sessionId ? contextUsageBySession[sessionId] || null : null

  const cwd = session?.cwd || settings?.defaultCwd || '/home/claude'
  const model = session?.model ?? settings?.model ?? ''
  const effort = (session?.effort ?? settings?.effort ?? 'high') as EffortLevel
  const fastMode = Boolean(session?.fastMode ?? settings?.fastMode ?? false)
  const ultracode = Boolean(session?.ultracode ?? settings?.ultracode ?? false)
  const permissionMode = (session?.permissionMode ?? settings?.permissionMode ?? 'manual') as PermissionMode
  const hasMessages = (session?.messages.length || 0) > 0

  const slashMatch = /^\/([^\s]*)$/.exec(textBeforeCaret)
  const slashQuery = slashMatch?.[1] || ''
  const slashOpen = Boolean(slashMatch) && !slashDismissed && !busy
  const slashFiltered = useMemo(() => filterSlashCommands(slashCommands, slashQuery), [slashCommands, slashQuery])
  const safeSlashActive = slashFiltered.length ? Math.min(slashActive, slashFiltered.length - 1) : 0

  const mentionMatch = !slashOpen ? /(?:^|\s)@([^\s]*)$/.exec(textBeforeCaret) : null
  const mentionQuery = mentionMatch ? mentionMatch[1] : ''
  const mentionOpen = Boolean(mentionMatch) && !mentionDismissed && Boolean(session)
  const safeMentionActive = mentionResults.length ? Math.min(mentionActive, mentionResults.length - 1) : 0

  useEffect(() => {
    if (!session) return
    void loadSlashCommands(cwd)
  }, [session, cwd, loadSlashCommands])

  useEffect(() => {
    if (sessionId && session?.claudeSessionId && !contextUsage) {
      void refreshContextUsage(sessionId)
    }
  }, [sessionId, session?.claudeSessionId, contextUsage, refreshContextUsage])

  useEffect(() => {
    setSlashActive(0)
  }, [slashQuery, slashOpen])

  useEffect(() => {
    if (!mentionOpen) return
    let cancelled = false
    setMentionActive(0)
    const timer = window.setTimeout(() => {
      setMentionLoading(true)
      void api
        .searchFiles(mentionQuery, cwd, 20)
        .then((res) => {
          if (!cancelled) setMentionResults(res.results || [])
        })
        .catch(() => {
          if (!cancelled) setMentionResults([])
        })
        .finally(() => {
          if (!cancelled) setMentionLoading(false)
        })
    }, 100)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [mentionOpen, mentionQuery, cwd])

  const userHistory = useMemo(
    () => (session?.messages || [])
      .filter((msg) => msg.role === 'user')
      .map((msg) => (msg.textZh || msg.textEn || '').trim())
      .filter(Boolean),
    [session?.messages],
  )

  useEffect(() => {
    historyCursorRef.current = -1
    historyStashRef.current = ''
  }, [sessionId])

  useEffect(() => {
    if (!draft) setTextBeforeCaret('')
  }, [draft])

  useEffect(() => {
    if (!busy) editorRef.current?.focus()
  }, [session?.id, busy])

  function applySlashCommand(command: SlashCommandInfo) {
    setSlashDismissed(true)
    editorRef.current?.insertSlashCommand(command)
  }

  function applyFileMention(entry: FileSearchEntry) {
    setMentionDismissed(true)
    editorRef.current?.insertMention(entry)
  }

  async function addFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList || [])
    if (!files.length) return
    const { added, errors } = await readDraftAttachments(files, attachments.length)
    if (added.length) setAttachments((prev) => [...prev, ...added])
    if (errors.length) toast(errors.join('；'), 'error')
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragOver(false)
    if (event.dataTransfer?.files?.length) {
      void addFiles(event.dataTransfer.files)
    }
  }

  async function submit(mode?: 'queue' | 'interrupt', explicitText?: string) {
    const text = (explicitText ?? draft).trim()
    const payload = explicitText === undefined
      ? attachments.map(({ name, mediaType, data, thumbDataUrl }) => ({ name, mediaType, data, thumbDataUrl }))
      : []
    if ((!text && payload.length === 0) || inputLocked) return
    if (canStreamEnqueue) {
      const targetMode = mode === 'interrupt' ? 'interrupt' : 'queue'
      await sendMessage(text, {
        mode: targetMode,
        priority: targetMode === 'interrupt' ? 'now' : 'next',
        attachments: payload,
      })
      if (explicitText === undefined) setAttachments([])
      return
    }
    if (busy) return
    await sendMessage(text, { attachments: payload })
    if (explicitText === undefined) setAttachments([])
  }

  async function handleFolderSelect(posixPath: string) {
    setFolderOpen(false)
    if (hasMessages) await newSession(posixPath)
    else await updateActiveSession({ cwd: posixPath })
  }

  const contextPct = typeof contextUsage?.percentage === 'number'
    ? Math.max(0, Math.min(100, Math.round(contextUsage.percentage)))
    : null
  const showRateLimit = Boolean(
    rateLimit &&
    (rateLimit.status === 'rejected' ||
      rateLimit.status === 'allowed_warning' ||
      (typeof rateLimit.utilization === 'number' && rateLimit.utilization >= 0.75)),
  )
  const canSend = Boolean(draft.trim() || attachments.length > 0)

  const placeholder = translatingInput
    ? '正在把中文改写成英文，尚未发送给 Claude…'
    : translatingOutput
      ? '回答已完成，正在生成中文译文…'
      : canStreamEnqueue
        ? '继续输入：Enter 原生排队，Ctrl+Enter 打断并发送，@ 引用文件…'
        : running
          ? '正在停止本轮…'
          : '描述你想做的事，支持粘贴图片、@ 引用文件、/ 斜杠命令…'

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
        <div
          className={cn('composer-shell', dragOver && 'is-drag-over')}
          onDragOver={(event) => {
            event.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
        >
          {runningTasks.length > 0 && (
            <div className="composer-tasks-strip" aria-label="运行中的任务">
              <span className="composer-queue-label">任务 {runningTasks.length}</span>
              <div className="composer-tasks-list">
                {runningTasks.slice(0, 3).map((task) => (
                  <span key={task.id} className="composer-task-chip">
                    <LoaderCircle size={11} className="animate-spin shrink-0 text-[var(--accent)]" />
                    <span className="composer-queue-text">{task.summary || task.description}</span>
                    {!task.isBackgrounded && (
                      <Tooltip content="转入后台继续运行">
                        <button
                          type="button"
                          className="composer-task-action"
                          onClick={() => void backgroundTasks(task.toolUseId || undefined)}
                        >
                          转后台
                        </button>
                      </Tooltip>
                    )}
                    <Tooltip content="停止该任务">
                      <button
                        type="button"
                        className="composer-task-action is-stop"
                        onClick={() => void stopTask(task.id)}
                      >
                        停止
                      </button>
                    </Tooltip>
                  </span>
                ))}
              </div>
            </div>
          )}

          {queuedItems.length > 0 && (
            <div className="composer-queue-strip" aria-label="SDK 排队消息">
              <span className="composer-queue-label">排队 {queuedItems.length}</span>
              <div className="composer-queue-list">
                {queuedItems.slice(0, 3).map((item) => (
                  <span key={item.id} className={cn('composer-queue-chip', item.priority === 'now' && 'is-urgent')}>
                    <span className="composer-queue-tag">{item.priority === 'now' ? '插队' : '排队'}</span>
                    <span className="composer-queue-text">{item.textZh}</span>
                  </span>
                ))}
                {queuedItems.length > 3 && <span className="composer-queue-more">+{queuedItems.length - 3}</span>}
              </div>
            </div>
          )}

          {!busy && suggestion && (
            <div className="composer-suggestion-strip">
              <Tooltip content={suggestion.en}>
                <button
                  type="button"
                  className="composer-suggestion-chip"
                  onClick={() => void submit(undefined, suggestion.en)}
                >
                  <Sparkles size={12} />
                  <span className="truncate">{suggestion.zh || suggestion.en}</span>
                </button>
              </Tooltip>
              <button
                type="button"
                className="mini-icon-btn"
                aria-label="关闭建议"
                onClick={() => clearSuggestion(sessionId)}
              >
                <X size={12} />
              </button>
            </div>
          )}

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

          {mentionOpen && (
            <FileMentionMenu
              query={mentionQuery}
              results={mentionResults}
              loading={mentionLoading}
              activeIndex={safeMentionActive}
              onActiveIndexChange={setMentionActive}
              onSelect={applyFileMention}
            />
          )}

          <div className={cn('composer', busy && 'composer-busy')}>
            {attachments.length > 0 && (
              <div className="composer-attach-strip" aria-label="待发送附件">
                {attachments.map((item) => (
                  <div key={item.id} className="composer-attach-chip">
                    {item.kind === 'image' && item.thumbDataUrl ? (
                      <img src={item.thumbDataUrl} alt={item.name} className="composer-attach-thumb" />
                    ) : (
                      <FileText size={13} className="shrink-0 opacity-70" />
                    )}
                    <span className="composer-attach-name">{item.name}</span>
                    <button
                      type="button"
                      className="composer-attach-remove"
                      aria-label={`移除 ${item.name}`}
                      onClick={() => setAttachments((prev) => prev.filter((att) => att.id !== item.id))}
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <ComposerMentionInput
              id="composer-input"
              ref={editorRef}
              value={draft}
              placeholder={placeholder}
              ariaLabel="输入消息"
              onPasteFiles={(files) => void addFiles(files)}
              onChange={(next, beforeCaret) => {
                historyCursorRef.current = -1
                setDraft(next)
                setTextBeforeCaret(beforeCaret)
                setSlashDismissed(false)
                setMentionDismissed(false)
              }}
              onCaretChange={(beforeCaret) => {
                setTextBeforeCaret(beforeCaret)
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
                  if (event.key === 'Home') {
                    event.preventDefault()
                    setSlashActive(0)
                    return
                  }
                  if (event.key === 'End') {
                    event.preventDefault()
                    if (slashFiltered.length) setSlashActive(slashFiltered.length - 1)
                    return
                  }
                  if (event.key === 'PageDown') {
                    event.preventDefault()
                    if (slashFiltered.length) setSlashActive((index) => Math.min(slashFiltered.length - 1, index + 6))
                    return
                  }
                  if (event.key === 'PageUp') {
                    event.preventDefault()
                    if (slashFiltered.length) setSlashActive((index) => Math.max(0, index - 6))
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
                if (mentionOpen) {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    if (mentionResults.length) setMentionActive((index) => (index + 1) % mentionResults.length)
                    return
                  }
                  if (event.key === 'ArrowUp') {
                    event.preventDefault()
                    if (mentionResults.length) setMentionActive((index) => (index - 1 + mentionResults.length) % mentionResults.length)
                    return
                  }
                  if (event.key === 'Home') {
                    event.preventDefault()
                    setMentionActive(0)
                    return
                  }
                  if (event.key === 'End') {
                    event.preventDefault()
                    if (mentionResults.length) setMentionActive(mentionResults.length - 1)
                    return
                  }
                  if (event.key === 'PageDown') {
                    event.preventDefault()
                    if (mentionResults.length) setMentionActive((index) => Math.min(mentionResults.length - 1, index + 6))
                    return
                  }
                  if (event.key === 'PageUp') {
                    event.preventDefault()
                    if (mentionResults.length) setMentionActive((index) => Math.max(0, index - 6))
                    return
                  }
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    setMentionDismissed(true)
                    return
                  }
                  if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.nativeEvent.isComposing && mentionResults.length) {
                    event.preventDefault()
                    applyFileMention(mentionResults[safeMentionActive])
                    return
                  }
                }
                if (event.key === 'Tab' && event.shiftKey && !event.nativeEvent.isComposing && !controlsDisabled) {
                  event.preventDefault()
                  const currentIdx = PERMISSION_CYCLE.indexOf(permissionMode)
                  const nextMode = PERMISSION_CYCLE[(currentIdx + 1) % PERMISSION_CYCLE.length]
                  void updateActiveSession({ permissionMode: nextMode })
                  toast(`权限模式：${PERMISSION_CYCLE_LABELS[nextMode]}（Shift+Tab 切换）`, 'info')
                  return
                }
                if (event.key === 'ArrowUp' && !event.nativeEvent.isComposing && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
                  const browsing = historyCursorRef.current >= 0
                  if ((!draft.trim() || browsing) && userHistory.length > 0) {
                    const nextIdx = browsing
                      ? Math.min(userHistory.length - 1, historyCursorRef.current + 1)
                      : 0
                    if (!browsing) historyStashRef.current = draft
                    historyCursorRef.current = nextIdx
                    const recalled = userHistory[userHistory.length - 1 - nextIdx]
                    event.preventDefault()
                    setDraft(recalled)
                    setTextBeforeCaret(recalled)
                    requestAnimationFrame(() => editorRef.current?.setTextAndCaretEnd(recalled))
                    return
                  }
                }
                if (event.key === 'ArrowDown' && !event.nativeEvent.isComposing && historyCursorRef.current >= 0) {
                  const nextIdx = historyCursorRef.current - 1
                  event.preventDefault()
                  if (nextIdx < 0) {
                    historyCursorRef.current = -1
                    const restored = historyStashRef.current
                    setDraft(restored)
                    setTextBeforeCaret(restored)
                    requestAnimationFrame(() => editorRef.current?.setTextAndCaretEnd(restored))
                  } else {
                    historyCursorRef.current = nextIdx
                    const recalled = userHistory[userHistory.length - 1 - nextIdx]
                    setDraft(recalled)
                    setTextBeforeCaret(recalled)
                    requestAnimationFrame(() => editorRef.current?.setTextAndCaretEnd(recalled))
                  }
                  return
                }
                if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                  if (suggestion && !busy) {
                    event.preventDefault()
                    clearSuggestion(sessionId)
                    return
                  }
                  if (canStop) {
                    event.preventDefault()
                    void cancelTurn()
                    return
                  }
                }
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  historyCursorRef.current = -1
                  historyStashRef.current = ''
                  if ((event.ctrlKey || event.metaKey) && canStreamEnqueue) {
                    void submit('interrupt')
                  } else {
                    void submit(canStreamEnqueue ? 'queue' : undefined)
                  }
                }
              }}
            />
            <div className="composer-toolbar">
              <div className="composer-tools-left">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,.txt,.md,.json,.ts,.tsx,.js,.jsx,.py,.css,.html,.yml,.yaml,.csv,.log"
                  onChange={(event) => {
                    if (event.target.files?.length) void addFiles(event.target.files)
                    event.target.value = ''
                  }}
                />
                <Tooltip content="添加图片、PDF 或文本文件（也支持直接粘贴/拖拽）">
                  <button
                    type="button"
                    className="mini-icon-btn composer-attach-btn"
                    aria-label="添加附件"
                    disabled={controlsDisabled}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Paperclip size={14} />
                  </button>
                </Tooltip>
                <PermissionPicker
                  value={permissionMode}
                  disabled={controlsDisabled}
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
                  disabled={controlsDisabled}
                  onModelChange={(next) => void updateActiveSession({ model: next })}
                  onEffortChange={(next) => void updateActiveSession({ effort: next })}
                  onFastModeChange={(next) => void updateActiveSession({ fastMode: next })}
                  onUltracodeChange={(next) => void updateActiveSession({ ultracode: next })}
                />
                {canStreamEnqueue && canSend && (
                  <>
                    <Tooltip content="打断当前输出并立即发送 (Ctrl+Enter)">
                      <button
                        type="button"
                        className="send-btn send-btn-interrupt"
                        aria-label="打断并发送"
                        disabled={inputLocked}
                        onClick={() => void submit('interrupt')}
                      >
                        {sending ? <LoaderCircle size={13} className="animate-spin" /> : <Zap size={13} />}
                      </button>
                    </Tooltip>
                    <Tooltip content="原生排队：发往运行中 SDK 会话 (Enter)">
                      <button
                        type="button"
                        className="send-btn"
                        aria-label="排队发送"
                        disabled={inputLocked}
                        onClick={() => void submit('queue')}
                      >
                        <ArrowUp size={16} strokeWidth={2.2} />
                      </button>
                    </Tooltip>
                  </>
                )}
                {canStop ? (
                  <Tooltip content="停止本轮">
                    <button type="button" className="send-btn send-btn-stop" aria-label="停止本轮" onClick={() => void cancelTurn()}>
                      <Square size={13} fill="currentColor" />
                    </button>
                  </Tooltip>
                ) : (
                  <Tooltip content="发送 (Enter)">
                    <button
                      type="button"
                      className="send-btn"
                      onClick={() => void submit()}
                      disabled={busy || !canSend}
                    >
                      {busy ? <LoaderCircle size={15} className="animate-spin" /> : <ArrowUp size={17} strokeWidth={2.2} />}
                    </button>
                  </Tooltip>
                )}
              </div>
            </div>
          </div>

          <div className="composer-underbar">
            <div className="composer-underbar-left">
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
              {session && <ComposerGitChip cwd={cwd} sessionId={session.id} sessionStatus={session.status} />}
            </div>
            <div className="composer-underbar-right">
              <QuotaPopover />
              {showRateLimit && rateLimit && rateLimit.status === 'rejected' && (
                <span className="rate-limit-pill is-danger">
                  <Gauge size={11} />
                  {formatRateLimitText(rateLimit.status, rateLimit.utilization)}
                </span>
              )}
              {contextPct !== null && (
                <Tooltip
                  content={`上下文已用 ${contextPct}%${contextUsage?.totalTokens ? `（${Math.round(contextUsage.totalTokens / 1000)}k/${Math.round((contextUsage.maxTokens || 200000) / 1000)}k）` : ''}，点击执行 /compact 压缩`}
                >
                  <button
                    type="button"
                    className={cn('context-pill', contextPct >= 80 && 'is-warn')}
                    disabled={busy}
                    onClick={() => void submit(undefined, '/compact')}
                  >
                    <Layers size={11} />
                    <span>{contextPct}%</span>
                  </button>
                </Tooltip>
              )}
              <div className="composer-pipeline" aria-label="翻译状态">
                {translatingInput || translatingOutput ? (
                  <LoaderCircle size={12} className="animate-spin text-[var(--accent)]" />
                ) : (
                  <Languages size={12} className="opacity-65" />
                )}
                <span className={cn(settings?.translateInput ? 'text-[var(--text-soft)]' : 'opacity-45')}>中文</span>
                <span className="composer-arrow">⇄</span>
                <span className="opacity-70">English</span>
              </div>
            </div>
          </div>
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
