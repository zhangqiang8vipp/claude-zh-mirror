import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeRateLimitEvent, normalizeUsageQuota } from '../server/quota.mjs'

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
