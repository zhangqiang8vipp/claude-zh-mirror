import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  Bot,
  Brain,
  ChevronDown,
  ChevronRight,
  FileCheck2,
  KeyRound,
  RefreshCw,
  ShieldX,
  TerminalSquare,
  Webhook,
} from 'lucide-react'
import type { AssistantMessage, SessionEvent } from '../types'
import { api } from '../lib/api'
import { useWorkbench } from '../store/useWorkbench'
import { DialogShell } from './ui/DialogShell'

interface TelemetryBuckets {
  retries: SessionEvent[]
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

  const telemetry = message.telemetry
  const hasSubagentTool = useMemo(
    () => (message.tools || []).some((t) => /^(agent|task)$/i.test(t.name)),
    [message.tools],
  )

  const buckets = useMemo<TelemetryBuckets>(() => {
    const out: TelemetryBuckets = {
      retries: [],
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
            <button
              key={`fp-${i}`}
              type="button"
              className="telemetry-file-chip"
              onClick={() => handleOpenPersistedFile(file.filename)}
              title={file.filename}
            >
              {file.filename.split('/').pop()}
            </button>
          ))}
          {buckets.filesFailed.map((file, i) => (
            <span key={`ff-${i}`} className="telemetry-file-chip is-error" title={file.error || ''}>
              {file.filename.split('/').pop()} (失败)
            </span>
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

      <DialogShell open={subOpen} onClose={() => setSubOpen(false)} className="confirm-modal subagent-modal" ariaLabel="子代理消息记录">
        <div className="subagent-modal-head">
          <Bot size={15} />
          <strong>子代理消息记录</strong>
        </div>
        {subLoading && <div className="settings-note">加载中…</div>}
        {subError && <div className="sdk-error-box">{subError}</div>}
        {!subLoading && !subError && subAgents.length === 0 && (
          <div className="settings-note">该会话未找到子代理转录记录。</div>
        )}
        {subAgents.length > 0 && (
          <div className="subagent-tabs">
            {subAgents.map((agentId) => (
              <button
                key={agentId}
                type="button"
                className={`choice-chip ${activeAgent === agentId ? 'is-active' : ''}`}
                onClick={() => void selectAgent(agentId)}
              >
                {agentId.slice(0, 14)}
              </button>
            ))}
          </div>
        )}
        {subMessages.length > 0 && (
          <pre className="sdk-result-pre subagent-pre">{JSON.stringify(subMessages.slice(-40), null, 2)}</pre>
        )}
      </DialogShell>
    </div>
  )
}
