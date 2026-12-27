import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCheck2,
  KeyRound,
  RefreshCw,
  ShieldX,
  TerminalSquare,
  UserRound,
  Webhook,
  Wrench,
  X,
} from 'lucide-react'
import type { AssistantMessage, SessionEvent } from '../types'
import { api } from '../lib/api'
import { copyText, formatTime } from '../lib/utils'
import { useWorkbench } from '../store/useWorkbench'
import { DialogShell } from './ui/DialogShell'
import { Tooltip } from './ui/Tooltip'

interface ParsedSubagentEntry {
  key: string
  role: 'user' | 'assistant' | 'system'
  model: string | null
  time: string | null
  texts: string[]
  tools: Array<{ name: string; detail: string; isResult?: boolean; isError?: boolean }>
}

function summarizeToolValue(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item : item && typeof item === 'object' && 'text' in item ? String((item as { text?: unknown }).text || '') : ''))
      .filter(Boolean)
      .join('\n')
      .trim()
  }
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>
    const pick = rec.command || rec.url || rec.query || rec.file_path || rec.path || rec.pattern || rec.prompt
    if (typeof pick === 'string' && pick.trim()) return pick.trim()
    try {
      return JSON.stringify(rec, null, 2)
    } catch {
      return String(rec)
    }
  }
  return value == null ? '' : String(value)
}

function parseSubagentEntry(raw: unknown, index: number): ParsedSubagentEntry {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const msg = obj.message && typeof obj.message === 'object' ? (obj.message as Record<string, unknown>) : {}
  const rawRole = String(obj.type || msg.role || 'system').toLowerCase()
  const role: ParsedSubagentEntry['role'] = rawRole === 'user' ? 'user' : rawRole === 'assistant' ? 'assistant' : 'system'
  const model = typeof msg.model === 'string' ? msg.model : null
  const ts = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN
  const time = Number.isNaN(ts) ? null : formatTime(ts)
  const content = msg.content ?? obj.content

  const texts: string[] = []
  const tools: ParsedSubagentEntry['tools'] = []

  if (typeof content === 'string' && content.trim()) {
    texts.push(content.trim())
  } else if (Array.isArray(content)) {
    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      const p = part as Record<string, unknown>
      if (p.type === 'text' && typeof p.text === 'string' && p.text.trim()) {
        texts.push(p.text.trim())
      } else if (p.type === 'tool_use') {
        tools.push({
          name: String(p.name || 'tool'),
          detail: summarizeToolValue(p.input).slice(0, 600),
        })
      } else if (p.type === 'tool_result') {
        tools.push({
          name: p.is_error ? '工具报错' : '工具返回',
          detail: summarizeToolValue(p.content).slice(0, 600),
          isResult: true,
          isError: Boolean(p.is_error),
        })
      }
    }
  }

  return {
    key: String(obj.uuid || `${role}-${index}`),
    role,
    model,
    time,
    texts,
    tools,
  }
}

interface TelemetryBuckets {
  retries: SessionEvent[]
  controlProgress: SessionEvent[]
  pluginInstalls: SessionEvent[]
  denials: SessionEvent[]
  writesLost: SessionEvent[]
  refusals: SessionEvent[]
  localOutputs: SessionEvent[]
  authEvents: SessionEvent[]
  statusNotices: SessionEvent[]
  filesPersisted: Array<{ filename: string; file_id?: string }>
  filesFailed: Array<{ filename: string; error?: string }>
  memories: Array<{ path?: string; content?: string; scope?: string }>
  summaries: string[]
  hooks: SessionEvent[]
}

/**
 * Renders structured SDK telemetry events that previously lived silently in `message.telemetry`:
 * API retries, permission denials, write-loss warnings, model refusal fallbacks, local command
 * outputs, auth status, persisted files, recalled memories, hook traces, and subagent replay.
 */
export function MessageTelemetryStrip({ message }: { message: AssistantMessage }) {
  const session = useWorkbench((state) => state.session)
  const openFile = useWorkbench((state) => state.openFile)
  const setInspectorOpen = useWorkbench((state) => state.setInspectorOpen)
  const [hooksOpen, setHooksOpen] = useState(false)
  const [memOpen, setMemOpen] = useState(false)
  const [subOpen, setSubOpen] = useState(false)
  const [subLoading, setSubLoading] = useState(false)
  const [subAgents, setSubAgents] = useState<string[]>([])
  const [activeAgent, setActiveAgent] = useState<string>('')
  const [subMessages, setSubMessages] = useState<unknown[]>([])
  const [subError, setSubError] = useState<string | null>(null)
  const [subView, setSubView] = useState<'chat' | 'json'>('chat')
  const [subCopied, setSubCopied] = useState(false)

  const parsedSubMessages = useMemo(
    () => subMessages.slice(-40).map((entry, idx) => parseSubagentEntry(entry, idx)),
    [subMessages],
  )
  const subJsonText = useMemo(
    () => (subMessages.length > 0 ? JSON.stringify(subMessages.slice(-40), null, 2) : ''),
    [subMessages],
  )

  const telemetry = message.telemetry
  const hasSubagentTool = useMemo(
    () => (message.tools || []).some((t) => /^(agent|task)$/i.test(t.name)),
    [message.tools],
  )

  const buckets = useMemo<TelemetryBuckets>(() => {
    const out: TelemetryBuckets = {
      retries: [],
      controlProgress: [],
      pluginInstalls: [],
      denials: [],
      writesLost: [],
      refusals: [],
      localOutputs: [],
      authEvents: [],
      statusNotices: [],
      filesPersisted: [],
      filesFailed: [],
      memories: [],
      summaries: [],
      hooks: [],
    }
    if (!Array.isArray(telemetry)) return out
    for (const ev of telemetry) {
      if (!ev || typeof ev !== 'object') continue
      switch (ev.type) {
        case 'api.retry':
          out.retries.push(ev)
          break
        case 'control.progress':
          out.controlProgress.push(ev)
          break
        case 'plugin.install':
          out.pluginInstalls.push(ev)
          break
        case 'permission.denied':
          out.denials.push(ev)
          break
        case 'session.writes_lost':
          out.writesLost.push(ev)
          break
        case 'model.refusal_fallback':
        case 'model.refusal_no_fallback':
          out.refusals.push(ev)
          break
        case 'local.command_output':
          if (ev.content) out.localOutputs.push(ev)
          break
        case 'auth.status':
          out.authEvents.push(ev)
          break
        case 'sdk.status':
          if (ev.compactError || ev.status === 'compacting') out.statusNotices.push(ev)
          break
        case 'sdk.informational':
        case 'sdk.notification':
        case 'conversation.reset':
        case 'mirror.error':
        case 'worker.shutting_down':
          out.statusNotices.push(ev)
          break
        case 'files.persisted':
          if (Array.isArray(ev.files)) out.filesPersisted.push(...(ev.files as Array<{ filename: string; file_id?: string }>))
          if (Array.isArray(ev.failed)) out.filesFailed.push(...(ev.failed as Array<{ filename: string; error?: string }>))
          break
        case 'memory.recall':
          if (Array.isArray(ev.memories)) out.memories.push(...(ev.memories as Array<{ path?: string; content?: string; scope?: string }>))
          break
        case 'tool.summary':
          if (typeof ev.summary === 'string' && ev.summary.trim()) out.summaries.push(ev.summary.trim())
          break
        case 'hook.event':
          out.hooks.push(ev)
          break
        default:
          break
      }
    }
    return out
  }, [telemetry])

  const claudeSessionId = session?.claudeSessionId || message.claudeSessionId
  const nothingToShow =
    !buckets.retries.length &&
    !buckets.controlProgress.length &&
    !buckets.pluginInstalls.length &&
    !buckets.denials.length &&
    !buckets.writesLost.length &&
    !buckets.refusals.length &&
    !buckets.localOutputs.length &&
    !buckets.authEvents.length &&
    !buckets.statusNotices.length &&
    !buckets.filesPersisted.length &&
    !buckets.filesFailed.length &&
    !buckets.memories.length &&
    !buckets.summaries.length &&
    !buckets.hooks.length &&
    !(hasSubagentTool && claudeSessionId)

  if (nothingToShow) return null

  const lastRetry = buckets.retries[buckets.retries.length - 1]
  const lastControlProgress = buckets.controlProgress[buckets.controlProgress.length - 1]
  const lastPluginInstall = buckets.pluginInstalls[buckets.pluginInstalls.length - 1]
  const lastAuth = buckets.authEvents[buckets.authEvents.length - 1]

  async function openSubagents() {
    if (!claudeSessionId) return
    setSubOpen(true)
    setSubLoading(true)
    setSubError(null)
    try {
      const res = await api.listSubagents(claudeSessionId, session?.cwd)
      setSubAgents(res.agents || [])
      if (res.agents?.length) {
        const first = res.agents[0]
        setActiveAgent(first)
        const msgs = await api.getSubagentMessages(claudeSessionId, first, session?.cwd)
        setSubMessages(msgs.messages || [])
      } else {
        setActiveAgent('')
        setSubMessages([])
      }
    } catch (error) {
      setSubError(error instanceof Error ? error.message : '读取子代理记录失败')
    } finally {
      setSubLoading(false)
    }
  }

  async function selectAgent(agentId: string) {
    if (!claudeSessionId) return
    setActiveAgent(agentId)
    setSubLoading(true)
    setSubError(null)
    try {
      const res = await api.getSubagentMessages(claudeSessionId, agentId, session?.cwd)
      setSubMessages(res.messages || [])
    } catch (error) {
      setSubError(error instanceof Error ? error.message : '读取消息失败')
    } finally {
      setSubLoading(false)
    }
  }

  function handleOpenPersistedFile(filename: string) {
    if (!filename) return
    const target = filename.startsWith('/') ? filename : `${(session?.cwd || '/home/claude').replace(/\/+$/, '')}/${filename}`
    setInspectorOpen(true)
    void openFile(target)
  }

  return (
    <div className="telemetry-strip">
      {buckets.writesLost.map((ev, i) => (
        <div key={`wl-${i}`} className="telemetry-banner is-danger">
          <AlertTriangle size={12} />
          <span>会话写盘丢失（{String(ev.errorCode || 'unknown')}），建议立即备份当前对话内容。</span>
        </div>
      ))}

      {buckets.refusals.map((ev, i) => (
        <div key={`rf-${i}`} className="telemetry-banner is-warn">
          <AlertTriangle size={12} />
          {ev.type === 'model.refusal_fallback' ? (
            <span>
              模型拒答并已切换（{String(ev.originalModel || '')} → {String(ev.fallbackModel || '')} · {String(ev.direction || 'retry')}）
            </span>
          ) : (
            <span>
              模型拒答（{String(ev.originalModel || '')}）：{String(ev.explanation || ev.content || ev.category || '无可用回退模型')}
            </span>
          )}
        </div>
      ))}

      {buckets.denials.map((ev, i) => (
        <div key={`pd-${i}`} className="telemetry-banner is-warn">
          <ShieldX size={12} />
          <span>
            工具被拒绝：{String(ev.toolName || 'tool')}
            {ev.decisionReason || ev.message ? ` · ${String(ev.decisionReason || ev.message)}` : ''}
          </span>
        </div>
      ))}

      {lastRetry && (
        <div className="telemetry-chip is-warn">
          <RefreshCw size={11} />
          <span>
            API 重试 {String(lastRetry.attempt ?? '?')}/{String(lastRetry.maxRetries ?? '?')}
            {typeof lastRetry.retryDelayMs === 'number' ? ` · ${(lastRetry.retryDelayMs / 1000).toFixed(1)}s` : ''}
            {lastRetry.errorStatus ? ` · HTTP ${String(lastRetry.errorStatus)}` : ''}
          </span>
        </div>
      )}

      {lastControlProgress && lastControlProgress.status === 'api_retry' && (
        <div className="telemetry-chip is-warn">
          <RefreshCw size={11} />
          <span>
            控制请求重试 {String(lastControlProgress.attempt ?? '?')}/{String(lastControlProgress.maxRetries ?? '?')}
            {typeof lastControlProgress.retryDelayMs === 'number' ? ` · ${(lastControlProgress.retryDelayMs / 1000).toFixed(1)}s` : ''}
            {lastControlProgress.errorStatus ? ` · HTTP ${String(lastControlProgress.errorStatus)}` : ''}
          </span>
        </div>
      )}

      {lastPluginInstall && (
        <div className={`telemetry-chip ${lastPluginInstall.status === 'failed' ? 'is-danger' : lastPluginInstall.status === 'completed' || lastPluginInstall.status === 'installed' ? '' : 'is-warn'}`}>
          <span>
            插件{lastPluginInstall.name ? `「${String(lastPluginInstall.name)}」` : ''}
            {lastPluginInstall.status === 'started'
              ? '正在安装…'
              : lastPluginInstall.status === 'failed'
                ? `安装失败${lastPluginInstall.error ? `：${String(lastPluginInstall.error)}` : ''}`
                : '安装完成'}
          </span>
        </div>
      )}

      {lastAuth && (Boolean(lastAuth.isAuthenticating) || Boolean(lastAuth.error)) && (
        <div className="telemetry-banner is-warn">
          <KeyRound size={12} />
          <span>
            {lastAuth.error
              ? `认证异常：${String(lastAuth.error)}`
              : `正在等待认证…${Array.isArray(lastAuth.output) && lastAuth.output.length ? ` ${String(lastAuth.output[0])}` : ''}`}
          </span>
        </div>
      )}

      {buckets.statusNotices.map((ev, i) => {
        const text =
          ev.type === 'sdk.status'
            ? ev.compactError
              ? `上下文压缩失败：${String(ev.compactError)}`
              : message.status === 'cancelled'
                ? '上下文压缩已中断'
                : message.status === 'error'
                  ? '上下文压缩未完成'
                  : message.status === 'completed'
                    ? '已执行上下文压缩'
                    : '正在压缩上下文…'
            : ev.type === 'conversation.reset'
              ? `会话已重置（${String(ev.reason || 'clear')}）`
              : ev.type === 'mirror.error'
                ? `镜像同步错误：${String(ev.error || '')}`
                : ev.type === 'worker.shutting_down'
                  ? `工作进程正在关闭（${String(ev.reason || '')}）`
                  : String(ev.content || '')
        if (!text) return null
        return (
          <div key={`st-${i}`} className="telemetry-chip">
            <AlertTriangle size={11} />
            <span>{text}</span>
          </div>
        )
      })}

      {buckets.localOutputs.map((ev, i) => (
        <pre key={`lo-${i}`} className="telemetry-local-out">
          <TerminalSquare size={11} /> {String(ev.content || '')}
        </pre>
      ))}

      {buckets.summaries.length > 0 && (
        <div className="telemetry-summary">{buckets.summaries[buckets.summaries.length - 1]}</div>
      )}

      {(buckets.filesPersisted.length > 0 || buckets.filesFailed.length > 0) && (
        <div className="telemetry-files">
          <FileCheck2 size={11} />
          {buckets.filesPersisted.slice(0, 8).map((file, i) => (
            <Tooltip key={`fp-${i}`} content={file.filename}>
              <button
                type="button"
                className="telemetry-file-chip"
                onClick={() => handleOpenPersistedFile(file.filename)}
              >
                {file.filename.split('/').pop()}
              </button>
            </Tooltip>
          ))}
          {buckets.filesFailed.map((file, i) => (
            <Tooltip key={`ff-${i}`} content={file.error || '写入失败'}>
              <span className="telemetry-file-chip is-error">
                {file.filename.split('/').pop()} (失败)
              </span>
            </Tooltip>
          ))}
        </div>
      )}

      <div className="telemetry-toggles">
        {buckets.memories.length > 0 && (
          <button type="button" className="telemetry-toggle-btn" onClick={() => setMemOpen((v) => !v)}>
            {memOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            <Brain size={11} /> 记忆召回 {buckets.memories.length}
          </button>
        )}
        {buckets.hooks.length > 0 && (
          <button type="button" className="telemetry-toggle-btn" onClick={() => setHooksOpen((v) => !v)}>
            {hooksOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            <Webhook size={11} /> Hooks {buckets.hooks.length}
          </button>
        )}
        {hasSubagentTool && claudeSessionId && (
          <button type="button" className="telemetry-toggle-btn" onClick={() => void openSubagents()}>
            <Bot size={11} /> 查看子代理记录
          </button>
        )}
      </div>

      {memOpen && buckets.memories.length > 0 && (
        <div className="telemetry-detail-box">
          {buckets.memories.map((mem, i) => (
            <div key={`mem-${i}`} className="telemetry-detail-row">
              <code>{mem.path || mem.scope || `memory-${i + 1}`}</code>
            </div>
          ))}
        </div>
      )}

      {hooksOpen && buckets.hooks.length > 0 && (
        <div className="telemetry-detail-box">
          {buckets.hooks.map((hook, i) => (
            <div key={`hk-${i}`} className="telemetry-detail-row">
              <strong>{String(hook.hookEvent || '')}</strong> · {String(hook.hookName || 'hook')} ({String(hook.stage || '')}
              {hook.exitCode != null ? ` · exit ${String(hook.exitCode)}` : ''})
              {hook.output || hook.stderr ? (
                <pre>{String(hook.output || hook.stderr).slice(0, 400)}</pre>
              ) : null}
            </div>
          ))}
        </div>
      )}

      <DialogShell
        open={subOpen}
        onClose={() => setSubOpen(false)}
        className="subagent-modal-v2"
        backdropClassName="modal-backdrop confirm-backdrop-v2"
        ariaLabel="子代理消息记录"
        zIndex={115}
      >
        <div className="subagent-modal-head">
          <div className="subagent-head-left">
            <span className="subagent-head-icon">
              <Bot size={15} />
            </span>
            <span className="subagent-head-title">子代理消息记录</span>
            {subMessages.length > 0 && (
              <span className="subagent-head-count">{Math.min(subMessages.length, 40)} 条</span>
            )}
          </div>
          <div className="subagent-head-actions">
            {subMessages.length > 0 && (
              <>
                <div className="subagent-view-switch" role="group" aria-label="视图切换">
                  <button
                    type="button"
                    className={`subagent-view-btn ${subView === 'chat' ? 'is-active' : ''}`}
                    onClick={() => setSubView('chat')}
                  >
                    对话
                  </button>
                  <button
                    type="button"
                    className={`subagent-view-btn ${subView === 'json' ? 'is-active' : ''}`}
                    onClick={() => setSubView('json')}
                  >
                    JSON
                  </button>
                </div>
                <Tooltip content="复制当前子代理 JSON">
                  <button
                    type="button"
                    className="mini-icon-btn"
                    aria-label="复制 JSON"
                    onClick={() => {
                      void copyText(subJsonText).then((ok) => {
                        if (!ok) return
                        setSubCopied(true)
                        window.setTimeout(() => setSubCopied(false), 1400)
                      })
                    }}
                  >
                    {subCopied ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                </Tooltip>
              </>
            )}
            <Tooltip content="关闭">
              <button
                type="button"
                className="mini-icon-btn"
                aria-label="关闭子代理消息记录"
                onClick={() => setSubOpen(false)}
              >
                <X size={14} />
              </button>
            </Tooltip>
          </div>
        </div>

        {subAgents.length > 0 && (
          <div className="subagent-tabs">
            {subAgents.map((agentId) => (
              <Tooltip key={agentId} content={agentId}>
                <button
                  type="button"
                  className={`choice-chip ${activeAgent === agentId ? 'is-active' : ''}`}
                  onClick={() => void selectAgent(agentId)}
                >
                  {agentId.slice(0, 14)}
                </button>
              </Tooltip>
            ))}
          </div>
        )}

        <div className="subagent-body">
          {subLoading && <div className="settings-note">加载中…</div>}
          {subError && <div className="sdk-error-box">{subError}</div>}
          {!subLoading && !subError && subAgents.length === 0 && (
            <div className="settings-note">该会话未找到子代理转录记录。</div>
          )}
          {!subLoading && !subError && subMessages.length > 0 && subView === 'chat' && (
            <div className="subagent-msg-list">
              {parsedSubMessages.map((entry) => (
                <div key={entry.key} className={`subagent-msg-card ${entry.role === 'assistant' ? 'is-assistant' : ''}`}>
                  <div className="subagent-msg-meta">
                    <span className="subagent-role-badge">
                      {entry.role === 'user' ? <UserRound size={12} /> : <Bot size={12} />}
                      <span>{entry.role === 'user' ? '任务 / 输入' : entry.role === 'assistant' ? '子代理' : '系统'}</span>
                    </span>
                    {entry.model && <span className="subagent-model-pill">{entry.model}</span>}
                    {entry.time && <span>{entry.time}</span>}
                  </div>
                  {entry.texts.map((text, idx) => (
                    <p key={idx} className="subagent-msg-text">{text}</p>
                  ))}
                  {entry.tools.length > 0 && (
                    <div className="subagent-tool-list">
                      {entry.tools.map((tool, idx) => (
                        <div key={idx} className="subagent-tool-chip">
                          <div className="subagent-tool-head">
                            <Wrench size={11} />
                            <span>{tool.name}</span>
                          </div>
                          {tool.detail && <pre className="subagent-tool-detail">{tool.detail}</pre>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {!subLoading && !subError && subMessages.length > 0 && subView === 'json' && (
            <pre className="subagent-pre">{subJsonText}</pre>
          )}
        </div>
      </DialogShell>
    </div>
  )
}
