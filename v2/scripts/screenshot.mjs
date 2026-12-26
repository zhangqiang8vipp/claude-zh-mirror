/**
 * Capture a local UI screenshot through Chrome DevTools Protocol.
 * Usage: node scripts/screenshot.mjs <url> <out.png> [width] [height] [waitMs] [jsToEvaluate]
 */
import { spawn } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const url = process.argv[2] || 'http://127.0.0.1:18780/'
const out = process.argv[3] || path.join(os.tmpdir(), 'claude-zh-v2.png')
const width = Number(process.argv[4] || 1440)
const height = Number(process.argv[5] || 900)
const waitMs = Number(process.argv[6] || 5500)
const evaluateJs = process.argv[7] || ''
const chromeCandidates = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean)
let chromePath = null
for (const candidate of chromeCandidates) {
  try {
    await fsp.access(candidate)
    chromePath = candidate
    break
  } catch {}
}
if (!chromePath) throw new Error('Chrome/Edge executable not found')

const port = 9340 + Math.floor(Math.random() * 100)
const profile = await fsp.mkdtemp(path.join(os.tmpdir(), 'claude-zh-shot-'))
const chrome = spawn(
  chromePath,
  [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    `--window-size=${width},${height}`,
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ],
  { stdio: 'ignore', windowsHide: true },
)

const base = `http://127.0.0.1:${port}`
async function waitForDebugger() {
  for (let i = 0; i < 60; i++) {
    try {
      const response = await fetch(`${base}/json/version`)
      if (response.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error('Chrome debugger did not start')
}

try {
  await waitForDebugger()
  const target = await fetch(`${base}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' }).then((r) => r.json())
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  let id = 0
  const pending = new Map()
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) reject(new Error(message.error.message))
      else resolve(message.result)
    }
  })
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const callId = ++id
      pending.set(callId, { resolve, reject })
      ws.send(JSON.stringify({ id: callId, method, params }))
    })
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url })
  await new Promise((resolve) => setTimeout(resolve, waitMs))
  if (evaluateJs) {
    const result = await send('Runtime.evaluate', { expression: evaluateJs, awaitPromise: true, returnByValue: true })
    console.log('[evaluate]', result?.result?.value)
    await new Promise((resolve) => setTimeout(resolve, 1200))
  }
  const screenshot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  await fsp.writeFile(out, Buffer.from(screenshot.data, 'base64'))
  console.log(`saved ${out}`)
  ws.close()
} finally {
  chrome.kill()
  await new Promise((resolve) => setTimeout(resolve, 300))
  await fsp.rm(profile, { recursive: true, force: true }).catch(() => {})
}