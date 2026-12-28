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
  splitMarkdownSegments,
  joinMarkdownSegments,
  translateMarkdownSegments,
  createIncrementalMarkdownTranslator,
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
  const translator = new Translator({
    configPath,
    enableGoogleFallback: false,
    fetchImpl: async () => new Response('bad', { status: 500 }),
    log: { warn() {} },
  })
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

test('translates completed markdown paragraphs sequentially and reassembles without losing code or table structure', async () => {
  const source = [
    'Intro paragraph.',
    '',
    '```js',
    'const answer = 42',
    '```',
    '',
    '| Name | Value |',
    '| --- | --- |',
    '| alpha | one |',
    '',
    'Outro paragraph.',
  ].join('\n')
  assert.equal(joinMarkdownSegments(splitMarkdownSegments(source)), source)

  const calls = []
  const progress = []
  const result = await translateMarkdownSegments(
    source,
    {
      async incoming(text) {
        calls.push(text)
        if (text.startsWith('|')) {
          // Simulate a model dropping a column: must be rejected and keep the English table.
          return { translated: true, text: '| Name |\n| --- |\n| alpha |' }
        }
        return { translated: true, text: `[zh] ${text}` }
      },
    },
    { onProgress: (snapshot) => progress.push(snapshot) },
  )

  assert.deepEqual(calls, [
    'Intro paragraph.',
    '| Name | Value |\n| --- | --- |\n| alpha | one |',
    'Outro paragraph.',
  ])
  assert.equal(result.attempted, 3)
  assert.equal(result.succeeded, 2)
  assert.equal(result.failed, 1)
  assert.match(result.failures[0], /table structure/)
  assert.equal(
    result.text,
    [
      '[zh] Intro paragraph.',
      '',
      '```js',
      'const answer = 42',
      '```',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| alpha | one |',
      '',
      '[zh] Outro paragraph.',
    ].join('\n'),
  )
  // Every progress snapshot is the full reassembled message in source order, never a truncated tail.
  assert.equal(progress.length, 3)
  assert.ok(progress.every((snapshot) => snapshot.includes('```js\nconst answer = 42\n```')))
  assert.equal(progress[progress.length - 1], result.text)
})

test('incremental translator runs bounded concurrency while preserving full source order and trailing tail', async () => {
  let active = 0
  let maxActive = 0
  const calls = []
  const snapshots = []
  const tr = createIncrementalMarkdownTranslator(
    {
      async incoming(text) {
        active += 1
        maxActive = Math.max(maxActive, active)
        calls.push(text)
        await new Promise((r) => setTimeout(r, text.includes('One') ? 45 : 15))
        active -= 1
        return { translated: true, text: `[ZH:${text}]` }
      },
    },
    { concurrency: 2, onProgress: (s) => snapshots.push(s) },
  )
  tr.feed('One.\n\nTwo.\n\nThree.\n\nTail still typing')
  await new Promise((r) => setTimeout(r, 80))
  assert.ok(snapshots.length >= 1)
  assert.ok(snapshots.every((s) => s.endsWith('\n\nTail still typing')))
  const done = await tr.finalize('One.\n\nTwo.\n\nThree.\n\nTail still typing')
  assert.equal(maxActive, 2)
  assert.equal(done.attempted, 4)
  assert.equal(done.succeeded, 4)
  assert.equal(calls.length, 4)
  assert.equal(done.text, '[ZH:One.]\n\n[ZH:Two.]\n\n[ZH:Three.]\n\n[ZH:Tail still typing]')
})

test('incremental translator preserves trailing newlines and recovers if final text diverges', async () => {
  const snapshots = []
  const tr1 = createIncrementalMarkdownTranslator(
    { async incoming(text) { return { translated: true, text: `[Z]${text}` } } },
    { onProgress: (s) => snapshots.push(s) },
  )
  tr1.feed('Alpha.\n\n')
  tr1.feed('Alpha.\n\nBeta.\n\n')
  const exact = await tr1.finalize('Alpha.\n\nBeta.\n\n')
  assert.equal(exact.text, '[Z]Alpha.\n\n[Z]Beta.\n\n')
  assert.ok(snapshots.every((s) => s.endsWith('\n\n')))

  const tr2 = createIncrementalMarkdownTranslator(
    { async incoming(text) { return { translated: true, text: `[R]${text}` } } },
  )
  tr2.feed('Draft.\n\nTail')
  const diverged = await tr2.finalize('Rewritten final text.')
  assert.equal(diverged.text, '[R]Rewritten final text.')
})

test('translator deduplicates concurrent identical calls, trips circuit breaker, and aborts cleanly', async () => {
  let brokenCalls = 0
  let goodCalls = 0
  let clock = 1000
  const configPath = await tempConfig({
    llmProviders: [
      { name: 'broken', baseUrl: 'http://broken.invalid/v1', apiKey: 'x', models: [{ id: 'm1' }] },
      { name: 'good', baseUrl: 'http://good.invalid/v1', apiKey: 'y', models: [{ id: 'm2' }] },
    ],
  })
  const fetchImpl = async (url, init) => {
    if (url.includes('broken')) {
      brokenCalls += 1
      return new Response('down', { status: 503 })
    }
    goodCalls += 1
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, 40)
      init.signal?.addEventListener('abort', () => {
        clearTimeout(t)
        const err = new Error('aborted')
        err.name = 'AbortError'
        reject(err)
      }, { once: true })
    })
    return new Response(JSON.stringify({ choices: [{ message: { content: '你好' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const translator = new Translator({
    configPath,
    fetchImpl,
    breakerThreshold: 2,
    breakerCooldownMs: 30_000,
    now: () => clock,
    log: { warn() {} },
  })
  // Two concurrent identical requests must share one upstream call.
  const [a, b] = await Promise.all([translator.incoming('Hello once'), translator.incoming('Hello once')])
  assert.equal(a.text, '你好')
  assert.equal(b.text, '你好')
  assert.equal(goodCalls, 1)
  assert.equal(brokenCalls, 1)

  // Second failure on broken trips the breaker so the third request skips broken completely.
  await translator.incoming('Second phrase')
  assert.equal(brokenCalls, 2)
  await translator.incoming('Third phrase')
  assert.equal(brokenCalls, 2)

  // After cooldown passes, broken is eligible to be probed again.
  clock += 31_000
  await translator.incoming('Fourth phrase')
  assert.equal(brokenCalls, 3)

  // Aborting the sole waiter aborts the underlying fetch signal immediately.
  const abortController = new AbortController()
  let abortedUpstream = false
  const abortTranslator = new Translator({
    configPath,
    fetchImpl: async (_url, init) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          abortedUpstream = true
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        }, { once: true })
      })
    },
    log: { warn() {} },
  })
  const pending = abortTranslator.incoming('Abort me please', { signal: abortController.signal })
  setTimeout(() => abortController.abort(), 15)
  await assert.rejects(() => pending, (err) => err?.name === 'AbortError')
  assert.equal(abortedUpstream, true)
})

test('outgoing translator rejects AI refusal replies and strips echoed user_message tags', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'claude-zh-guard-'))
  const configPath = path.join(dir, 'config.json')
  await fsp.writeFile(configPath, JSON.stringify({
    llmProviders: [
      { name: 'bad', baseUrl: 'http://bad.invalid/v1', apiKey: 'x', models: [{ id: 'm1' }] },
      { name: 'good', baseUrl: 'http://good.invalid/v1', apiKey: 'y', models: [{ id: 'm2' }] },
    ],
  }))
  const translator = new Translator({
    configPath,
    fetchImpl: async (url) => {
      const content = url.includes('bad')
        ? "I can't actually generate video files. I'm a text-based AI, so I can't render 3D physics simulations."
        : '<user_message>\nMake a 5-second video with realistic physics showing off what you can do.\n</user_message>'
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
    log: { warn() {} },
  })

  const out = await translator.outgoing('用你顶级的能力，制作一个5秒的视频，要真实物理世界的，尽情展现你的能力吧')
  assert.equal(out.provider, 'good')
  assert.equal(out.text, 'Make a 5-second video with realistic physics showing off what you can do.')
})

test('incremental translator marks aborted finalize so callers can retranslate cleanly', async () => {
  const inc = createIncrementalMarkdownTranslator({
    async incoming(text) {
      return { translated: true, text: `ZH:${text}` }
    },
  })
  inc.feed('First paragraph.\n\nSecond paragraph.')
  inc.abort()
  assert.equal(inc.isAborted(), true)
  const outcome = await inc.finalize('First paragraph.\n\nSecond paragraph.')
  assert.equal(outcome.aborted, true)
  assert.equal(outcome.text, null)
})

test('incremental translator flushPending translates trailing prose without losing blank-line spacing or splitting open code fences', async () => {
  const calls = []
  const updates = []
  const inc = createIncrementalMarkdownTranslator(
    {
      async incoming(text) {
        calls.push(text)
        return { translated: true, text: `ZH(${text})` }
      },
    },
    { onProgress: (assembled) => updates.push(assembled), concurrency: 2 },
  )

  const beforeTool = 'Para one.\n\nPara two before tool.'
  inc.feed(beforeTool)
  assert.deepEqual(calls, ['Para one.'])
  assert.equal(inc.flushPending(beforeTool), true)
  assert.deepEqual(calls, ['Para one.', 'Para two before tool.'])
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(updates.at(-1), 'ZH(Para one.)\n\nZH(Para two before tool.)')

  // Subsequent block after tool completion must preserve exact "\n\n" spacing (never "\n" or "\n\n\n").
  const withCode = `${beforeTool}\n\n\`\`\`js\nconst x = 1`
  inc.feed(withCode)
  assert.equal(inc.flushPending(withCode), false)
  const finalSource = `${withCode}\n\`\`\`\n\nPara four.`
  inc.feed(finalSource)
  const out = await inc.finalize(finalSource)
  assert.equal(
    out.text,
    'ZH(Para one.)\n\nZH(Para two before tool.)\n\n```js\nconst x = 1\n```\n\nZH(Para four.)',
  )
  assert.deepEqual(calls, ['Para one.', 'Para two before tool.', 'Para four.'])
})

test('translator ignores placeholder API keys like YOUR_* from example configs', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'claude-zh-placeholder-'))
  const configPath = path.join(dir, 'config.json')
  await fsp.writeFile(configPath, JSON.stringify({
    llmProviders: [
      { name: 'groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'YOUR_GROQ_API_KEY', models: [{ id: 'm1' }] },
      { name: 'local', baseUrl: 'http://127.0.0.1:3425/v1', apiKey: 'YOUR_LOCAL_GATEWAY_KEY', models: [{ id: 'm2' }] },
      { name: 'todo', baseUrl: 'https://example.invalid/v1', apiKey: 'CHANGE_ME', models: [{ id: 'm3' }] },
    ],
  }))
  let fetchCalls = 0
  const translator = new Translator({
    configPath,
    enableGoogleFallback: false,
    fetchImpl: async () => {
      fetchCalls += 1
      throw new Error('should not be called')
    },
    log: { warn() {} },
  })
  const desc = await translator.describe()
  assert.equal(desc.available, false)
  assert.equal(desc.providers.every((p) => p.configured === false), true)
  await assert.rejects(() => translator.outgoing('你好'), (err) => err instanceof TranslationError)
  assert.equal(fetchCalls, 0)
})

test('translator falls back to Google free gtx and clients5 when no LLM key is configured', async () => {
  const configPath = await tempConfig({ llmProviders: [], mt: { google: { enabled: true } } })
  const seenUrls = []
  const translator = new Translator({
    configPath,
    fetchImpl: async (url) => {
      seenUrls.push(String(url))
      if (String(url).includes('translate.googleapis.com')) {
        return new Response(JSON.stringify([[['Hello ', '你好'], ['world', '世界']]]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error('unexpected url')
    },
    log: { warn() {} },
  })
  const desc = await translator.describe()
  assert.equal(desc.available, true)
  assert.equal(desc.llmAvailable, false)
  assert.equal(desc.googleFallback, true)
  const out = await translator.outgoing('你好世界')
  assert.equal(out.provider, 'google-gtx')
  assert.equal(out.text, 'Hello world')
  assert.equal(seenUrls.length, 1)

  // Fall back to clients5 when gtx fails
  const translator2 = new Translator({
    configPath,
    fetchImpl: async (url) => {
      if (String(url).includes('translate.googleapis.com')) return new Response('blocked', { status: 503 })
      if (String(url).includes('clients5.google.com')) {
        return new Response(JSON.stringify(['你好，世界']), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error('unexpected url')
    },
    log: { warn() {} },
  })
  const inc = await translator2.incoming('Hello world')
  assert.equal(inc.provider, 'google-clients5')
  assert.equal(inc.text, '你好，世界')

  // Disabled via config
  const disabledPath = await tempConfig({ llmProviders: [], mt: { google: { enabled: false } } })
  const translator3 = new Translator({
    configPath: disabledPath,
    fetchImpl: async () => { throw new Error('must not call network') },
    log: { warn() {} },
  })
  assert.equal((await translator3.describe()).available, false)
  await assert.rejects(() => translator3.outgoing('你好'), (err) => err instanceof TranslationError)
})