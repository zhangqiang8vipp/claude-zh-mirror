import { useState } from 'react'
import { Check, ExternalLink, HelpCircle, LoaderCircle, Plug, X } from 'lucide-react'
import type { ElicitationRequest, PermissionRequest, UserDialogRequest } from '../types'
import { api } from '../lib/api'
import { useWorkbench } from '../store/useWorkbench'
import { cn } from '../lib/utils'

interface QuestionOption {
  label: string
  description?: string
}

interface QuestionItem {
  question: string
  header?: string
  multiSelect?: boolean
  options?: QuestionOption[]
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/

export function isAskUserQuestion(permission: PermissionRequest): boolean {
  return (
    permission.toolName === 'AskUserQuestion' &&
    Array.isArray((permission.input as { questions?: unknown })?.questions) &&
    ((permission.input as { questions: unknown[] }).questions.length > 0)
  )
}

export function AskUserQuestionCard({ permission }: { permission: PermissionRequest }) {
  const resolvePermission = useWorkbench((state) => state.resolvePermission)
  const rawQuestions = (permission.input as { questions?: QuestionItem[] })?.questions || []
  const [selected, setSelected] = useState<Record<number, string[]>>({})
  const [customText, setCustomText] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (permission.status !== 'pending') {
    return (
      <div className={cn('permission-resolved', permission.status === 'allowed' ? 'is-allowed' : 'is-denied')}>
        <HelpCircle size={13} />
        <span>提问</span>
        <span className="opacity-65">{permission.status === 'allowed' ? '已回答' : '已跳过'}</span>
      </div>
    )
  }

  function toggleOption(qIndex: number, label: string, multi: boolean) {
    setSelected((prev) => {
      const current = prev[qIndex] || []
      if (!multi) return { ...prev, [qIndex]: [label] }
      const exists = current.includes(label)
      return {
        ...prev,
        [qIndex]: exists ? current.filter((item) => item !== label) : [...current, label],
      }
    })
  }

  async function handleSubmit() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const answers: Record<string, string> = {}
      for (let i = 0; i < rawQuestions.length; i += 1) {
        const q = rawQuestions[i]
        const chosen = [...(selected[i] || [])]
        const rawCustom = (customText[i] || '').trim()
        if (rawCustom) {
          let safeCustom = rawCustom
          if (CJK_RE.test(rawCustom)) {
            const res = await api.translateOutgoing(rawCustom)
            safeCustom = res.textEn || rawCustom
          }
          chosen.push(safeCustom)
        }
        if (chosen.length > 0) {
          answers[q.question] = chosen.join(', ')
        }
      }
      if (Object.keys(answers).length === 0) {
        setError('请先选择一个选项或填写回答')
        setBusy(false)
        return
      }
      await resolvePermission(permission.requestId, {
        behavior: 'allow',
        updatedInput: { ...(permission.input || {}), answers },
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交回答失败')
    } finally {
      setBusy(false)
    }
  }

  async function handleSkip() {
    if (busy) return
    setBusy(true)
    setError(null)
    await resolvePermission(permission.requestId, {
      behavior: 'deny',
      message: 'User skipped the question.',
    })
    setBusy(false)
  }

  return (
    <div className="ask-card" role="dialog" aria-label="Claude 向你提问">
      <div className="ask-card-head">
        <HelpCircle size={14} className="text-[var(--accent)]" />
        <span className="ask-card-title">Claude 需要你的选择</span>
      </div>
      <div className="ask-card-body">
        {rawQuestions.map((q, qIndex) => {
          const picked = selected[qIndex] || []
          const options = Array.isArray(q.options) ? q.options : []
          return (
            <div key={qIndex} className="ask-question-block">
              <div className="ask-question-head">
                {q.header && <span className="ask-question-tag">{q.header}</span>}
                <span className="ask-question-text">{q.question}</span>
              </div>
              {options.length > 0 && (
                <div className="ask-option-list">
                  {options.map((opt) => {
                    const active = picked.includes(opt.label)
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        className={cn('ask-option-btn', active && 'is-active')}
                        onClick={() => toggleOption(qIndex, opt.label, Boolean(q.multiSelect))}
                        disabled={busy}
                      >
                        <span className={cn('ask-option-check', active && 'is-active')}>
                          {active && <Check size={10} />}
                        </span>
                        <span className="ask-option-copy">
                          <span className="ask-option-label">{opt.label}</span>
                          {opt.description && <span className="ask-option-desc">{opt.description}</span>}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
              <input
                type="text"
                className="ask-custom-input"
                placeholder="或输入自定义回答（中文自动转英文）…"
                value={customText[qIndex] || ''}
                onChange={(event) => setCustomText((prev) => ({ ...prev, [qIndex]: event.target.value }))}
                disabled={busy}
              />
            </div>
          )
        })}
      </div>
      {error && <div className="ask-card-error">{error}</div>}
      <div className="ask-card-actions">
        <button type="button" className="btn-ghost btn-compact" onClick={() => void handleSkip()} disabled={busy}>
          <X size={12} /> 跳过
        </button>
        <button type="button" className="btn-primary btn-compact" onClick={() => void handleSubmit()} disabled={busy}>
          {busy ? <LoaderCircle size={12} className="animate-spin" /> : <Check size={12} />}
          发送选择
        </button>
      </div>
    </div>
  )
}

export function ElicitationCard({ elicitation }: { elicitation: ElicitationRequest }) {
  const resolveElicitation = useWorkbench((state) => state.resolveElicitation)
  const props = ((elicitation.requestedSchema as { properties?: Record<string, { title?: string; description?: string; type?: string }> })?.properties) || {}
  const fieldKeys = Object.keys(props)
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)

  if (elicitation.status !== 'pending') {
    return (
      <div className={cn('permission-resolved', elicitation.status === 'accept' ? 'is-allowed' : 'is-denied')}>
        <Plug size={13} />
        <span>MCP · {elicitation.serverName}</span>
        <span className="opacity-65">{elicitation.status === 'accept' ? '已确认' : '已取消'}</span>
      </div>
    )
  }

  async function submit(action: 'accept' | 'decline') {
    setBusy(true)
    const content: Record<string, unknown> = {}
    if (action === 'accept' && elicitation.mode === 'form') {
      for (const key of fieldKeys) {
        const raw = values[key] ?? ''
        const type = props[key]?.type
        if (type === 'number' || type === 'integer') content[key] = Number(raw)
        else if (type === 'boolean') content[key] = raw === 'true'
        else content[key] = raw
      }
    }
    await resolveElicitation(elicitation.requestId, action === 'accept' && fieldKeys.length ? { action, content } : { action })
    setBusy(false)
  }

  return (
    <div className="ask-card" role="dialog" aria-label="MCP 输入请求">
      <div className="ask-card-head">
        <Plug size={14} className="text-[var(--accent)]" />
        <span className="ask-card-title">{elicitation.title || `MCP 请求 · ${elicitation.serverName}`}</span>
      </div>
      <div className="ask-card-body">
        {elicitation.message && <div className="ask-question-text">{elicitation.message}</div>}
        {elicitation.mode === 'url' && elicitation.url && (
          <a href={elicitation.url} target="_blank" rel="noreferrer" className="ask-url-link">
            <ExternalLink size={12} /> {elicitation.url}
          </a>
        )}
        {elicitation.mode === 'form' && fieldKeys.map((key) => (
          <label key={key} className="ask-field-row">
            <span className="ask-option-label">{props[key]?.title || key}</span>
            <input
              type="text"
              className="ask-custom-input"
              placeholder={props[key]?.description || key}
              value={values[key] || ''}
              onChange={(event) => setValues((prev) => ({ ...prev, [key]: event.target.value }))}
              disabled={busy}
            />
          </label>
        ))}
      </div>
      <div className="ask-card-actions">
        <button type="button" className="btn-ghost btn-compact" onClick={() => void submit('decline')} disabled={busy}>
          拒绝
        </button>
        <button type="button" className="btn-primary btn-compact" onClick={() => void submit('accept')} disabled={busy}>
          {busy ? <LoaderCircle size={12} className="animate-spin" /> : <Check size={12} />}
          确认
        </button>
      </div>
    </div>
  )
}

/**
 * Interactive host dialog card for official SDK `onUserDialog` requests (e.g. `refusal_fallback_prompt`).
 */
export function UserDialogCard({ dialog }: { dialog: UserDialogRequest }) {
  const resolveUserDialog = useWorkbench((state) => state.resolveUserDialog)
  const [busy, setBusy] = useState(false)

  if (dialog.status !== 'pending') {
    return (
      <div className={cn('permission-card is-resolved', dialog.status === 'completed' ? 'is-allowed' : 'is-denied')}>
        <HelpCircle size={13} />
        <span className="truncate">
          {dialog.dialogKind === 'refusal_fallback_prompt' ? '模型拒答回退' : dialog.dialogKind} ·{' '}
          {dialog.status === 'completed' ? '已同意' : '已取消'}
        </span>
      </div>
    )
  }

  const p = dialog.payload || {}
  const origModel = typeof p.originalModel === 'string' ? p.originalModel : typeof p.original_model === 'string' ? p.original_model : ''
  const fallbackModel = typeof p.fallbackModel === 'string' ? p.fallbackModel : typeof p.fallback_model === 'string' ? p.fallback_model : ''
  const reason = typeof p.explanation === 'string' ? p.explanation : typeof p.message === 'string' ? p.message : typeof p.reason === 'string' ? p.reason : ''

  async function submit(behavior: 'completed' | 'cancelled') {
    setBusy(true)
    await resolveUserDialog(
      dialog.requestId,
      behavior === 'completed' ? { behavior, result: { accepted: true, confirmed: true } } : { behavior },
    )
    setBusy(false)
  }

  return (
    <div className="ask-card" role="dialog" aria-label="Claude 交互确认">
      <div className="ask-card-head">
        <HelpCircle size={14} className="text-[var(--warn)]" />
        <span className="ask-card-title">
          {dialog.dialogKind === 'refusal_fallback_prompt' ? '模型拒答，是否切换备用模型重试？' : `交互确认 · ${dialog.dialogKind}`}
        </span>
      </div>
      <div className="ask-card-body">
        {reason && <div className="ask-question-text">{reason}</div>}
        {(origModel || fallbackModel) && (
          <div className="ask-option-desc">
            {origModel ? `当前模型：${origModel}` : ''}
            {origModel && fallbackModel ? ' → ' : ''}
            {fallbackModel ? `备用模型：${fallbackModel}` : ''}
          </div>
        )}
      </div>
      <div className="ask-card-actions">
        <button type="button" className="btn-ghost btn-compact" onClick={() => void submit('cancelled')} disabled={busy}>
          <X size={12} /> 取消
        </button>
        <button type="button" className="btn-primary btn-compact" onClick={() => void submit('completed')} disabled={busy}>
          {busy ? <LoaderCircle size={12} className="animate-spin" /> : <Check size={12} />}
          同意并继续
        </button>
      </div>
    </div>
  )
}
