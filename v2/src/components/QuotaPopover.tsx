import { useEffect, useState } from 'react'
import { Gauge, LoaderCircle, RefreshCw } from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { cn, formatRelativeTime } from '../lib/utils'
import type { QuotaWindow } from '../types'
import { Popover, PopoverContent, PopoverTrigger } from './ui/Popover'
import { Tooltip } from './ui/Tooltip'

function formatResetCountdown(iso: string | null): string {
  if (!iso) return ''
  const target = Date.parse(iso)
  if (Number.isNaN(target)) return ''
  const diffMs = target - Date.now()
  if (diffMs <= 0) return '即将重置'
  const mins = Math.round(diffMs / 60_000)
  if (mins < 60) return `${mins} 分钟后重置`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  if (hours < 24) return remMins > 0 ? `${hours} 小时 ${remMins} 分后重置` : `${hours} 小时后重置`
  const date = new Date(target)
  const days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${days[date.getDay()]} ${hh}:${mm} 重置`
}

function formatMoneyMinor(minor: number | null, currency = 'USD'): string {
  if (minor == null || !Number.isFinite(minor)) return '—'
  const val = minor / 100
  const symbol = currency === 'USD' ? '$' : `${currency} `
  return `${symbol}${val.toFixed(2)}`
}

function pickHeadlineWindow(windows: QuotaWindow[]): QuotaWindow | null {
  if (!windows.length) return null
  return windows.find((w) => w.key === 'five_hour') || windows.find((w) => w.isActive) || windows[0]
}

const BREAKDOWN_COLORS: Record<string, string> = {
  claude_code: 'var(--accent-solid)',
  chat: '#6a8ba8',
  cowork: '#6e9a78',
  other: 'var(--text-muted)',
}

const SOURCE_LABELS: Record<string, string> = {
  'rate-limit-event': '实时事件',
  'usage-report': '回合上报',
  'sdk-usage': '官方 SDK',
}

function hasExpiredWindow(windows: QuotaWindow[]): boolean {
  const now = Date.now()
  return windows.some((w) => {
    if (!w.resetsAt) return false
    const ms = Date.parse(w.resetsAt)
    return !Number.isNaN(ms) && ms <= now
  })
}

/**
 * Compact live quota pill + Radix Popover in the Composer underbar.
 * Pulls official Claude Agent SDK usage data passively on mount and supports manual refresh.
 */
export function QuotaPopover() {
  const planQuota = useWorkbench((state) => state.planQuota)
  const loading = useWorkbench((state) => state.planQuotaLoading)
  const error = useWorkbench((state) => state.planQuotaError)
  const refreshPlanQuota = useWorkbench((state) => state.refreshPlanQuota)
  const session = useWorkbench((state) => state.session)
  const slashCommandsLoading = useWorkbench((state) => state.slashCommandsLoading)
  const slashCommandsCwd = useWorkbench((state) => state.slashCommandsCwd)
  const slashCommandsError = useWorkbench((state) => state.slashCommandsError)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    // Wait until the bundled /api/claude/commands call finishes so both share one WSL claude cold start.
    if (!session || slashCommandsLoading) return
    const commandsSettled = slashCommandsCwd === session.cwd || Boolean(slashCommandsError)
    if (!commandsSettled) return
    const fresh = planQuota && Date.now() - (planQuota.updatedAt || 0) < 30 * 60_000
    if (fresh) return
    void refreshPlanQuota(false)
  }, [session, slashCommandsLoading, slashCommandsCwd, slashCommandsError, planQuota, refreshPlanQuota])

  const windows = planQuota?.windows || []
  const expired = hasExpiredWindow(windows)
  const freshnessAt = planQuota?.responseAt || planQuota?.updatedAt || 0
  const sourceLabel = planQuota?.source ? (SOURCE_LABELS[planQuota.source] || planQuota.source) : ''
  const headline = pickHeadlineWindow(windows)
  const weekWin = windows.find((w) => w.key === 'seven_day') || null
  const worstSeverity = windows.some((w) => w.severity === 'critical')
    ? 'critical'
    : windows.some((w) => w.severity === 'warning')
      ? 'warning'
      : 'normal'

  const pillText = headline
    ? `${headline.shortLabel} ${headline.percent}%`
    : loading
      ? '额度…'
      : '额度'

  const tooltipText = headline
    ? `套餐额度：${headline.label}已用 ${headline.percentPrecise}%${weekWin && weekWin.key !== headline.key ? ` · ${weekWin.label} ${weekWin.percentPrecise}%` : ''}，点击查看明细`
    : '点击读取 Claude 官方套餐额度（5 小时 / 本周）'

  const breakdown = (planQuota?.breakdown || []).filter((row) => row.percent > 0)

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next && (!planQuota || expired || Date.now() - freshnessAt > 2 * 60_000)) {
          void refreshPlanQuota('popover')
        }
      }}
    >
      <Tooltip content={tooltipText}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              'quota-pill',
              worstSeverity === 'warning' && 'is-warn',
              worstSeverity === 'critical' && 'is-danger',
              open && 'is-open',
            )}
            aria-label="查看套餐额度"
          >
            {loading && !headline ? (
              <LoaderCircle size={11} className="animate-spin" />
            ) : (
              <Gauge size={11} />
            )}
            <span>{pillText}</span>
          </button>
        </PopoverTrigger>
      </Tooltip>

      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        className="quota-popover"
        aria-label="Claude 套餐额度"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="quota-pop-head">
          <div className="quota-pop-title-group">
            <span className="quota-pop-title">套餐额度</span>
            {planQuota?.subscriptionType && (
              <span className="quota-plan-badge">{planQuota.subscriptionType.toUpperCase()}</span>
            )}
          </div>
          <Tooltip content="立即向官方 SDK 刷新额度">
            <button
              type="button"
              className="mini-icon-btn"
              aria-label="刷新额度"
              disabled={loading}
              onClick={() => void refreshPlanQuota(true)}
            >
              <RefreshCw size={12} className={cn(loading && 'animate-spin')} />
            </button>
          </Tooltip>
        </div>

        {windows.length > 0 ? (
          <div className="quota-window-list">
            {windows.map((win) => (
              <div key={win.key} className="quota-window-row">
                <div className="quota-window-meta">
                  <span className="quota-window-label">{win.label}</span>
                  <span
                    className={cn(
                      'quota-window-pct',
                      win.severity === 'warning' && 'is-warn',
                      win.severity === 'critical' && 'is-danger',
                    )}
                  >
                    {win.percentPrecise}%
                  </span>
                </div>
                <div className="quota-bar-track" role="progressbar" aria-valuenow={win.percent} aria-valuemin={0} aria-valuemax={100}>
                  <span
                    className={cn(
                      'quota-bar-fill',
                      win.severity === 'warning' && 'is-warn',
                      win.severity === 'critical' && 'is-danger',
                    )}
                    style={{ width: `${Math.max(win.percent > 0 ? 2 : 0, Math.min(100, win.percentPrecise))}%` }}
                  />
                </div>
                {win.resetsAt && <div className="quota-window-reset">{formatResetCountdown(win.resetsAt)}</div>}
              </div>
            ))}
          </div>
        ) : (
          <div className="quota-empty">
            {loading ? '正在通过官方 SDK 查询额度…' : error || '暂未获取到额度窗口，点击右上角刷新试试。'}
          </div>
        )}

        {planQuota?.extraUsage && (
          <div className="quota-extra-box">
            <div className="quota-window-meta">
              <span className="quota-window-label">额外用量</span>
              <span className="quota-window-pct">
                {planQuota.extraUsage.enabled
                  ? `${formatMoneyMinor(planQuota.extraUsage.usedCredits, planQuota.extraUsage.currency)}${planQuota.extraUsage.monthlyLimit != null ? ` / ${formatMoneyMinor(planQuota.extraUsage.monthlyLimit, planQuota.extraUsage.currency)}` : ''}`
                  : '未开启'}
              </span>
            </div>
          </div>
        )}

        {breakdown.length > 0 && (
          <div className="quota-breakdown">
            <div className="quota-breakdown-title">近 7 天渠道构成</div>
            <div className="quota-stack-bar">
              {breakdown.map((row) => (
                <span
                  key={row.key}
                  style={{
                    width: `${row.percent}%`,
                    background: BREAKDOWN_COLORS[row.key] || 'var(--text-muted)',
                  }}
                />
              ))}
            </div>
            <div className="quota-breakdown-legend">
              {breakdown.map((row) => (
                <span key={row.key} className="quota-legend-item">
                  <span
                    className="quota-legend-dot"
                    style={{ background: BREAKDOWN_COLORS[row.key] || 'var(--text-muted)' }}
                  />
                  <span>
                    {row.label} {row.percent}%
                    {row.percentOfLimit != null && row.percentOfLimit > 0 ? `（占额 ${row.percentOfLimit}%）` : ''}
                  </span>
                </span>
              ))}
            </div>
          </div>
        )}

        {planQuota?.behaviors?.week && (
          <div className="quota-breakdown">
            <div className="quota-breakdown-title">
              近 7 天用额分析 · {planQuota.behaviors.week.requestCount} 次请求 / {planQuota.behaviors.week.sessionCount} 会话
            </div>
            <div className="quota-breakdown-legend" style={{ marginTop: 4 }}>
              {planQuota.behaviors.week.models.slice(0, 2).map((m) => (
                <span key={`m-${m.name}`} className="quota-legend-item">
                  <span>{m.name} {m.pct}%</span>
                </span>
              ))}
              {planQuota.behaviors.week.mcpServers.slice(0, 2).map((s) => (
                <span key={`mcp-${s.name}`} className="quota-legend-item">
                  <span>MCP:{s.name} {s.pct}%</span>
                </span>
              ))}
              {planQuota.behaviors.week.skills.slice(0, 2).map((sk) => (
                <span key={`sk-${sk.name}`} className="quota-legend-item">
                  <span>Skill:{sk.name} {sk.pct}%</span>
                </span>
              ))}
            </div>
            {planQuota.behaviors.week.recommendations[0] && (
              <div className="quota-window-reset" style={{ marginTop: 5 }}>
                建议：{planQuota.behaviors.week.recommendations[0].title}
                {planQuota.behaviors.week.recommendations[0].pct != null
                  ? `（${planQuota.behaviors.week.recommendations[0].pct}%）`
                  : ''}
                {planQuota.behaviors.week.recommendations[0].detail
                  ? ` · ${planQuota.behaviors.week.recommendations[0].detail}`
                  : ''}
              </div>
            )}
          </div>
        )}

        <div className="quota-pop-foot">
          <span>
            {freshnessAt
              ? `${sourceLabel ? `${sourceLabel} · ` : ''}${formatRelativeTime(freshnessAt)}${expired ? '（窗口已过点）' : ''}`
              : '尚未刷新'}
          </span>
          {error && windows.length > 0 && <span className="quota-stale-tag">{error}</span>}
        </div>
      </PopoverContent>
    </Popover>
  )
}
