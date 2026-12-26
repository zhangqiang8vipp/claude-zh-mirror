/**
 * Manual end-to-end smoke test against a running local server.
 * IMPORTANT: prompts sent to the real Claude CLI must stay pure English.
 */
const base = process.env.CLAUDE_ZH_V2_URL || 'http://127.0.0.1:18780'
const prompt = process.env.CLAUDE_ZH_V2_SMOKE_PROMPT || 'Reply with exactly OK and nothing else.'

function log(...args) {
  console.log('[smoke]', ...args)
}

const created = await fetch(`${base}/api/sessions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ title: 'E2E smoke', cwd: '/home/claude', permissionMode: 'plan' }),
}).then((r) => r.json())
if (!created.ok) throw new Error(`create failed: ${JSON.stringify(created)}`)
const sessionId = created.session.id
log('session', sessionId)

const events = []
let resolveDone
const done = new Promise((resolve) => {
  resolveDone = resolve
})

const controller = new AbortController()
const ssePromise = (async () => {
  const response = await fetch(`${base}/api/sessions/${sessionId}/events`, { signal: controller.signal })
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { value, done: streamDone } = await reader.read()
      if (streamDone) break
      buffer += decoder.decode(value, { stream: true })
      let index
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const dataLine = frame
          .split('\n')
          .find((line) => line.startsWith('data: '))
        if (!dataLine) continue
        const event = JSON.parse(dataLine.slice(6))
        events.push(event.type)
        if (event.type === 'assistant.delta') process.stdout.write(event.text)
        if (event.type === 'assistant.completed') log('\nassistant.completed', event.message.status, JSON.stringify(event.message.textEn))
        if (event.type === 'translation.completed') {
          log('translation.completed', event.status, JSON.stringify(event.textZh))
          resolveDone(event)
        }
      }
    }
  } catch (error) {
    if (error.name !== 'AbortError') throw error
  }
})()

// Let SSE connect before posting the turn.
await new Promise((resolve) => setTimeout(resolve, 150))
const post = await fetch(`${base}/api/sessions/${sessionId}/messages`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: prompt }),
}).then((r) => r.json())
if (!post.ok) throw new Error(`send failed: ${JSON.stringify(post)}`)

const timeout = setTimeout(() => resolveDone({ status: 'timeout' }), 120_000)
const result = await done
clearTimeout(timeout)
controller.abort()
await ssePromise

const final = await fetch(`${base}/api/sessions/${sessionId}`).then((r) => r.json())
const assistant = final.session.messages.find((message) => message.role === 'assistant')
log('final', {
  sessionStatus: final.session.status,
  assistantStatus: assistant?.status,
  textEn: assistant?.textEn,
  textZh: assistant?.textZh,
  translationStatus: assistant?.translationStatus,
  claudeSessionId: final.session.claudeSessionId,
  eventTypes: [...new Set(events)],
})
if (result.status === 'timeout' || assistant?.status !== 'completed') process.exitCode = 1