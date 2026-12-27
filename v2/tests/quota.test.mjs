import test from 'node:test'
import assert from 'node:assert/strict'
import {
  computeQuotaBackoffMs,
  hasExpiredQuotaWindow,
  hashAccountKey,
  mergeQuotaSnapshot,
  mergeRateLimitEvent,
  normalizeUsageQuota,
} from '../server/quota.mjs'

test('normalizeUsageQuota maps live SDK usage payload cleanly', () => {
  const raw = {
    subscription_type: 'pro',
    rate_limits_available: true,
    session: { total_cost_usd: 0.42 },
    rate_limits: {
      five_hour: { utilization: 2, utilization_precise: 2, resets_at: '2026-12-27T18:00:00+00:00' },
      seven_day: { utilization: 8, utilization_precise: 7.3, resets_at: '2026-12-30T05:00:00+00:00' },
      limits: [
        { kind: 'session', percent: 2, severity: 'normal', is_active: false },
        { kind: 'weekly_all', percent: 8, percent_precise: 7.3, severity: 'normal', is_active: true },
      ],
      meter: { show_from: 70, warning: 75, critical: 90 },
      seven_day_breakdown: {
        rows: [
          { key: 'claude_code', display_name: 'Claude Code', percent: 81, percent_of_limit: 6 },
          { key: 'chat', display_name: 'Chats', percent: 19, percent_of_limit: 2 },
        ],
      },
      extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null },
    },
  }

  const snap = normalizeUsageQuota(raw, { now: 1_700_000_000_000 })
  assert.equal(snap.subscriptionType, 'pro')
  assert.equal(snap.rateLimitsAvailable, true)
  assert.equal(snap.sessionCostUsd, 0.42)
  assert.equal(snap.windows.length, 2)
  assert.equal(snap.windows[0].key, 'five_hour')
  assert.equal(snap.windows[0].shortLabel, '5h')
  assert.equal(snap.windows[0].percent, 2)
  assert.equal(snap.windows[1].key, 'seven_day')
  assert.equal(snap.windows[1].percentPrecise, 7.3)
  assert.equal(snap.windows[1].isActive, true)
  assert.equal(snap.breakdown.length, 2)
  assert.equal(snap.breakdown[0].percent, 81)
  assert.equal(snap.extraUsage, null)
})

test('mergeRateLimitEvent updates matching window without dropping sibling windows', () => {
  const prev = normalizeUsageQuota({
    subscription_type: 'pro',
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 10, resets_at: '2026-12-27T18:00:00Z' },
      seven_day: { utilization: 20, resets_at: '2026-12-30T05:00:00Z' },
    },
  }, { now: 100 })

  const merged = mergeRateLimitEvent(prev, {
    status: 'allowed_warning',
    rateLimitType: 'five_hour',
    utilization: 0.82,
    resetsAt: 1_798_394_400,
  }, 200)

  assert.equal(merged.windows.length, 2)
  assert.equal(merged.windows[0].percent, 82)
  assert.equal(merged.windows[0].severity, 'warning')
  assert.equal(merged.windows[1].percent, 20)
  assert.equal(merged.updatedAt, 200)
})

test('mergeQuotaSnapshot blocks stale overwrites in same window, isolates accounts, and detects expiry', () => {
  const accA = hashAccountKey({ accountUuid: 'acc-1', subscriptionType: 'pro' })
  const accB = hashAccountKey({ accountUuid: 'acc-2', subscriptionType: 'max' })
  const emailProLabel = hashAccountKey({ email: 'User@Example.com', subscriptionType: 'Claude Pro' })
  const emailShortLabel = hashAccountKey({ email: 'user@example.com', subscriptionType: 'pro' })
  assert.equal(emailProLabel, emailShortLabel)
  assert.ok(accA && accB && accA !== accB)
  assert.ok(!accA.includes('acc-1'))

  const freshLive = {
    updatedAt: 5000,
    responseAt: 5000,
    source: 'rate-limit-event',
    accountKey: accA,
    subscriptionType: 'pro',
    rateLimitsAvailable: true,
    windows: [
      { key: 'five_hour', label: '5 小时窗口', shortLabel: '5h', percent: 85, percentPrecise: 85, resetsAt: '2026-12-27T18:00:00Z', severity: 'warning', isActive: false },
    ],
    breakdown: [{ key: 'claude_code', label: 'Claude Code', percent: 80, percentOfLimit: 6 }],
    extraUsage: null,
    meter: { showFrom: 70, warning: 75, critical: 90 },
    sessionCostUsd: null,
  }
  const stalePoll = {
    ...freshLive,
    updatedAt: 6000,
    responseAt: 2000,
    source: 'sdk-usage',
    breakdown: [],
    windows: [
      { key: 'five_hour', label: '5 小时窗口', shortLabel: '5h', percent: 15, percentPrecise: 15, resetsAt: '2026-12-27T18:00:00Z', severity: 'normal', isActive: false },
    ],
  }
  const kept = mergeQuotaSnapshot(freshLive, stalePoll, { now: Date.parse('2026-12-27T15:00:00Z') })
  assert.equal(kept.windows[0].percent, 85)
  assert.equal(kept.breakdown.length, 1)

  const switched = mergeQuotaSnapshot(freshLive, { ...stalePoll, accountKey: accB, subscriptionType: 'max', responseAt: 7000 }, { now: Date.parse('2026-12-27T15:00:00Z') })
  assert.equal(switched.windows[0].percent, 15)
  assert.equal(switched.accountKey, accB)

  assert.equal(hasExpiredQuotaWindow(freshLive, Date.parse('2026-12-27T17:59:59Z')), false)
  assert.equal(hasExpiredQuotaWindow(freshLive, Date.parse('2026-12-27T18:00:01Z')), true)

  assert.equal(computeQuotaBackoffMs(1), 60_000)
  assert.equal(computeQuotaBackoffMs(2), 120_000)
  assert.equal(computeQuotaBackoffMs(5), 15 * 60_000)
  assert.equal(computeQuotaBackoffMs(10), 15 * 60_000)

  // Empty rate_limits: null from an idle CLI must not wipe still-valid windows or overwrite freshness.
  const emptySdkRaw = {
    subscription_type: 'pro',
    rate_limits_available: true,
    rate_limits: null,
    behaviors: {
      week: {
        request_count: 221,
        session_count: 18,
        models: [{ name: 'claude-opus-5-6', pct: 99 }],
        mcp_servers: [{ name: 'ccd_turn', pct: 19 }],
        skills: [{ name: 'optix-render', pct: 2 }],
        recommendations: [{ key: 'long_context', pct: 69, title: 'Start fresh', detail: 'run /clear' }],
      },
    },
  }
  const emptyNormalized = normalizeUsageQuota(emptySdkRaw, { now: 9000, responseAt: 9000, source: 'sdk-usage', accountKey: accA })
  const preserved = mergeQuotaSnapshot(freshLive, emptyNormalized, { now: Date.parse('2026-12-27T15:00:00Z') })
  assert.equal(preserved.windows.length, 1)
  assert.equal(preserved.windows[0].percent, 85)
  assert.equal(preserved.responseAt, 5000)
  assert.equal(preserved.source, 'rate-limit-event')
  assert.equal(preserved.behaviors?.week?.requestCount, 221)
  assert.equal(preserved.behaviors?.week?.mcpServers[0].name, 'ccd_turn')
})
