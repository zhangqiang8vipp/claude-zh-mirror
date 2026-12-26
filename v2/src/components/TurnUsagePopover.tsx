import { useEffect, useRef, useState } from 'react'
import { Info } from 'lucide-react'
import { cn, formatTokenCount, formatTurnCost } from '../lib/utils'
import { Tooltip } from './ui/Tooltip'

interface UsageTotals {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  total: number
  hitRate: number | null
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function computeTotals(usage: Record<string, unknown> | null): UsageTotals {
  if (!usage) return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, hitRate: null }
  const input = num(usage.input_tokens ?? usage.inputTokens)
  const output = num(usage.output_tokens ?? usage.outputTokens)
  const cacheRead = num(usage.cache_read_input_tokens ?? usage.cacheReadInputTokens)
  const cacheWrite = num(usage.cache_creation_input_tokens ?? usage.cacheCreationInputTokens)
  const total = input + output + cacheRead + cacheWrite
  const denom = input + cacheRead + cacheWrite
  const hitRate = denom > 0 ? (cacheRead / denom) * 100 : null
  return { input, output, cacheRead, cacheWrite, total, hitRate }
}

interface ModelUsageRow {
  model: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  costUsd: number | null
}

function extractModelRows(modelUsage?: Record<string, Record<string, unknown>> | null): ModelUsageRow[] {
  if (!modelUsage || typeof modelUsage !== 'object') return []
  return Object.entries(modelUsage)
    .filter(([, data]) => data && typeof data === 'object')
    .map(([model, data]) => ({
      model,
      input: num(data.inputTokens ?? data.input_tokens),
      output: num(data.outputTokens ?? data.output_tokens),
      cacheRead: num(data.cacheReadInputTokens ?? data.cache_read_input_tokens),
      cacheWrite: num(data.cacheCreationInputTokens ?? data.cache_creation_input_tokens),
      costUsd: typeof data.costUSD === 'number' ? data.costUSD : typeof data.costUsd === 'number' ? data.costUsd : null,
    }))
}

export function TurnUsagePopover({
  usage,
  modelUsage,
  costUsd,
}: {
  usage: Record<string, unknown> | null
  modelUsage?: Record<string, Record<string, unknown>> | null
  costUsd: number | null
}) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const totals = computeTotals(usage)
  const modelRows = extractModelRows(modelUsage)
  const label = costUsd != null ? formatTurnCost(costUsd, true) : totals.total > 0 ? `${formatTokenCount(totals.total)} tok` : ''
  if (!label) return null

  const tooltip =
    costUsd != null
      ? `按 API 单价估算 ~$${costUsd.toFixed(4)}，点击查看本轮用量明细`
      : `本轮总计 ${totals.total.toLocaleString('zh-CN')} tokens，点击查看明细`

  return (
    <div className="turn-usage-wrap" ref={wrapRef}>
      <Tooltip content={tooltip}>
        <button
          type="button"
          className={cn('reply-cost-btn', open && 'is-open')}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {label}
        </button>
      </Tooltip>

      {open && (
        <div className="turn-usage-pop" role="dialog" aria-label="本轮用量明细">
          <div className="turn-usage-head">
            <span className="turn-usage-title">本轮用量</span>
            <span className="turn-usage-cost">
              {costUsd != null ? formatTurnCost(costUsd, true) : '无单价'}
            </span>
          </div>

          <div className="turn-usage-stats">
            <div className="turn-usage-stat">
              <span className="turn-usage-stat-label">总 Token</span>
              <span className="turn-usage-stat-val">{totals.total > 0 ? formatTokenCount(totals.total) : '—'}</span>
            </div>
            <div className="turn-usage-stat">
              <span className="turn-usage-stat-label">缓存命中</span>
              <span className="turn-usage-stat-val">{totals.hitRate != null ? `${totals.hitRate.toFixed(0)}%` : '—'}</span>
            </div>
          </div>

          <div className="turn-usage-rows">
            {modelRows.length > 0 ? (
              modelRows.map((row) => (
                <div key={row.model} className="turn-usage-model">
                  <div className="turn-usage-model-head">
                    <span className="turn-usage-model-name" title={row.model}>{row.model}</span>
                    {row.costUsd != null && <span className="turn-usage-model-cost">{formatTurnCost(row.costUsd, true)}</span>}
                  </div>
                  <div className="turn-usage-kv">
                    <span>输入 {formatTokenCount(row.input)}</span>
                    <span>输出 {formatTokenCount(row.output)}</span>
                    <span>读缓存 {formatTokenCount(row.cacheRead)}</span>
                    <span>写缓存 {formatTokenCount(row.cacheWrite)}</span>
                  </div>
                </div>
              ))
            ) : totals.total > 0 ? (
              <div className="turn-usage-kv">
                <span>输入 {formatTokenCount(totals.input)}</span>
                <span>输出 {formatTokenCount(totals.output)}</span>
                <span>读缓存 {formatTokenCount(totals.cacheRead)}</span>
                <span>写缓存 {formatTokenCount(totals.cacheWrite)}</span>
              </div>
            ) : null}
          </div>

          {costUsd != null && (
            <div className="turn-usage-note">
              <Info size={12} />
              <span>~ 为按 API 单价估算的参考费用；订阅账号不按条扣费。</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
