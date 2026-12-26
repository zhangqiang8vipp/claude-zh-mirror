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
export type DesktopGrabMode = 'off' | 'sse' | 'auto-copy' | 'vision' | 'rapid+llm' | 'rapid'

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
  return `http://127.0.0.1:6080/vnc_clean.html?scale=${scale === 'fit' ? 'true' : 'false'}&compression=0&quality=9&v=hwcursor2&t=${nonce}`
}