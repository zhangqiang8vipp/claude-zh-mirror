import { memo, type MouseEvent } from 'react'
import { toast } from 'sonner'
import { Streamdown } from 'streamdown'
import { code as codePlugin } from '@streamdown/code'
import { mermaid as mermaidPlugin } from '@streamdown/mermaid'
import { math as mathPlugin } from '@streamdown/math'
import { cjk as cjkPlugin } from '@streamdown/cjk'
import 'streamdown/styles.css'
import 'katex/dist/katex.min.css'
import { openUrlInWslChrome, readLinkOpenMode } from '../lib/desktop'
import { cn } from '../lib/utils'

const plugins = {
  code: codePlugin,
  mermaid: mermaidPlugin,
  math: mathPlugin,
  cjk: cjkPlugin,
}

interface MarkdownViewProps {
  text: string
  streaming?: boolean
  className?: string
}

function isLocalHostname(hostname: string) {
  const host = hostname.toLowerCase()
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host.endsWith('.localhost')
}

export const MarkdownView = memo(function MarkdownView({ text, streaming = false, className }: MarkdownViewProps) {
  if (!text) return null

  function handleLinkClick(event: MouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.button !== 0) return
    const target = event.target as HTMLElement | null
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!anchor || anchor.hasAttribute('download')) return
    const rawHref = anchor.getAttribute('href') || ''
    if (!rawHref || rawHref.startsWith('#')) return
    let url: URL
    try {
      url = new URL(rawHref, window.location.href)
    } catch {
      return
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return
    // Local dev servers on the Windows host are not reachable from inside WSL; leave those to the host.
    if (isLocalHostname(url.hostname)) return
    event.preventDefault()
    event.stopPropagation()
    const mode = readLinkOpenMode()
    void openUrlInWslChrome(url.href, mode)
      .then(() => toast.success(`已在 WSL 美区浏览器打开：${url.hostname}`))
      .catch((error) => toast.error(error instanceof Error ? error.message : 'WSL 美区浏览器打开失败'))
  }

  return (
    <div className={cn('markdown-body', streaming && 'is-streaming', className)} onClickCapture={handleLinkClick}>
      <Streamdown
        mode={streaming ? 'streaming' : 'static'}
        parseIncompleteMarkdown
        isAnimating={streaming}
        plugins={plugins}
        controls={{ code: true, table: true, mermaid: true }}
        codeBlockMaxHeight={520}
        tableMaxHeight={420}
        linkSafety={{ enabled: true }}
      >
        {text}
      </Streamdown>
    </div>
  )
})