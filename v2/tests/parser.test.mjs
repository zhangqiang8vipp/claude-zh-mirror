import test from 'node:test'
import assert from 'node:assert/strict'
import { ClaudeTurnParser, normalizeContent, splitJsonLines } from '../server/claude-parser.mjs'

function feedAll(parser, objects) {
  return objects.flatMap((object) => parser.feed(object))
}

test('parses partial text, thinking, tool use and tool result into one assistant message', () => {
  const parser = new ClaudeTurnParser({ messageId: 'm1', now: () => 123 })
  const events = feedAll(parser, [
    { type: 'system', subtype: 'init', session_id: 'cli-session-1', model: 'claude-test', cwd: '/home/claude' },
    { type: 'stream_event', event: { type: 'message_start', message: { model: 'claude-test' } } },
    { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'checking' } } },
    { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
    { type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello ' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'world' } } },
    { type: 'stream_event', event: { type: 'content_block_stop', index: 1 } },
    { type: 'stream_event', event: { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} } } },
    { type: 'stream_event', event: { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"file_path":"' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '/home/claude/a.txt"}' } } },
    { type: 'stream_event', event: { type: 'content_block_stop', index: 2 } },
    { type: 'assistant', message: { model: 'claude-test', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/home/claude/a.txt' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'file body' }] }] } },
    { type: 'result', subtype: 'success', session_id: 'cli-session-1', result: 'Hello world', total_cost_usd: 0.0123, duration_ms: 42, usage: { input_tokens: 10, output_tokens: 2 } },
  ])

  assert.equal(events.filter((event) => event.type === 'assistant.delta').map((event) => event.text).join(''), 'Hello world')
  assert.equal(events.filter((event) => event.type === 'assistant.thinking')[0].text, 'checking')
  assert.equal(events.find((event) => event.type === 'tool.started').tool.name, 'Read')
  assert.deepEqual(events.find((event) => event.type === 'tool.updated').tool.input, { file_path: '/home/claude/a.txt' })
  assert.equal(events.find((event) => event.type === 'tool.completed').tool.result, 'file body')

  const finalEvents = parser.finish({ exitCode: 0 })
  const message = finalEvents.find((event) => event.type === 'assistant.completed').message
  assert.equal(message.status, 'completed')
  assert.equal(message.textEn, 'Hello world')
  assert.equal(message.claudeSessionId, 'cli-session-1')
  assert.equal(message.costUsd, 0.0123)
  assert.equal(message.tools[0].status, 'done')
  assert.equal(message.tools[0].result, 'file body')
})

test('backfills thinking text from the full assistant message when stream thinking deltas are missing', () => {
  const parser = new ClaudeTurnParser({ messageId: 'm-think', now: () => 7 })
  const events = feedAll(parser, [
    { type: 'stream_event', event: { type: 'message_start', message: { model: 'claude-test' } } },
    { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } },
    { type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Done' } } },
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: 'Inspecting files first.' },
          { type: 'text', text: 'Done' },
        ],
      },
    },
  ])
  assert.equal(
    events.filter((event) => event.type === 'assistant.thinking').map((event) => event.text).join(''),
    'Inspecting files first.',
  )
  const message = parser.finish({ exitCode: 0 }).find((event) => event.type === 'assistant.completed').message
  assert.equal(message.blocks.find((block) => block.type === 'thinking').text, 'Inspecting files first.')
  assert.equal(message.blocks[0].type, 'thinking')
})

test('falls back to complete assistant messages when partial stream events are absent', () => {
  const parser = new ClaudeTurnParser({ messageId: 'm2', now: () => 5 })
  const events = feedAll(parser, [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Fallback text' }] } },
    { type: 'result', subtype: 'success', session_id: 's2', result: 'Fallback text' },
  ])
  assert.equal(events.find((event) => event.type === 'assistant.delta').text, 'Fallback text')
  const final = parser.finish({ exitCode: 0 }).find((event) => event.type === 'assistant.completed').message
  assert.equal(final.status, 'completed')
  assert.equal(final.textEn, 'Fallback text')
})

test('uses result text when only a result event is emitted', () => {
  const parser = new ClaudeTurnParser({ messageId: 'm3', now: () => 7 })
  parser.feed({ type: 'result', subtype: 'success', session_id: 's3', result: 'Only result' })
  const final = parser.finish({ exitCode: 0 }).find((event) => event.type === 'assistant.completed').message
  assert.equal(final.textEn, 'Only result')
  assert.equal(final.status, 'completed')
})

test('marks errors and non-zero exits clearly', () => {
  const parser = new ClaudeTurnParser({ messageId: 'm4', now: () => 9 })
  parser.feed({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Rate limited', session_id: 's4' })
  const final = parser.finish({ exitCode: 1, stderr: 'details' }).find((event) => event.type === 'assistant.completed').message
  assert.equal(final.status, 'error')
  assert.equal(final.error, 'Rate limited')

  const parser2 = new ClaudeTurnParser({ messageId: 'm5', now: () => 9 })
  const final2 = parser2.finish({ exitCode: 127, stderr: 'claude: not found' }).find((event) => event.type === 'assistant.completed').message
  assert.equal(final2.status, 'error')
  assert.match(final2.error, /not found/)
})

test('normalizes tool result content shapes', () => {
  assert.equal(normalizeContent('plain'), 'plain')
  assert.equal(normalizeContent([{ type: 'text', text: 'a' }, { type: 'image' }]), 'a\n[image]')
  assert.equal(normalizeContent({ content: 'nested' }), 'nested')
})

test('splits arbitrary chunks into JSONL lines', () => {
  const first = splitJsonLines('{"a":1}\n{"b":')
  assert.deepEqual(first.lines, ['{"a":1}'])
  assert.equal(first.rest, '{"b":')
  const second = splitJsonLines(`${first.rest}2}\r\n`)
  assert.deepEqual(second.lines, ['{"b":2}'])
  assert.equal(second.rest, '')
})

test('backfills missing text from full assistant messages and separates multiple text blocks', () => {
  const parser = new ClaudeTurnParser({ messageId: 'm-backfill', now: () => 11 })
  const events = feedAll(parser, [
    { type: 'stream_event', event: { type: 'message_start', message: { model: 'claude-test' } } },
    { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'First' } } },
    { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
    { type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_9', name: 'Read', input: {} } } },
    { type: 'stream_event', event: { type: 'content_block_stop', index: 1 } },
    { type: 'assistant', message: { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'First' }, { type: 'tool_use', id: 'toolu_9', name: 'Read', input: { file_path: '/tmp/x' } }, { type: 'text', text: 'Second' }] } },
  ])
  const deltas = events.filter((event) => event.type === 'assistant.delta').map((event) => event.text).join('')
  assert.equal(deltas, 'First\n\nSecond')
  const final = parser.finish({ exitCode: 0 }).find((event) => event.type === 'assistant.completed').message
  assert.equal(final.textEn, 'First\n\nSecond')
  assert.equal(final.blocks.some((block) => block.type === 'thinking'), false)
})

test('emits a full text snapshot when streamed text diverges from the final assistant message', () => {
  const parser = new ClaudeTurnParser({ messageId: 'm-replace', now: () => 12 })
  const events = feedAll(parser, [
    { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Wrong' } } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Correct' }] } },
  ])
  const snapshot = events.find((event) => event.type === 'assistant.text')
  assert.equal(snapshot.text, 'Correct')
  const final = parser.finish({ exitCode: 0 }).find((event) => event.type === 'assistant.completed').message
  assert.equal(final.textEn, 'Correct')
})

test('maps extended official SDK messages into telemetry events without losing tool progress', () => {
  const parser = new ClaudeTurnParser({ messageId: 'm-ext', now: () => 42 })
  const events = feedAll(parser, [
    { type: 'system', subtype: 'init', session_id: 's-ext', model: 'claude-sonnet-5-6', cwd: '/tmp' },
    { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} } } },
    { type: 'tool_progress', tool_use_id: 'toolu_1', tool_name: 'Bash', elapsed_time_seconds: 12.5, task_id: 'task-1', session_id: 's-ext' },
    { type: 'tool_use_summary', summary: 'Ran the test suite', preceding_tool_use_ids: ['toolu_1'], session_id: 's-ext' },
    { type: 'system', subtype: 'task_started', task_id: 'task-1', description: 'Run tests', subagent_type: 'tester', tool_use_id: 'toolu_1' },
    { type: 'system', subtype: 'task_progress', task_id: 'task-1', description: 'Run tests', usage: { total_tokens: 10, tool_uses: 2, duration_ms: 500 }, summary: 'Almost done' },
    { type: 'system', subtype: 'task_updated', task_id: 'task-1', patch: { status: 'running', is_backgrounded: true } },
    { type: 'system', subtype: 'task_notification', task_id: 'task-1', status: 'completed', summary: 'All tests passed', output_file: '/tmp/out.txt' },
    { type: 'system', subtype: 'hook_started', hook_id: 'h1', hook_name: 'pre-tool', hook_event: 'PreToolUse' },
    { type: 'system', subtype: 'hook_progress', hook_id: 'h1', hook_name: 'pre-tool', hook_event: 'PreToolUse', stdout: 'running' },
    { type: 'system', subtype: 'hook_response', hook_id: 'h1', hook_name: 'pre-tool', hook_event: 'PreToolUse', outcome: 'success', exit_code: 0 },
    { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 1000, post_tokens: 200 } },
    { type: 'system', subtype: 'status', status: 'compacting', permission_mode: 'default' },
    { type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 3, retry_delay_ms: 500, error_status: 529, error: 'overloaded' },
    { type: 'system', subtype: 'control_request_progress', request_id: 'cr1', status: 'api_retry', attempt: 2, max_retries: 4, retry_delay_ms: 1000, error_status: 529 },
    { type: 'system', subtype: 'plugin_install', status: 'installed', name: 'my-plugin' },
    { type: 'system', subtype: 'elicitation_complete', mcp_server_name: 'oauth-srv', elicitation_id: 'el-1' },
    { type: 'system', subtype: 'files_persisted', files: [{ filename: 'a.txt', file_id: 'f1' }], failed: [], processed_at: '2026-01-01T00:00:00Z' },
    { type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: 'toolu_1', message: 'denied', decision_reason: 'rule' },
    { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 100, estimated_tokens_delta: 25 },
    { type: 'system', subtype: 'session_state_changed', state: 'requires_action' },
    { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'task-1', task_type: 'local_bash' }] },
    { type: 'system', subtype: 'commands_changed', commands: [{ name: '/help' }] },
    { type: 'system', subtype: 'informational', content: 'hello', level: 'notice' },
    { type: 'auth_status', isAuthenticating: true, output: ['login'], session_id: 's-ext' },
    { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', utilization: 0.8 }, session_id: 's-ext' },
    { type: 'prompt_suggestion', suggestion: 'Next step', session_id: 's-ext' },
    { type: 'unknown_future_message', foo: 'bar', session_id: 's-ext' },
  ])

  const progress = events.find((event) => event.type === 'tool.progress')
  assert.equal(progress.elapsedSeconds, 12.5)
  assert.equal(progress.tool.progress.elapsedSeconds, 12.5)
  assert.equal(events.find((event) => event.type === 'tool.summary').summary, 'Ran the test suite')
  assert.equal(events.find((event) => event.type === 'task.started').task.description, 'Run tests')
  assert.equal(events.find((event) => event.type === 'task.progress').usage.total_tokens, 10)
  assert.equal(events.find((event) => event.type === 'task.updated').patch.is_backgrounded, true)
  assert.equal(events.find((event) => event.type === 'task.completed').status, 'completed')
  assert.equal(events.filter((event) => event.type === 'hook.event').length, 3)
  assert.equal(events.find((event) => event.type === 'hook.event' && event.stage === 'response').outcome, 'success')
  assert.equal(events.find((event) => event.type === 'compact.boundary').metadata.pre_tokens, 1000)
  assert.equal(events.find((event) => event.type === 'sdk.status').permissionMode, 'default')
  assert.equal(events.find((event) => event.type === 'api.retry').attempt, 1)
  assert.equal(events.find((event) => event.type === 'control.progress').requestId, 'cr1')
  assert.equal(events.find((event) => event.type === 'plugin.install').name, 'my-plugin')
  assert.equal(events.find((event) => event.type === 'elicitation.complete').elicitationId, 'el-1')
  assert.equal(events.find((event) => event.type === 'files.persisted').files[0].file_id, 'f1')
  assert.equal(events.find((event) => event.type === 'permission.denied').message, 'denied')
  assert.equal(events.find((event) => event.type === 'thinking.tokens').estimatedTokens, 100)
  assert.equal(events.find((event) => event.type === 'session.state').state, 'requires_action')
  assert.equal(events.find((event) => event.type === 'tasks.changed').tasks.length, 1)
  assert.equal(events.find((event) => event.type === 'commands.changed').commands[0].name, '/help')
  assert.equal(events.find((event) => event.type === 'sdk.informational').content, 'hello')
  assert.equal(events.find((event) => event.type === 'auth.status').isAuthenticating, true)
  assert.equal(events.find((event) => event.type === 'rate.limit').info.status, 'allowed_warning')
  assert.equal(events.find((event) => event.type === 'prompt.suggestion').suggestion, 'Next step')
  assert.equal(events.find((event) => event.type === 'sdk.event' && event.rawType === 'unknown_future_message').payload.foo, 'bar')

  const final = parser.finish({ exitCode: 0 }).find((event) => event.type === 'assistant.completed').message
  assert.equal(final.tools[0].progress.elapsedSeconds, 12.5)
})