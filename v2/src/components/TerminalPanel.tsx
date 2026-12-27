import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, ExternalLink, RotateCw, Search, TerminalSquare, X } from 'lucide-react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { useWorkbench } from '../store/useWorkbench'
import { api } from '../lib/api'
import { cn, copyText } from '../lib/utils'
import { Tooltip } from './ui/Tooltip'

type ConnState = 'connecting' | 'ready' | 'exited' | 'error'

const DARK_THEME = {
  background: '#141210',
  foreground: '#e9e1d5',
  cursor: '#de7953',
  cursorAccent: '#141210',
  selectionBackground: 'rgba(222, 121, 83, 0.3)',
  black: '#2b2622',
  red: '#e2776f',
  green: '#67b685',
  yellow: '#d4a24c',
  blue: '#7aa2d4',
  magenta: '#c58bd6',
  cyan: '#66b9bd',
  white: '#d8cfc2',
  brightBlack: '#7a6d60',
  brightRed: '#f08b83',
  brightGreen: '#86cda0',
  brightYellow: '#e5b866',
  brightBlue: '#93b7e4',
  brightMagenta: '#d6a5e4',
  brightCyan: '#82ced2',
  brightWhite: '#f5efe5',
}

const LIGHT_THEME = {
  background: '#fbf8f1',
  foreground: '#2e261f',
  cursor: '#bd5d3b',
  cursorAccent: '#fbf8f1',
  selectionBackground: 'rgba(189, 93, 59, 0.24)',
  black: '#3b3129',
  red: '#b3453d',
  green: '#2f7a4d',
  yellow: '#996814',
  blue: '#35689a',
  magenta: '#8a4da0',
  cyan: '#287c82',
  white: '#efe7db',
  brightBlack: '#8c7e6f',
  brightRed: '#c75a50',
  brightGreen: '#439260',
  brightYellow: '#b48122',
  brightBlue: '#4d82b5',
  brightMagenta: '#a666bc',
  brightCyan: '#3d979d',
  brightWhite: '#ffffff',
}

/**
 * Embedded WSL terminal using xterm.js + node-pty (through /api/terminal/ws).
 * The PTY runs inside the Windows shell process and launches `wsl.exe -d <distro> --cd <cwd>`;
 * nothing is installed or written inside WSL.
 */
export function TerminalPanel() {
  const session = useWorkbench((state) => state.session)
  const settings = useWorkbench((state) => state.settings)
  const toast = useWorkbench((state) => state.toast)
  const setTerminalOpen = useWorkbench((state) => state.setTerminalOpen)
  const dark = settings?.theme === 'dark'
  const cwd = session?.cwd || settings?.defaultCwd || '/home/claude'
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const [conn, setConn] = useState<ConnState>('connecting')
  const [errorText, setErrorText] = useState('')
  const [generation, setGeneration] = useState(0)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchValue, setSearchValue] = useState('')

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let disposed = false
    setConn('connecting')
    setErrorText('')

    const term = new Terminal({
      fontFamily: '"Anthropic Mono", "Cascadia Code", "JetBrains Mono", Consolas, monospace',
      fontSize: 12,
      lineHeight: 1.2,
      letterSpacing: 0,
      cursorBlink: true,
      cursorStyle: 'bar',
      scrollback: 6000,
      allowTransparency: false,
      theme: useWorkbench.getState().settings?.theme === 'dark' ? DARK_THEME : LIGHT_THEME,
    })
    const fit = new FitAddon()
    const search = new SearchAddon()
    const links = new WebLinksAddon()
    term.loadAddon(fit)
    term.loadAddon(search)
    term.loadAddon(links)
    term.open(host)

    // Seamless clipboard shortcuts: Ctrl+C copies when text is selected (else sends SIGINT),
    // Ctrl+V / Ctrl+Shift+V pastes silently, and right-click copies selection or pastes.
    let lastShortcutPasteAt = 0
    const pasteFromClipboard = async () => {
      try {
        const text = await navigator.clipboard.readText()
        if (text && !disposed) term.paste(text)
      } catch {
        // ignore denied clipboard reads outside WebView2
      }
    }
    const onNativePaste = (event: ClipboardEvent) => {
      if (Date.now() - lastShortcutPasteAt < 180) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    host.addEventListener('paste', onNativePaste, true)
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      const mod = event.ctrlKey || event.metaKey
      if (!mod || event.altKey) return true
      const key = event.key.toLowerCase()
      if (key === 'c') {
        if (event.shiftKey || term.hasSelection()) {
          const sel = term.getSelection()
          if (sel) {
            void copyText(sel)
            if (!event.shiftKey) term.clearSelection()
          }
          event.preventDefault()
          return false
        }
        return true
      }
      if (key === 'v') {
        lastShortcutPasteAt = Date.now()
        event.preventDefault()
        void pasteFromClipboard()
        return false
      }
      return true
    })
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault()
      if (term.hasSelection()) {
        const sel = term.getSelection()
        if (sel) {
          void copyText(sel)
          term.clearSelection()
        }
      } else {
        void pasteFromClipboard()
      }
    }
    host.addEventListener('contextmenu', onContextMenu)

    termRef.current = term
    fitRef.current = fit
    searchRef.current = search

    const fitNow = () => {
      if (disposed) return
      try {
        fit.fit()
      } catch {
        // host may be mid-layout
      }
    }
    fitNow()

    const url = new URL('/api/terminal/ws', window.location.href)
    url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set('cwd', cwd)
    url.searchParams.set('cols', String(Math.max(20, term.cols || 100)))
    url.searchParams.set('rows', String(Math.max(4, term.rows || 28)))
    const ws = new WebSocket(url)
    wsRef.current = ws
    const queue: string[] = []

    ws.onopen = () => {
      if (disposed) return
      for (const data of queue.splice(0)) ws.send(JSON.stringify({ type: 'input', data }))
    }
    ws.onmessage = (event) => {
      if (disposed) return
      let msg: { type?: string; data?: string; message?: string; exitCode?: number }
      try {
        msg = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (msg.type === 'output' && typeof msg.data === 'string') {
        term.write(msg.data)
      } else if (msg.type === 'ready') {
        setConn('ready')
        term.focus()
      } else if (msg.type === 'error') {
        setConn('error')
        setErrorText(msg.message || '终端启动失败')
        term.write(`\r\n\x1b[31m${msg.message || '终端启动失败'}\x1b[0m\r\n`)
      } else if (msg.type === 'exit') {
        setConn('exited')
        term.write(`\r\n\x1b[90m[终端已退出，code ${msg.exitCode ?? 0}]\x1b[0m\r\n`)
      }
    }
    ws.onerror = () => {
      if (disposed) return
      setConn('error')
      setErrorText((prev) => prev || '无法连接本地终端服务')
    }
    ws.onclose = () => {
      if (disposed) return
      setConn((prev) => (prev === 'ready' || prev === 'connecting' ? 'exited' : prev))
    }

    const inputDisposable = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'input', data }))
      else if (ws.readyState === WebSocket.CONNECTING) queue.push(data)
    })

    const observer = new ResizeObserver(() => {
      const prevCols = term.cols
      const prevRows = term.rows
      fitNow()
      if (ws.readyState === WebSocket.OPEN && (term.cols !== prevCols || term.rows !== prevRows)) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }))
      }
    })
    observer.observe(host)

    return () => {
      disposed = true
      host.removeEventListener('paste', onNativePaste, true)
      host.removeEventListener('contextmenu', onContextMenu)
      observer.disconnect()
      inputDisposable.dispose()
      try {
        ws.close()
      } catch {
        // ignore
      }
      if (wsRef.current === ws) wsRef.current = null
      term.dispose()
      if (termRef.current === term) {
        termRef.current = null
        fitRef.current = null
        searchRef.current = null
      }
    }
  }, [cwd, generation])

  // Sync xterm theme synchronously inside React commit so View Transitions capture the updated terminal canvas.
  useLayoutEffect(() => {
    if (termRef.current) termRef.current.options.theme = dark ? DARK_THEME : LIGHT_THEME
  }, [dark])

  async function openExternal() {
    try {
      await api.openExternalTerminal({ sessionId: session?.id, cwd })
      toast('已在独立窗口打开 WSL 终端', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : '打开外部终端失败', 'error')
    }
  }

  function runSearch(direction: 'next' | 'prev') {
    const value = searchValue.trim()
    if (!value) return
    if (direction === 'next') searchRef.current?.findNext(value)
    else searchRef.current?.findPrevious(value)
  }

  return (
    <section className="terminal-panel" aria-label="WSL 终端">
      <header className="terminal-head">
        <div className="terminal-title">
          <TerminalSquare size={14} className="text-[var(--accent)]" />
          <span>WSL 终端</span>
          <Tooltip content={cwd}>
            <code>{cwd}</code>
          </Tooltip>
          <span className={cn('terminal-state', `is-${conn}`)}>
            {conn === 'connecting'
              ? '连接中…'
              : conn === 'ready'
                ? '已连接'
                : conn === 'exited'
                  ? '已退出'
                  : '启动失败'}
          </span>
        </div>
        <div className="terminal-actions">
          {searchOpen && (
            <div className="terminal-search">
              <input
                value={searchValue}
                autoFocus
                placeholder="在终端中查找"
                onChange={(event) => setSearchValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') runSearch(event.shiftKey ? 'prev' : 'next')
                  if (event.key === 'Escape') setSearchOpen(false)
                }}
              />
              <Tooltip content="上一个">
                <button type="button" onClick={() => runSearch('prev')}>
                  <ChevronUp size={12} />
                </button>
              </Tooltip>
              <Tooltip content="下一个">
                <button type="button" onClick={() => runSearch('next')}>
                  <ChevronDown size={12} />
                </button>
              </Tooltip>
            </div>
          )}
          <Tooltip content="在终端中查找">
            <button
              type="button"
              className="mini-icon-btn"
              onClick={() => setSearchOpen((open) => !open)}
            >
              <Search size={13} />
            </button>
          </Tooltip>
          <Tooltip content="重启终端（当前工作目录）">
            <button
              type="button"
              className="mini-icon-btn"
              onClick={() => setGeneration((value) => value + 1)}
            >
              <RotateCw size={13} />
            </button>
          </Tooltip>
          <Tooltip content="在独立窗口中打开 WSL 终端">
            <button type="button" className="mini-icon-btn" aria-label="在独立窗口中打开 WSL 终端" onClick={() => void openExternal()}>
              <ExternalLink size={13} />
            </button>
          </Tooltip>
          <Tooltip content="关闭 WSL 终端">
            <button type="button" className="mini-icon-btn" aria-label="关闭 WSL 终端" onClick={() => setTerminalOpen(false)}>
              <X size={14} />
            </button>
          </Tooltip>
          </div>
      </header>
      {errorText && <div className="terminal-error">{errorText}</div>}
      <div className="terminal-host-wrap">
        <div ref={hostRef} className="terminal-host" />
      </div>
    </section>
  )
}