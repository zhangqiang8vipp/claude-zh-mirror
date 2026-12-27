import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildObserverHooks,
  buildSdkQueryExtras,
  normalizeSdkOptions,
  SDK_CONTROL_DEFAULTS,
} from '../server/sdk-options.mjs'

test('normalizes SDK control defaults and passes through every advanced option family', () => {
  const normalized = normalizeSdkOptions({
    interactivePermissions: false,
    observeHooks: true,
    additionalDirectories: ['/home/claude/extra'],
    allowedTools: ['Read', 'Bash'],
    disallowedTools: ['WebFetch'],
    tools: { type: 'preset', preset: 'claude_code' },
    agents: { reviewer: { description: 'Reviewer', prompt: 'Review code' } },
    mcpServers: { demo: { command: 'node', args: ['server.mjs'] } },
    plugins: [{ type: 'local', path: '/home/claude/plugin' }],
    skills: 'all',
    settingSources: ['user', 'project', 'local'],
    settingsDelivery: 'initialize',
    fallbackModel: 'claude-opus-5-6',
    maxTurns: 8,
    maxBudgetUsd: 1.5,
    maxThinkingTokens: 4096,
    enableFileCheckpointing: true,
    forkSession: false,
    persistSession: false,
    promptSuggestions: true,
    agentProgressSummaries: true,
    forwardSubagentText: true,
    verbatimPrompts: true,
    permissionPrompts: 'host',
    strictMcpConfig: true,
    sandbox: { enabled: true },
    systemPrompt: 'You are a concise coding assistant.',
    planModeInstructions: 'Plan first.',
    outputFormat: { type: 'json_schema', schema: { type: 'object' } },
    unknownFutureOption: { keep: true },
  })
  assert.equal(normalized.interactivePermissions, false)
  assert.equal(normalized.observeHooks, true)
  assert.deepEqual(normalized.additionalDirectories, ['/home/claude/extra'])
  assert.deepEqual(normalized.tools, { type: 'preset', preset: 'claude_code' })
  assert.equal(normalized.mcpServers.demo.command, 'node')
  assert.equal(normalized.maxTurns, 8)
  assert.equal(normalized.maxBudgetUsd, 1.5)
  assert.equal(normalized.maxThinkingTokens, 4096)
  assert.equal(normalized.permissionPrompts, 'host')
  assert.deepEqual(normalized.unknownFutureOption, { keep: true })
})

test('rejects workbench-managed core options and invalid types in strict mode', () => {
  for (const key of ['model', 'effort', 'permissionMode', 'abortController', 'spawnClaudeCodeProcess', 'canUseTool', 'hooks', 'resume', 'sessionId']) {
    assert.throws(() => normalizeSdkOptions({ [key]: 'x' }), /managed by the workbench/)
  }
  assert.throws(() => normalizeSdkOptions({ maxTurns: 0 }), /maxTurns/)
  assert.throws(() => normalizeSdkOptions({ observeHooks: 'yes' }), /observeHooks/)
  assert.throws(() => normalizeSdkOptions({ allowedTools: 'Read' }), /allowedTools/)
  assert.throws(() => normalizeSdkOptions({ mcpServers: [] }), /mcpServers/)
  assert.throws(() => normalizeSdkOptions({ permissionPrompts: 'anyone' }), /permissionPrompts/)
  assert.throws(() => normalizeSdkOptions([]), /JSON object/)
})

test('builds SDK extras and registers observer hooks that never block the CLI', async () => {
  const observed = []
  const { extras, interactivePermissions, observeHooks } = buildSdkQueryExtras(
    {
      interactivePermissions: true,
      observeHooks: true,
      additionalDirectories: ['/tmp'],
      maxTurns: 3,
    },
    { onHook: (payload) => observed.push(payload) },
  )
  assert.equal(interactivePermissions, true)
  assert.equal(observeHooks, true)
  assert.equal(extras.includeHookEvents, true)
  assert.deepEqual(extras.additionalDirectories, ['/tmp'])
  assert.equal(extras.interactivePermissions, undefined)
  assert.equal(extras.observeHooks, undefined)
  assert.ok(extras.hooks.PreToolUse)
  const callback = extras.hooks.PreToolUse[0].hooks[0]
  const result = await callback({ hook_event_name: 'PreToolUse', tool_name: 'Read' }, 'toolu_1', { signal: new AbortController().signal })
  assert.deepEqual(result, { continue: true })
  assert.equal(observed.length, 1)
  assert.equal(observed[0].toolUseID, 'toolu_1')
  assert.equal(observed[0].input.tool_name, 'Read')
  assert.ok(Object.keys(buildObserverHooks(() => {})).includes('PostToolUse'))
})

test('missing sdk options resolve to the control defaults', () => {
  assert.deepEqual(normalizeSdkOptions(undefined), SDK_CONTROL_DEFAULTS)
})

test('validates extraArgs strictly and blocks workbench-managed CLI flags', () => {
  const normalized = normalizeSdkOptions({ extraArgs: { 'max-retries': '2', 'no-color': null } })
  assert.deepEqual(normalized.extraArgs, { 'max-retries': '2', 'no-color': null })
  assert.throws(() => normalizeSdkOptions({ extraArgs: ['--bad'] }), /extraArgs/)
  assert.throws(() => normalizeSdkOptions({ extraArgs: { '--leading-dash': null } }), /invalid CLI flag/)
  assert.throws(() => normalizeSdkOptions({ extraArgs: { model: 'haiku' } }), /managed by the workbench/)
  assert.throws(() => normalizeSdkOptions({ extraArgs: { 'dangerously-skip-permissions': null } }), /managed by the workbench/)
  assert.throws(() => normalizeSdkOptions({ extraArgs: { ok: 'a\0b' } }), /NUL/)
})