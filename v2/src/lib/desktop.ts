export interface DesktopSession {
  uuid: string
  name?: string
  nameZh?: string
  updated_at?: string | null
  created_at?: string | null
  message_count?: number
  [key: string]: unknown
}

export interface DesktopBlock {
  type: string
  lead?: string
  body?: string
  zhLead?: string
  zhBody?: string
  level?: number
  lang?: string
  text?: string
  ordered?: boolean
  items?: Array<{ lead?: string; body?: string; zhLead?: string; zhBody?: string }>
  header?: Array<{ body?: string; zhBody?: string }>
  rows?: Array<Array<{ body?: string; zhBody?: string }>>
  align?: Array<string | undefined>
  [key: string]: unknown
}

export interface DesktopMessage {
  id?: string
  role: 'user' | 'assistant'
  zhText?: string
  enText?: string
  blocks?: DesktopBlock[]
  rawEn?: string
  ts?: number
  history?: boolean
  streaming?: boolean
  _pending?: boolean
  [key: string]: unknown
}

export type DesktopScreenScale = 'fit' | 'actual'
export type DesktopClaudeMode = 'chat' | 'code'
export type DesktopGrabMode = 'off' | 'hybrid' | 'a11y' | 'auto-copy' | 'ocr' | 'sse' | 'vision' | 'rapid+llm' | 'rapid'
export type DesktopTypeSpeed = 'slow' | 'natural' | 'fast'
export type DesktopSendMode = 'bg-x99' | 'wsl-type' | 'clipboard'
export type DesktopLinkOpenMode = 'wsl' | 'wsl-cdp'

export interface DesktopSidebarHistory {
  pinned: string[]
  recents: string[]
}

export interface DesktopX99Meta {
  ok?: boolean
  a11yEnabled?: boolean
  a11yDisabled?: boolean
  mode: DesktopClaudeMode | null
  folder: string | null
  model: string | null
  permissionMode: string | null
  account: string | null
  sidebar: DesktopSidebarHistory
  checkedAt?: number | null
}

export interface DesktopEnvItem {
  id: string
  name: string
  ok: boolean
  detail: string
  /** Present on optional/on-demand items: off = not started by choice, warn = started with issue. */
  active?: boolean
  state?: 'ok' | 'warn' | 'off'
}

export interface DesktopEnvReport {
  ok: boolean
  passed: number
  total: number
  items: DesktopEnvItem[]
  optional?: DesktopEnvItem[]
}

export interface DesktopAiTopic {
  ok?: boolean
  zhPrompt?: string
  source?: string
  sourceTitle?: string
  sourceUrl?: string
  error?: string
}

export interface DesktopLiveOcrLineRect {
  x0: number
  y0: number
  x1: number
  y1: number
  patch?: string
}

export interface DesktopLiveOcrItem {
  id?: string
  text: string
  zh: string
  x0: number
  y0: number
  x1: number
  y1: number
  lineCount?: number
  lineHeight?: number
  hasBullet?: boolean
  isBody?: boolean
  isHeading?: boolean
  layoutLabel?: string
  colRightEdge?: number
  lineRects?: DesktopLiveOcrLineRect[]
  bg?: string
  fg?: string
}

export interface DesktopLiveOcrState {
  width: number
  height: number
  engine: string
  elapsedMs: number
  pending: number
  error: string | null
  items: DesktopLiveOcrItem[]
}

export interface DesktopBridgeStatus {
  ready: boolean
  vncOk: boolean
  sseOk: boolean
  controlOk: boolean
  attempted?: boolean
  starting?: boolean
  checked?: boolean
  error?: string | null
}

export interface DesktopRuntimeStatus {
  state?: string
  detail?: string
  ts?: number
}

export interface DesktopSessionsPayload {
  ok?: boolean
  online?: boolean
  a11yEnabled?: boolean
  a11yDisabled?: boolean
  activeUuid?: string | null
  activeTitle?: string | null
  error?: string | null
  conversations?: DesktopSession[]
  desktop?: { active_title?: string; running?: boolean; x99_ok?: boolean }
}

export async function desktopRequest<T>(url: string, init?: RequestInit, timeoutMs = 60_000): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        ...(init?.body ? { 'content-type': 'application/json' } : {}),
        ...(init?.headers || {}),
      },
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('请求超时，请确认桌面桥与 :99 是否就绪')
    }
    throw new Error(error instanceof Error ? error.message : '无法连接本地服务')
  } finally {
    clearTimeout(timer)
  }
  const text = await response.text()
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { error: text.slice(0, 200) }
    }
  }
  if (!response.ok) {
    const message = (data as { error?: string } | null)?.error || `请求失败 (${response.status})`
    throw new Error(message)
  }
  return data as T
}

function cellText(cell: { body?: string; zhBody?: string } | undefined, zh: boolean) {
  const raw = zh ? cell?.zhBody || cell?.body : cell?.body
  return String(raw || '')
    .replace(/\|/g, '\\|')
    .replace(/\s*\n\s*/g, ' ')
    .trim()
}

export function blocksHaveZh(blocks?: DesktopBlock[] | null) {
  if (!Array.isArray(blocks)) return false
  return blocks.some((block) => {
    if (!block) return false
    if (block.type === 'code') return false
    if (block.zhBody || block.zhLead) return true
    if (block.type === 'list' && (block.items || []).some((item) => item?.zhBody || item?.zhLead)) return true
    if ((block.header || []).some((cell) => cell?.zhBody)) return true
    if ((block.rows || []).some((row) => (row || []).some((cell) => cell?.zhBody))) return true
    return false
  })
}

/** Convert legacy server.js markdown blocks into readable Markdown for Streamdown. */
export function renderBlocksMarkdown(blocks: DesktopBlock[] | undefined | null, zh: boolean) {
  if (!Array.isArray(blocks) || !blocks.length) return ''
  const out: string[] = []
  for (const block of blocks) {
    if (!block) continue
    const lead = zh ? block.zhLead || block.lead || '' : block.lead || ''
    const body = zh ? block.zhBody || block.body || '' : block.body || ''
    switch (block.type) {
      case 'code': {
        const lang = block.lang || ''
        out.push(`\`\`\`${lang}\n${String(block.text || '')}\n\`\`\``)
        break
      }
      case 'heading': {
        const hashes = '#'.repeat(Math.min(6, Math.max(1, Number(block.level) || 2)))
        out.push(`${hashes} ${body}`)
        break
      }
      case 'quote': {
        out.push(
          String(body || '')
            .split('\n')
            .map((line) => `> ${line}`)
            .join('\n'),
        )
        break
      }
      case 'list': {
        const lines = (block.items || []).map((item, index) => {
          const itemLead = zh ? item?.zhLead || item?.lead || '' : item?.lead || ''
          const itemBody = zh ? item?.zhBody || item?.body || '' : item?.body || ''
          const prefix = block.ordered ? `${index + 1}. ` : '- '
          return `${prefix}${itemLead ? `**${itemLead}** ` : ''}${itemBody}`
        })
        if (lines.length) out.push(lines.join('\n'))
        break
      }
      case 'table': {
        const header = block.header || []
        const rows = block.rows || []
        const renderRow = (cells: Array<{ body?: string; zhBody?: string }>) =>
          `| ${cells.map((cell) => cellText(cell, zh)).join(' | ')} |`
        const lines: string[] = []
        if (header.length) {
          lines.push(renderRow(header))
          const aligns = header.map((_, index) => {
            const align = block.align?.[index]
            if (align === 'center') return ':---:'
            if (align === 'right') return '---:'
            if (align === 'left') return ':---'
            return '---'
          })
          lines.push(`| ${aligns.join(' | ')} |`)
        }
        for (const row of rows) lines.push(renderRow(row))
        if (lines.length) out.push(lines.join('\n'))
        break
      }
      default: {
        const text = `${lead ? `**${lead}** ` : ''}${body}`.trim()
        if (text) out.push(text)
      }
    }
  }
  return out.join('\n\n').trim()
}

export function messageText(message: DesktopMessage, lang: 'zh' | 'en') {
  if (message.role === 'user') {
    const zhText = String(message.zhText || '')
    const enText = String(message.enText || '')
    return lang === 'zh' ? zhText || enText : enText || zhText
  }
  const blocks = message.blocks
  const raw = String(message.rawEn || '')
  const blocksWithZh = blocksHaveZh(blocks)
  if (lang === 'zh') {
    const zhMarkdown = blocksWithZh ? renderBlocksMarkdown(blocks, true) : ''
    if (zhMarkdown) return zhMarkdown
    return renderBlocksMarkdown(blocks, false) || raw
  }
  return renderBlocksMarkdown(blocks, false) || raw
}

export function messageTranslationReady(message: DesktopMessage) {
  if (message.role === 'user') return Boolean(String(message.zhText || '').trim())
  if (message.blocks && blocksHaveZh(message.blocks)) return true
  const raw = String(message.rawEn || '').trim()
  if (!raw) return true
  // Mirror the legacy server's auto-translation gate: short / non-English replies are left as-is.
  const latin = (raw.match(/[A-Za-z]/g) || []).length
  const cjk = (raw.match(/[\u4e00-\u9fff]/g) || []).length
  return !(latin >= 6 && latin > cjk * 2)
}

export function formatDesktopTime(value?: string | null) {
  if (!value) return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export function buildVncUrl(nonce: number, scale: DesktopScreenScale = 'fit') {
  // fit: noVNC scales the whole 1600x900 canvas into the pane.
  // actual: 1:1 pixels; the screen stays still and is panned only by wheel/scrollbar,
  // so pointer coordinates under the cursor never drift before a click.
  return `http://127.0.0.1:6080/vnc_clean.html?scale=${scale === 'fit' ? 'true' : 'false'}&compression=0&quality=9&v=hwcursor3&t=${nonce}`
}

const LINK_OPEN_MODE_KEY = 'claude-zh-link-open-mode'

export function readLinkOpenMode(): DesktopLinkOpenMode {
  try {
    return localStorage.getItem(LINK_OPEN_MODE_KEY) === 'wsl-cdp' ? 'wsl-cdp' : 'wsl'
  } catch {
    return 'wsl'
  }
}

export function saveLinkOpenMode(mode: DesktopLinkOpenMode) {
  try {
    localStorage.setItem(LINK_OPEN_MODE_KEY, mode)
  } catch {
    // ignore persistence failures
  }
}

/** Ask the legacy bridge to open a URL in the WSL US Chrome profile (never the Windows host browser). */
export async function openUrlInWslChrome(url: string, mode: DesktopLinkOpenMode = readLinkOpenMode()) {
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('只支持打开 http/https 链接')
  }
  return openWslChromeWindow({ mode: mode === 'wsl-cdp' ? 'cdp' : 'normal', url: parsed.href, openChecks: false })
}

export async function openWslChromeWindow(options: { mode?: 'normal' | 'cdp'; openChecks?: boolean; url?: string }) {
  const data = await desktopRequest<{ ok?: boolean; error?: string; chromePort?: number; alreadyRunning?: boolean }>(
    '/api/desktop/action/open-wsl-chrome',
    {
      method: 'POST',
      body: JSON.stringify({
        mode: options.mode || 'normal',
        openChecks: Boolean(options.openChecks),
        ...(options.url ? { url: options.url } : {}),
      }),
    },
    45_000,
  )
  if (!data || data.ok === false) throw new Error(data?.error || 'WSL 美区浏览器打开失败')
  return data
}

export async function fetchDesktopAiTopic(): Promise<Required<Pick<DesktopAiTopic, 'zhPrompt'>> & DesktopAiTopic> {
  const data = await desktopRequest<DesktopAiTopic>('/api/desktop/action/ai-topic', { method: 'POST', body: '{}' }, 60_000)
  if (!data || data.ok === false || !String(data.zhPrompt || '').trim()) {
    throw new Error(data?.error || '抓取 AI 热点失败')
  }
  return { ...data, zhPrompt: String(data.zhPrompt).trim() }
}

export async function closeWslChromeWindow() {
  const data = await desktopRequest<{ ok?: boolean; error?: string }>(
    '/api/desktop/action/close-wsl-chrome',
    { method: 'POST', body: '{}' },
    30_000,
  )
  if (!data || data.ok === false) throw new Error(data?.error || '关闭 WSL Chrome 失败')
  return data
}

export async function setDesktopServices(action: 'start' | 'stop', options?: { source?: 'user' | 'auto' }) {
  const data = await desktopRequest<{
    ok?: boolean
    action?: string
    skipped?: string
    error?: string
    status?: { ready?: boolean; vncOk?: boolean; sseOk?: boolean; controlOk?: boolean }
  }>(
    '/api/desktop/services',
    { method: 'POST', body: JSON.stringify({ action, ...(options?.source ? { source: options.source } : {}) }) },
    action === 'start' ? 25_000 : 12_000,
  )
  if (!data || data.ok === false) {
    throw new Error(data?.error || (action === 'stop' ? '关闭 noVNC 与桥接超时' : '启动 noVNC 与桥接超时'))
  }
  return data
}

export interface WslgViewerStatus {
  ok?: boolean
  active?: boolean
  nativeActive?: boolean
  x99Active?: boolean
  vncActive?: boolean
  desktopActive?: boolean
  desktopMode?: 'native' | 'x99' | 'none'
  alreadyRunning?: boolean
  error?: string
}

export async function getWslgViewerStatus() {
  return desktopRequest<WslgViewerStatus>('/api/desktop/wslg-viewer', { method: 'GET' }, 8_000)
}

export async function setWslgViewer(action: 'start' | 'stop') {
  const data = await desktopRequest<WslgViewerStatus>(
    '/api/desktop/wslg-viewer',
    { method: 'POST', body: JSON.stringify({ action }) },
    25_000,
  )
  if (!data || data.ok === false) {
    throw new Error(data?.error || (action === 'stop' ? '关闭 WSLg 窗口失败' : '打开 WSLg 窗口失败'))
  }
  return data
}

export async function setWslgNative(action: 'start' | 'stop') {
  const data = await desktopRequest<WslgViewerStatus>(
    '/api/desktop/wslg-native',
    { method: 'POST', body: JSON.stringify({ action }) },
    35_000,
  )
  if (!data || data.ok === false) {
    throw new Error(data?.error || (action === 'stop' ? '关闭原生 WSLg 窗口失败' : '启动原生 WSLg 窗口失败'))
  }
  return data
}

export async function openWslTerminalWindow() {
  const data = await desktopRequest<{ ok?: boolean; distro?: string; terminal?: string; error?: string }>(
    '/api/desktop/wsl-terminal',
    { method: 'POST', body: '{}' },
    10_000,
  )
  if (!data || data.ok === false) {
    throw new Error(data?.error || '打开 WSL 终端失败')
  }
  return data
}

export interface GpsStatus {
  ok: boolean
  active: boolean
  guardActive: boolean
  geoclueActive: boolean
  scriptInstalled?: boolean
  port?: number | null
  attachedPages: number
  name?: string
  address?: string
  latitude?: number
  longitude?: number
  altitude?: number
  jitterMeters?: number
  accuracyMin?: number
  accuracyMax?: number
  accuracy?: number | null
  restarted?: boolean
  error?: string
}

export interface GpsConfigInput {
  name: string
  address: string
  latitude: number
  longitude: number
  altitude: number
  jitterMeters: number
  accuracyMin: number
  accuracyMax: number
}

export interface DetectedIpGeo {
  ok: boolean
  name: string
  address: string
  city: string
  region: string
  country: string
  postal: string
  timezone: string
  latitude: number
  longitude: number
  error?: string
}

export async function getGpsStatus() {
  return desktopRequest<GpsStatus>('/api/desktop/gps', { method: 'GET' }, 10_000)
}

export async function setGpsSimulation(action: 'start' | 'stop') {
  const data = await desktopRequest<GpsStatus>(
    '/api/desktop/gps',
    { method: 'POST', body: JSON.stringify({ action }) },
    20_000,
  )
  if (!data || data.ok === false) {
    throw new Error(data?.error || (action === 'stop' ? '关闭 GPS 模拟失败' : '开启 GPS 模拟失败'))
  }
  return data
}

export async function saveGpsConfig(input: GpsConfigInput) {
  const data = await desktopRequest<GpsStatus>(
    '/api/desktop/gps/config',
    { method: 'POST', body: JSON.stringify(input) },
    25_000,
  )
  if (!data || data.ok === false) {
    throw new Error(data?.error || '保存 GPS 配置失败')
  }
  return data
}

export async function detectGpsFromExitIp() {
  const data = await desktopRequest<DetectedIpGeo>(
    '/api/desktop/gps/detect-ip',
    { method: 'POST', body: '{}' },
    15_000,
  )
  if (!data || data.ok === false) {
    throw new Error(data?.error || '按出口 IP 查询失败')
  }
  return data
}

export interface DesktopWindowStatus {
  ok: boolean
  wslRunning?: boolean
  windowActive: boolean
  vncState: string
  novncActive: boolean
  sseActive: boolean
  controlActive: boolean
  error?: string
}

export async function fetchDesktopWindowStatus(): Promise<DesktopWindowStatus> {
  const data = await desktopRequest<DesktopWindowStatus>('/api/desktop/window/status', undefined, 10_000)
  if (!data || data.ok === false) {
    throw new Error(data?.error || '读取桌面窗口状态失败')
  }
  return data
}

export async function controlDesktopWindow(action: 'start' | 'stop' | 'restart'): Promise<DesktopWindowStatus> {
  const data = await desktopRequest<DesktopWindowStatus>(
    '/api/desktop/window',
    { method: 'POST', body: JSON.stringify({ action }) },
    30_000,
  )
  if (!data || data.ok === false) {
    throw new Error(data?.error || '操作 Claude 桌面窗口失败')
  }
  return data
}

export async function fetchDesktopEnvReport(): Promise<DesktopEnvReport> {
  const data = await desktopRequest<DesktopEnvReport>('/api/desktop/action/env-check', undefined, 120_000)
  if (!data || !Array.isArray(data.items)) throw new Error('环境体检返回格式异常')
  return data
}

export async function runDesktopEnvInit(mode: 'sync' | 'full') {
  const query = mode === 'sync' ? '?mode=sync' : ''
  const data = await desktopRequest<{ ok?: boolean; mode?: string; out?: string; err?: string; error?: string }>(
    `/api/desktop/action/env-init${query}`,
    { method: 'POST', body: '{}' },
    240_000,
  )
  if (!data || data.ok === false) {
    throw new Error(String(data?.err || data?.error || '').trim().slice(0, 240) || '环境初始化失败')
  }
  return data
}

export async function resetDesktopDeviceProfile() {
  const data = await desktopRequest<{
    ok?: boolean
    error?: string
    oldHostname?: string
    newHostname?: string
    newMachineId?: string
    servicesReady?: boolean
  }>('/api/desktop/action/device-reset', { method: 'POST', body: '{}' }, 240_000)
  if (!data || data.ok === false) throw new Error(data?.error || '重置设备身份失败')
  return data
}