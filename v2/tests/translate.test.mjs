import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  Translator,
  TranslationError,
  requiresOutgoingTranslation,
  shouldTranslateIncoming,
  cleanOutput,
  segmentMarkdown,
} from '../server/translate.mjs'

async function tempConfig(data) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'claude-zh-tr-'))
  const file = path.join(dir, 'config.json')
  await fsp.writeFile(file, JSON.stringify(data), 'utf8')
  return file
}

test('detects when input or output needs translation', () => {
  assert.equal(requiresOutgoingTranslation('fix the bug'), false)
  assert.equal(requiresOutgoingTranslation('帮我看一下'), true)
  assert.equal(shouldTranslateIncoming('Hello world'), true)
  assert.equal(shouldTranslateIncoming('你好'), false)
  assert.equal(shouldTranslateIncoming('code 123'), true)
})

test('uses first healthy provider and caches repeated requests', async () => {
  const configPath = await tempConfig({
    llmProviders: [
      { name: 'broken', baseUrl: 'http://broken.invalid/v1', apiKey: 'x', models: [{ id: 'm1' }] },
      { name: 'good', baseUrl: 'http://good.invalid/v1', apiKey: 'y', models: [{ id: 'm2' }] },
    ],
  })
  let calls = 0
  const fetchImpl = async (url, init) => {
    calls++
    if (url.includes('broken')) return new Response('down', { status: 503 })
    const body = JSON.parse(init.body)
    assert.equal(body.model, 'm2')
    assert.match(body.messages[0].content, /Simplified Chinese/)
    return new Response(JSON.stringify({ choices: [{ message: { content: '你好，世界' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const translator = new Translator({ configPath, fetchImpl, log: { warn() {} } })
  const first = await translator.incoming('Hello world')
  assert.deepEqual(first, { text: '你好，世界', translated: true, provider: 'good', model: 'm2' })
  const second = await translator.incoming('Hello world')
  assert.equal(second.cached, true)
  assert.equal(calls, 2)
})

test('throws TranslationError when every provider fails so callers can refuse unsafe send', async () => {
  const configPath = await tempConfig({
    llmProviders: [{ name: 'broken', baseUrl: 'http://broken.invalid/v1', apiKey: 'x', models: [{ id: 'm1' }] }],
  })
  const translator = new Translator({ configPath, fetchImpl: async () => new Response('bad', { status: 500 }), log: { warn() {} } })
  await assert.rejects(() => translator.outgoing('请修复这个错误'), (error) => {
    assert.ok(error instanceof TranslationError)
    assert.equal(error.details.length, 1)
    return true
  })
})

test('unwraps a single fenced output and segments long Markdown', () => {
  assert.equal(cleanOutput('```text\nHello\n```'), 'Hello')
  const chunks = segmentMarkdown('a'.repeat(10) + '\n\n' + 'b'.repeat(10), 12)
  assert.equal(chunks.length, 2)
})