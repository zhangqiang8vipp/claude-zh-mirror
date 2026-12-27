import { useState } from 'react'
import { Check, CircleAlert, LoaderCircle, Pencil, ShieldAlert, ShieldCheck, X } from 'lucide-react'
import type { PermissionRequest } from '../types'
import { useWorkbench } from '../store/useWorkbench'
import { cn } from '../lib/utils'
import { AskUserQuestionCard, isAskUserQuestion } from './AskUserQuestionCard'

export function PermissionCard({ permission }: { permission: PermissionRequest }) {
  if (isAskUserQuestion(permission)) {
    return <AskUserQuestionCard permission={permission} />
  }
  const resolvePermission = useWorkbench((state) => state.resolvePermission)
  const [busy, setBusy] = useState<'allow' | 'always' | 'deny' | null>(null)
  const [editing, setEditing] = useState(false)
  const [inputText, setInputText] = useState(() => JSON.stringify(permission.input || {}, null, 2))
  const [error, setError] = useState<string | null>(null)

  if (permission.status !== 'pending') {
    const allowed = permission.status === 'allowed'
    return (
      <div className={cn('permission-resolved', allowed ? 'is-allowed' : 'is-denied')}>
        {allowed ? <ShieldCheck size={13} /> : <ShieldAlert size={13} />}
        <span>{permission.toolName}</span>
        <span className="opacity-60">{allowed ? '已允许' : '已拒绝'}</span>
        {permission.message && <span className="truncate opacity-60">· {permission.message}</span>}
      </div>
    )
  }

  async function submit(behavior: 'allow' | 'deny', alwaysAllow = false) {
    if (busy) return
    setError(null)
    let updatedInput: Record<string, unknown> | undefined
    if (behavior === 'allow' && editing) {
      try {
        const parsed = JSON.parse(inputText)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('参数必须是 JSON 对象')
        updatedInput = parsed as Record<string, unknown>
      } catch (parseError) {
        setError(parseError instanceof Error ? parseError.message : '参数 JSON 无效')
        return
      }
    }
    setBusy(alwaysAllow ? 'always' : behavior)
    const ok = await resolvePermission(permission.requestId, {
      behavior,
      alwaysAllow,
      updatedInput,
      message: behavior === 'deny' ? 'Denied by user in Claude ZH workbench.' : undefined,
    })
    if (!ok) setError('审批提交失败，请重试')
    setBusy(null)
  }

  const title = permission.title || `Claude 请求使用 ${permission.toolName}`
  const subtitle = permission.description || permission.decisionReason || ''

  return (
    <div className="permission-card" role="alertdialog" aria-label={title}>
      <div className="permission-head">
        <span className="permission-icon">
          <ShieldAlert size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="permission-title">{title}</div>
          <div className="permission-tool-line">
            <span className="permission-tool-name">{permission.displayName || permission.toolName}</span>
            {permission.mcpServer && (
              <span className="permission-meta">
                MCP · {permission.mcpServer.name} ({permission.mcpServer.source})
              </span>
            )}
            {permission.blockedPath && <span className="permission-meta">路径 · {permission.blockedPath}</span>}
          </div>
          {subtitle && <div className="permission-desc">{subtitle}</div>}
          {permission.autoModeUnchecked && <div className="permission-warn">自动模式未完成安全检查，需要人工确认。</div>}
        </div>
      </div>

      <div className="permission-body">
        <div className="permission-body-head">
          <span>工具参数</span>
          <button type="button" className="mini-link inline-flex items-center gap-1" onClick={() => setEditing((value) => !value)}>
            <Pencil size={11} /> {editing ? '取消编辑' : '修改参数后允许'}
          </button>
        </div>
        {editing ? (
          <textarea
            className="permission-editor"
            value={inputText}
            onChange={(event) => setInputText(event.target.value)}
            spellCheck={false}
            rows={Math.min(10, Math.max(4, inputText.split('\n').length))}
          />
        ) : (
          <pre className="permission-input">{JSON.stringify(permission.input || {}, null, 2)}</pre>
        )}
        {error && (
          <div className="permission-error">
            <CircleAlert size={12} /> {error}
          </div>
        )}
      </div>

      <div className="permission-actions">
        <button type="button" className="permission-btn permission-btn-deny" onClick={() => void submit('deny')} disabled={Boolean(busy)}>
          {busy === 'deny' ? <LoaderCircle size={13} className="animate-spin" /> : <X size={13} />} 拒绝
        </button>
        {!permission.suppressAlwaysAllowRule && (
          <button type="button" className="permission-btn permission-btn-soft" onClick={() => void submit('allow', true)} disabled={Boolean(busy)}>
            {busy === 'always' ? <LoaderCircle size={13} className="animate-spin" /> : <Check size={13} />} 本会话始终允许
          </button>
        )}
        <button type="button" className="permission-btn permission-btn-allow" onClick={() => void submit('allow')} disabled={Boolean(busy)}>
          {busy === 'allow' ? <LoaderCircle size={13} className="animate-spin" /> : <Check size={13} />} 仅本次允许
        </button>
      </div>
    </div>
  )
}