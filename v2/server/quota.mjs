import crypto from 'node:crypto'

const WINDOW_LABELS = {
  five_hour: '5 小时窗口',
  seven_day: '本周总计',
  seven_day_opus: '本周 Opus',
  seven_day_sonnet: '本周 Sonnet',
  seven_day_oauth_apps: 'OAuth 应用',
  seven_day_cowork: 'Cowork',
  session: '5 小时窗口',
  weekly_all: '本周总计',
}

const SHORT_WINDOW_LABELS = {
  five_hour: '5h',
  session: '5h',
  seven_day: '7d',
  weekly_all: '7d',
  seven_day_opus: 'Opus',
  seven_day_sonnet: 'Sonnet',
  seven_day_oauth_apps: 'OAuth',
}

const BREAKDOWN_LABELS = {
  claude_code: 'Claude Code',
  chat: 'Chats',
  cowork: 'Cowork',
  other: '其他',
}

function clampPct(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.max(0, Math.min(100, value))
}

function normalizeIso(value) {
  if (!value) return null
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000
    return new Date(ms).toISOString()
  }
  const str = String(value).trim()
  if (!str) return null
  const parsed = Date.parse(str)
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString()
}

function gradeSeverity(percent, explicitSeverity, meter) {
  const s = String(explicitSeverity || '').toLowerCase()
  if (s === 'critical' || s === 'rejected' || s === 'danger') return 'critical'
  if (s === 'warning' || s === 'warn' || s === 'allowed_warning') return 'warning'
  if (typeof percent === 'number') {
    const criticalAt = typeof meter?.critical === 'number' ? meter.critical : 90
    const warnAt = typeof meter?.warning === 'number' ? meter.warning : 75
    if (percent >= criticalAt) return 'critical'
    if (percent >= warnAt) return 'warning'
  }
  return 'normal'
}

function pushWindow(list, seen, entry) {
  if (!entry || typeof entry.percent !== 'number') return
  const key = String(entry.key || '').trim()
  if (!key || seen.has(key)) return
  seen.add(key)
  list.push(entry)
}

/**
 * Hash an account identifier (id / email) so cached quotas stay isolated per account without storing PII.
 * Intentionally excludes subscription label formatting ("Claude Pro" vs "pro") so auth-status,
 * initializationResult(), and usage payloads for the same user produce identical keys.
 */
export function hashAccountKey(account) {
  if (!account || typeof account !== 'object') return null
  const id = String(account.accountUuid || account.accountId || account.id || '').trim().toLowerCase()
  const email = String(account.email || '').trim().toLowerCase()
  if (!id && !email) return null
  return crypto.createHash('sha256').update(id ? `id:${id}` : `email:${email}`).digest('hex').slice(0, 24)
}

/** True when any quota window's reset timestamp has passed relative to `now`. */
export function hasExpiredQuotaWindow(snapshot, now = Date.now()) {
  if (!snapshot || !Array.isArray(snapshot.windows) || snapshot.windows.length === 0) return false
  return snapshot.windows.some((win) => {
    if (!win?.resetsAt) return false
    const ms = Date.parse(win.resetsAt)
    return !Number.isNaN(ms) && ms <= now
  })
}

/** Exponential backoff for transient quota read failures: 60s -> 2m -> 4m -> 8m -> 15m cap. */
export function computeQuotaBackoffMs(failureCount) {
  const n = Math.max(1, Math.trunc(Number(failureCount) || 1))
  return Math.min(15 * 60_000, 60_000 * (2 ** (n - 1)))
}

function sameResetWindow(a, b) {
  if (!a || !b) return false
  const ams = Date.parse(a)
  const bms = Date.parse(b)
  if (Number.isNaN(ams) || Number.isNaN(bms)) return false
  return Math.abs(ams - bms) < 60_000
}

/**
 * Merge an incoming quota snapshot with the previous one:
 * - Drops previous data immediately if `accountKey` changed.
 * - Within the same reset window, refuses to let an older `responseAt` overwrite a fresher reading.
 * - Preserves `breakdown` / `subscriptionType` / `accountKey` when omitted by streaming updates.
 */
export function mergeQuotaSnapshot(prev, next, { now = Date.now() } = {}) {
  if (!next || typeof next !== 'object') return prev || null
  if (!prev || typeof prev !== 'object') return { ...next, responseAt: next.responseAt ?? next.updatedAt ?? now }
  if (prev.accountKey && next.accountKey && prev.accountKey !== next.accountKey) {
    return { ...next, responseAt: next.responseAt ?? next.updatedAt ?? now }
  }
  const prevAt = prev.responseAt ?? prev.updatedAt ?? 0
  const nextAt = next.responseAt ?? next.updatedAt ?? now
  const prevWindows = Array.isArray(prev.windows) ? prev.windows : []
  const nextWindows = Array.isArray(next.windows) ? next.windows : []
  const hasNextWindows = nextWindows.length > 0
  const mergedWindows = nextWindows.map((win) => {
    const oldWin = prevWindows.find((item) => item.key === win.key)
    if (!oldWin) return { ...win }
    const oldResets = oldWin.resetsAt ? Date.parse(oldWin.resetsAt) : Number.NaN
    const oldStillActive = Number.isNaN(oldResets) || oldResets > now
    if (oldStillActive && sameResetWindow(oldWin.resetsAt, win.resetsAt) && prevAt > nextAt) {
      return { ...oldWin }
    }
    return { ...win }
  })
  // Carry forward still-valid windows whenever an incoming snapshot is partial or returns rate_limits: null.
  const shouldCarryWindows =
    next.source === 'rate-limit-event' ||
    next.source === 'usage-report' ||
    !hasNextWindows
  if (shouldCarryWindows) {
    for (const oldWin of prevWindows) {
      if (mergedWindows.some((w) => w.key === oldWin.key)) continue
      const oldResets = oldWin.resetsAt ? Date.parse(oldWin.resetsAt) : Number.NaN
      if (!Number.isNaN(oldResets) && oldResets <= now) continue
      mergedWindows.push({ ...oldWin })
    }
  }
  const keepPrevFreshness = !hasNextWindows && mergedWindows.length > 0
  return {
    ...next,
    updatedAt: keepPrevFreshness ? (prev.updatedAt || now) : Math.max(next.updatedAt || now, prev.updatedAt || 0),
    responseAt: keepPrevFreshness ? prevAt : Math.max(nextAt, prevAt),
    source: keepPrevFreshness ? prev.source : (nextAt >= prevAt ? next.source : prev.source),
    subscriptionType: next.subscriptionType || prev.subscriptionType || null,
    accountKey: next.accountKey || prev.accountKey || null,
    windows: mergedWindows,
    breakdown: Array.isArray(next.breakdown) && next.breakdown.length > 0
      ? next.breakdown
      : (Array.isArray(prev.breakdown) ? prev.breakdown : []),
    behaviors: next.behaviors || prev.behaviors || null,
    extraUsage: next.extraUsage ?? prev.extraUsage ?? null,
    sessionCostUsd: next.sessionCostUsd ?? prev.sessionCostUsd ?? null,
  }
}

function normalizeBehaviorWindow(raw) {
  if (!raw || typeof raw !== 'object') return null
  const pickList = (arr) => (Array.isArray(arr) ? arr : [])
    .filter((item) => item && typeof item === 'object' && typeof item.name === 'string' && typeof item.pct === 'number')
    .slice(0, 6)
    .map((item) => ({ name: item.name, pct: Math.round(item.pct) }))
  const recommendations = (Array.isArray(raw.recommendations) ? raw.recommendations : [])
    .filter((item) => item && typeof item === 'object' && typeof item.title === 'string')
    .slice(0, 3)
    .map((item) => ({
      key: String(item.key || ''),
      pct: typeof item.pct === 'number' ? Math.round(item.pct) : null,
      title: item.title,
      detail: typeof item.detail === 'string' ? item.detail : null,
    }))
  return {
    requestCount: typeof raw.request_count === 'number' ? raw.request_count : 0,
    sessionCount: typeof raw.session_count === 'number' ? raw.session_count : 0,
    models: pickList(raw.models),
    mcpServers: pickList(raw.mcp_servers),
    skills: pickList(raw.skills),
    recommendations,
  }
}

/**
 * Normalize either `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET()`
 * or `SDKUsageReport` (from `result.usage_report`) into a stable UI snapshot.
 */
export function normalizeUsageQuota(raw, { now = Date.now(), responseAt = now, source = 'sdk-usage', accountKey = null } = {}) {
  if (!raw || typeof raw !== 'object') return null
  const rl = raw.rate_limits && typeof raw.rate_limits === 'object' ? raw.rate_limits : null
  const meter = rl?.meter && typeof rl.meter === 'object'
    ? {
        showFrom: typeof rl.meter.show_from === 'number' ? rl.meter.show_from : 70,
        warning: typeof rl.meter.warning === 'number' ? rl.meter.warning : 75,
        critical: typeof rl.meter.critical === 'number' ? rl.meter.critical : 90,
      }
    : { showFrom: 70, warning: 75, critical: 90 }

  const windows = []
  const seen = new Set()

  if (rl) {
    // Prefer canonical known windows first for predictable ordering & concise labels.
    const namedKeys = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'seven_day_oauth_apps']
    for (const key of namedKeys) {
      const w = rl[key]
      if (!w || typeof w !== 'object') continue
      const pct = clampPct(w.utilization)
      if (pct === null) continue
      const precise = clampPct(w.utilization_precise)
      pushWindow(windows, seen, {
        key,
        label: WINDOW_LABELS[key] || key,
        shortLabel: SHORT_WINDOW_LABELS[key] || key,
        percent: Math.round(pct),
        percentPrecise: precise !== null ? Math.round(precise * 10) / 10 : Math.round(pct),
        resetsAt: normalizeIso(w.resets_at),
        severity: gradeSeverity(pct, w.severity, meter),
        isActive: false,
      })
    }

    if (Array.isArray(rl.model_scoped)) {
      for (const item of rl.model_scoped) {
        if (!item || typeof item !== 'object') continue
        const name = String(item.display_name || '').trim()
        const pct = clampPct(item.utilization)
        if (!name || pct === null) continue
        const precise = clampPct(item.utilization_precise)
        pushWindow(windows, seen, {
          key: `model:${name.toLowerCase()}`,
          label: `本周 ${name}`,
          shortLabel: name,
          percent: Math.round(pct),
          percentPrecise: precise !== null ? Math.round(precise * 10) / 10 : Math.round(pct),
          resetsAt: normalizeIso(item.resets_at),
          severity: gradeSeverity(pct, item.severity, meter),
          isActive: false,
        })
      }
    }

    // Fallback/enrichment from server `limits[]` (used verbatim by SDKUsageReport).
    if (Array.isArray(rl.limits)) {
      for (const row of rl.limits) {
        if (!row || typeof row !== 'object') continue
        const kind = String(row.kind || '').trim()
        const pct = clampPct(row.percent)
        if (!kind || pct === null) continue
        const mappedKey = kind === 'session' ? 'five_hour' : kind === 'weekly_all' ? 'seven_day' : kind
        const existing = windows.find((w) => w.key === mappedKey)
        if (existing) {
          if (row.severity) existing.severity = gradeSeverity(existing.percent, row.severity, meter)
          if (row.is_active) existing.isActive = true
          if (typeof row.percent_precise === 'number') {
            existing.percentPrecise = Math.round(clampPct(row.percent_precise) * 10) / 10
          }
          continue
        }
        const scopeLabel = row.scope?.model?.display_name || row.scope?.surface?.display_name || ''
        pushWindow(windows, seen, {
          key: scopeLabel ? `${mappedKey}:${scopeLabel.toLowerCase()}` : mappedKey,
          label: scopeLabel ? `本周 ${scopeLabel}` : (WINDOW_LABELS[mappedKey] || mappedKey),
          shortLabel: scopeLabel || SHORT_WINDOW_LABELS[mappedKey] || mappedKey,
          percent: Math.round(pct),
          percentPrecise: typeof row.percent_precise === 'number'
            ? Math.round(clampPct(row.percent_precise) * 10) / 10
            : Math.round(pct),
          resetsAt: normalizeIso(row.resets_at),
          severity: gradeSeverity(pct, row.severity, meter),
          isActive: Boolean(row.is_active),
        })
      }
    }
  }

  const breakdown = []
  if (Array.isArray(rl?.seven_day_breakdown?.rows)) {
    for (const row of rl.seven_day_breakdown.rows) {
      if (!row || typeof row !== 'object') continue
      const key = String(row.key || '').trim()
      const pct = clampPct(row.percent)
      if (!key || pct === null) continue
      breakdown.push({
        key,
        label: BREAKDOWN_LABELS[key] || String(row.display_name || key),
        percent: Math.round(pct),
        percentOfLimit: typeof row.percent_of_limit === 'number' ? Math.round(row.percent_of_limit) : null,
      })
    }
  }

  const extraRaw = rl?.extra_usage && typeof rl.extra_usage === 'object' ? rl.extra_usage : null
  const extraUsage = extraRaw && (extraRaw.is_enabled || extraRaw.monthly_limit != null || (typeof extraRaw.used_credits === 'number' && extraRaw.used_credits > 0))
    ? {
        enabled: Boolean(extraRaw.is_enabled),
        monthlyLimit: typeof extraRaw.monthly_limit === 'number' ? extraRaw.monthly_limit : null,
        usedCredits: typeof extraRaw.used_credits === 'number' ? extraRaw.used_credits : null,
        utilization: clampPct(extraRaw.utilization),
        currency: extraRaw.currency || 'USD',
      }
    : null

  const rawBehaviors = raw.behaviors && typeof raw.behaviors === 'object' ? raw.behaviors : null
  const behaviors = rawBehaviors
    ? {
        day: normalizeBehaviorWindow(rawBehaviors.day),
        week: normalizeBehaviorWindow(rawBehaviors.week),
      }
    : null

  return {
    updatedAt: now,
    responseAt: responseAt ?? now,
    source,
    accountKey: accountKey || hashAccountKey(raw) || null,
    subscriptionType: typeof raw.subscription_type === 'string' && raw.subscription_type.trim()
      ? raw.subscription_type.trim()
      : null,
    rateLimitsAvailable: raw.rate_limits_available === true || windows.length > 0,
    windows,
    breakdown,
    behaviors: behaviors && (behaviors.day || behaviors.week) ? behaviors : null,
    extraUsage,
    meter,
    sessionCostUsd: typeof raw.session?.total_cost_usd === 'number' ? raw.session.total_cost_usd : null,
  }
}

/**
 * Merge a single streaming `rate_limit_event` into an existing quota snapshot without wiping other windows.
 */
export function mergeRateLimitEvent(prev, info, now = Date.now()) {
  if (!info || typeof info !== 'object') return prev || null
  const base = prev && typeof prev === 'object'
    ? {
        ...prev,
        windows: Array.isArray(prev.windows) ? prev.windows.map((w) => ({ ...w })) : [],
        breakdown: Array.isArray(prev.breakdown) ? prev.breakdown.map((b) => ({ ...b })) : [],
      }
    : {
        updatedAt: now,
        responseAt: now,
        source: 'rate-limit-event',
        accountKey: null,
        subscriptionType: null,
        rateLimitsAvailable: true,
        windows: [],
        breakdown: [],
        extraUsage: null,
        meter: { showFrom: 70, warning: 75, critical: 90 },
        sessionCostUsd: null,
      }

  const key = String(info.rateLimitType || 'five_hour').trim() || 'five_hour'
  const rawUtil = typeof info.utilization === 'number' && Number.isFinite(info.utilization)
    ? (info.utilization <= 1 ? info.utilization * 100 : info.utilization)
    : null
  const pct = rawUtil !== null ? clampPct(rawUtil) : null
  if (pct === null && info.status !== 'rejected') return prev || null

  const normalizedPct = pct !== null ? Math.round(pct) : 100
  const severity = info.status === 'rejected'
    ? 'critical'
    : info.status === 'allowed_warning'
      ? 'warning'
      : gradeSeverity(normalizedPct, null, base.meter)

  const existing = base.windows.find((w) => w.key === key)
  const resetsAt = normalizeIso(info.resetsAt)
  if (existing) {
    existing.percent = normalizedPct
    existing.percentPrecise = pct !== null ? Math.round(pct * 10) / 10 : normalizedPct
    existing.severity = severity
    if (resetsAt) existing.resetsAt = resetsAt
  } else {
    base.windows.push({
      key,
      label: WINDOW_LABELS[key] || key,
      shortLabel: SHORT_WINDOW_LABELS[key] || key,
      percent: normalizedPct,
      percentPrecise: pct !== null ? Math.round(pct * 10) / 10 : normalizedPct,
      resetsAt,
      severity,
      isActive: false,
    })
  }

  base.updatedAt = now
  base.responseAt = now
  base.source = 'rate-limit-event'
  base.rateLimitsAvailable = true
  return base
}
