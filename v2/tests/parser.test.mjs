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