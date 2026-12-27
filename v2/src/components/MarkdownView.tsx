import { memo, useEffect, useMemo, useRef, useState, type ComponentProps, type MouseEvent } from 'react'
import { toast } from 'sonner'
import { Streamdown, type AnimateOptions } from 'streamdown'
import { code as codePlugin } from '@streamdown/code'
import { cjk as cjkPlugin } from '@streamdown/cjk'
import 'streamdown/styles.css'
import { api } from '../lib/api'
import { openUrlInWslChrome, readLinkOpenMode } from '../lib/desktop'
import { resolveClickedCodePath, type ReplyFileRef } from '../lib/reply-files'
import { useWorkbench } from '../store/useWorkbench'
import { cn } from '../lib/utils'

type StreamdownPlugins = NonNullable<ComponentProps<typeof Streamdown>['plugins']>

const basePlugins: StreamdownPlugins = {
  code: codePlugin,
  cjk: cjkPlugin,
}

let cachedMermaidPlugin: StreamdownPlugins['mermaid'] | null = null
let cachedMathPlugin: StreamdownPlugins['math'] | null = null
let mermaidPromise: Promise<StreamdownPlugins['mermaid'] | null> | null = null
let mathPromise: Promise<StreamdownPlugins['math'] | null> | null = null

const MERMAID_RE = /(?:^|\n)[ \t]*(?:`{3,}|~{3,})\s*mermaid\b/i
const MATH_RE = /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|(?:^|[^\\])\$[^\s$][^$\n]*\$/m

function loadMermaidPlugin(): Promise<StreamdownPlugins['mermaid'] | null> {
  if (cachedMermaidPlugin) return Promise.resolve(cachedMermaidPlugin)
  if (!mermaidPromise) {
    mermaidPromise = import('@streamdown/mermaid')
      .then((mod) => {
        cachedMermaidPlugin = mod.mermaid
        return cachedMermaidPlugin
      })
      .catch(() => null)
  }
  return mermaidPromise
}

function loadMathPlugin(): Promise<StreamdownPlugins['math'] | null> {
  if (cachedMathPlugin) return Promise.resolve(cachedMathPlugin)
  if (!mathPromise) {
    mathPromise = Promise.all([import('@streamdown/math'), import('katex/dist/katex.min.css')])
      .then(([mod]) => {
        cachedMathPlugin = mod.math
        return cachedMathPlugin
      })
      .catch(() => null)
  }
  return mathPromise
}

const STREAM_ANIMATE: AnimateOptions = {
  animation: 'fadeIn',
  duration: 160,
  easing: 'ease-out',
  maxBacklogMs: 220,
  sep: 'word',
  stagger: 16,
}

const STATIC_CONTROLS = { code: true, table: true, mermaid: true } as const
const LINK_SAFETY = { enabled: true } as const

function isLocalHostname(hostname: string) {
  const host = hostname.toLowerCase()
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host.endsWith('.localhost')
}

function blockRemoteMarkdownImages(url: string, key: string): string {
  if (key !== 'src') return url
  const trimmed = String(url || '').trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:') || (trimmed.startsWith('/') && !trimmed.startsWith('//'))) {
    return trimmed
  }
  try {
    const parsed = new URL(trimmed, window.location.href)
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && isLocalHostname(parsed.hostname)) {
      return parsed.href
    }
  } catch {
    return ''
  }
  return ''
}

/**
 * Split streaming Markdown into immutable completed top-level blocks plus the active tail.
 * Each completed block stays memoized individually so incremental streaming stays O(1) per frame
 * instead of re-parsing the entire prefix whenever a new paragraph closes.
 */
function splitStableMarkdownBlocks(text: string): { blocks: string[]; tail: string } {
  if (!text) return { blocks: [], tail: '' }
  const lines = text.split('\n')
  const blocks: string[] = []
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  let blockStart = 0
  let offset = 0
  let prevBlank = false

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const lineEnd = offset + line.length + (i < lines.length - 1 ? 1 : 0)
    const trimmed = line.trim()

    if (!inFence) {
      const open = line.match(/^\s*(`{3,}|~{3,})/)
      if (open) {
        inFence = true
        fenceChar = open[1][0]
        fenceLen = open[1].length
        prevBlank = false
        offset = lineEnd
        continue
      }
      const isBlank = trimmed === ''
      if (isBlank && !prevBlank && i < lines.length - 1) {
        const prevLine = i > 0 ? lines[i - 1] : ''
        // Keep table blocks atomic while rows are still arriving.
        if (!/^\s*\|/.test(prevLine)) {
          const chunk = text.slice(blockStart, lineEnd)
          if (chunk.trim()) blocks.push(chunk)
          blockStart = lineEnd
        }
      }
      prevBlank = isBlank
    } else {
      const close = line.match(/^\s*(`{3,}|~{3,})\s*$/)
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        inFence = false
        prevBlank = false
      }
    }
    offset = lineEnd
  }

  return { blocks, tail: text.slice(blockStart) }
}

const StaticMarkdownChunk = memo(function StaticMarkdownChunk({
  text,
  plugins,
}: {
  text: string
  plugins: StreamdownPlugins
}) {
  if (!text) return null
  return (
    <Streamdown
      mode="static"
      isAnimating={false}
      plugins={plugins}
      controls={STATIC_CONTROLS}
      codeBlockMaxHeight={520}
      tableMaxHeight={420}
      linkSafety={LINK_SAFETY}
      urlTransform={blockRemoteMarkdownImages}
    >
      {text}
    </Streamdown>
  )
})

interface MarkdownViewProps {
  text: string
  streaming?: boolean
  className?: string
  baseDir?: string
  knownRefs?: readonly ReplyFileRef[]
  existingPaths?: ReadonlySet<string>
}


export const MarkdownView = memo(function MarkdownView({
  text,
  streaming = false,
  className,
  baseDir,
  knownRefs,
  existingPaths,
}: MarkdownViewProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const openFile = useWorkbench((state) => state.openFile)
  const setInspectorOpen = useWorkbench((state) => state.setInspectorOpen)
  const sessionCwd = useWorkbench((state) => state.session?.cwd || '/home/claude')
  const effectiveBaseDir = baseDir || sessionCwd
  const needsMermaid = Boolean(text && MERMAID_RE.test(text))
  const needsMath = Boolean(text && MATH_RE.test(text))
  const [, setPluginTick] = useState(0)

  useEffect(() => {
    const root = rootRef.current
    if (!root || streaming || !existingPaths || existingPaths.size === 0 || !knownRefs?.length) return
    const codes = root.querySelectorAll('code')
    for (const el of codes) {
      if (el.closest('pre')) continue
      const resolved = resolveClickedCodePath(el.textContent || '', knownRefs, effectiveBaseDir)
      const matched = Boolean(resolved && existingPaths.has(resolved))
      el.classList.toggle('is-file-ref', matched)
      if (matched && resolved) {
        el.title = `点击预览 ${resolved}（Ctrl+点击在资源管理器定位）`
      } else if (el.getAttribute('title')?.startsWith('点击预览 ')) {
        el.removeAttribute('title')
      }
    }
  }, [text, streaming, knownRefs, existingPaths, effectiveBaseDir])

  useEffect(() => {
    let active = true
    const pending: Array<Promise<unknown>> = []
    if (needsMermaid && !cachedMermaidPlugin) pending.push(loadMermaidPlugin())
    if (needsMath && !cachedMathPlugin) pending.push(loadMathPlugin())
    if (!pending.length) return
    void Promise.all(pending).then(() => {
      if (active) setPluginTick((tick) => tick + 1)
    })
    return () => {
      active = false
    }
  }, [needsMermaid, needsMath])

  const plugins = useMemo<StreamdownPlugins>(() => {
    const next: StreamdownPlugins = { ...basePlugins }
    if (needsMermaid && cachedMermaidPlugin) next.mermaid = cachedMermaidPlugin
    if (needsMath && cachedMathPlugin) next.math = cachedMathPlugin
    return next
    // Re-evaluate once lazy plugins resolve into module-level cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsMermaid, needsMath, cachedMermaidPlugin, cachedMathPlugin])

  const split = useMemo(
    () => (streaming ? splitStableMarkdownBlocks(text) : { blocks: [], tail: '' }),
    [text, streaming],
  )

  if (!text) return null

  function openResolvedPath(resolved: string, modKey: boolean) {
    void api
      .statFiles([resolved])
      .then((res) => {
        const hit = res.items?.find((item) => item.path === resolved && item.exists)
        if (!hit) {
          toast.error(`文件不存在：${resolved}`)
          return
        }
        if (modKey || hit.kind === 'directory') {
          void api
            .revealFile(resolved, 'reveal')
            .catch((error) => toast.error(error instanceof Error ? error.message : '打开资源管理器失败'))
          return
        }
        setInspectorOpen(true)
        void openFile(resolved)
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : '读取路径失败'))
  }

  function handleLinkClick(event: MouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.button !== 0) return
    const target = event.target as HTMLElement | null
    const codeEl = target?.closest?.('code') as HTMLElement | null
    if (codeEl && !codeEl.closest('pre') && !streaming) {
      const rawCode = codeEl.textContent || ''
      const resolved = resolveClickedCodePath(rawCode, knownRefs || [], effectiveBaseDir)
      if (resolved && (codeEl.classList.contains('is-file-ref') || rawCode.trim().startsWith('/'))) {
        event.preventDefault()
        event.stopPropagation()
        openResolvedPath(resolved, event.ctrlKey || event.metaKey)
        return
      }
    }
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
    <div ref={rootRef} className={cn('markdown-body', streaming && 'is-streaming', className)} onClickCapture={handleLinkClick}>
      {!streaming ? (
        <StaticMarkdownChunk text={text} plugins={plugins} />
      ) : (
        <>
          {split.blocks.map((block, index) => (
            <StaticMarkdownChunk key={index} text={block} plugins={plugins} />
          ))}
          {split.tail && (
            <Streamdown
              mode="streaming"
              parseIncompleteMarkdown
              isAnimating
              animated={STREAM_ANIMATE}
              plugins={plugins}
              controls={STATIC_CONTROLS}
              codeBlockMaxHeight={520}
              tableMaxHeight={420}
              linkSafety={LINK_SAFETY}
              urlTransform={blockRemoteMarkdownImages}
            >
              {split.tail}
            </Streamdown>
          )}
        </>
      )}
    </div>
  )
})
