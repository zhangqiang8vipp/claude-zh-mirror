import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import {
  ArrowDownLeft,
  ExternalLink,
  LoaderCircle,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Monitor,
  Pin,
  PinOff,
  PlugZap,
  RefreshCw,
} from 'lucide-react'
import { useDesktop } from '../../store/useDesktop'
import { buildVncUrl } from '../../lib/desktop'
import { cn } from '../../lib/utils'
import { Button } from '../ui/Button'
import { Tooltip } from '../ui/Tooltip'

function getNativeWebView() {
  return (window as unknown as { chrome?: { webview?: { postMessage?: (msg: unknown) => void } } }).chrome?.webview
}

export function postHostMessage(msg: Record<string, unknown>): boolean {
  const wv = getNativeWebView()
  if (!wv?.postMessage) return false
  wv.postMessage(msg)
  return true
}

const VNC_ORIGIN = 'http://127.0.0.1:6080'
let vncFrameSeq = 0

function isDesktopBusy(state?: string) {
  return state === 'sending' || state === 'switching' || state === 'launching'
}

interface CanvasRect {
  left: number
  top: number
  width: number
  height: number
}

function isValidCanvasRect(rect: unknown): rect is CanvasRect {
  if (!rect || typeof rect !== 'object') return false
  const r = rect as Record<string, unknown>
  return (
    typeof r.left === 'number' &&
    typeof r.top === 'number' &&
    typeof r.width === 'number' &&
    typeof r.height === 'number' &&
    Number.isFinite(r.left) &&
    Number.isFinite(r.top) &&
    r.width > 0 &&
    r.height > 0
  )
}

function requestVncCanvasFrame(
  iframe: HTMLIFrameElement | null,
  timeoutMs = 2000,
): Promise<{ dataUrl: string; width: number; height: number; rect: CanvasRect | null }> {
  return new Promise((resolve, reject) => {
    const win = iframe?.contentWindow
    if (!win) {
      reject(new Error('画面窗口未连接'))
      return
    }
    const id = ++vncFrameSeq
    const timer = window.setTimeout(() => {
      window.removeEventListener('message', onMessage)
      reject(new Error('画面未响应帧读取，请重连 VNC'))
    }, timeoutMs)
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== VNC_ORIGIN || event.source !== win) return
      const data = event.data as {
        type?: string
        id?: number
        ok?: boolean
        width?: number
        height?: number
        rect?: unknown
        dataUrl?: string
        error?: string
      } | null
      if (!data || data.type !== 'mirror-ui:frame' || data.id !== id) return
      window.clearTimeout(timer)
      window.removeEventListener('message', onMessage)
      if (!data.ok || !data.dataUrl) {
        reject(new Error(data.error || 'canvas 尚未就绪'))
        return
      }
      resolve({
        dataUrl: data.dataUrl,
        width: typeof data.width === 'number' && data.width > 0 ? data.width : 1600,
        height: typeof data.height === 'number' && data.height > 0 ? data.height : 900,
        rect: isValidCanvasRect(data.rect) ? data.rect : null,
      })
    }
    window.addEventListener('message', onMessage)
    try {
      win.postMessage({ type: 'mirror-ui:grab-frame', id }, VNC_ORIGIN)
    } catch (error) {
      window.clearTimeout(timer)
      window.removeEventListener('message', onMessage)
      reject(error instanceof Error ? error : new Error('发送帧请求失败'))
    }
  })
}

function useLiveOcrController(
  active: boolean,
  grabMode: string,
  iframeRef: RefObject<HTMLIFrameElement | null>,
  scaleKey: string,
) {
  const pollLiveOcr = useDesktop((state) => state.pollLiveOcr)
  const clearLiveOcr = useDesktop((state) => state.clearLiveOcr)
  const setLiveOcrError = useDesktop((state) => state.setLiveOcrError)
  const [canvasRect, setCanvasRect] = useState<CanvasRect | null>(null)

  useEffect(() => {
    setCanvasRect(null)
  }, [scaleKey])

  useEffect(() => {
    if (!active) {
      setCanvasRect(null)
      if (grabMode !== 'ocr') clearLiveOcr()
      return
    }
    let cancelled = false
    let ticking = false
    const onRectMessage = (event: MessageEvent) => {
      if (event.origin !== VNC_ORIGIN || event.source !== iframeRef.current?.contentWindow) return
      const data = event.data as { type?: string; rect?: unknown } | null
      if (!data || data.type !== 'mirror-ui:canvas-rect' || !isValidCanvasRect(data.rect)) return
      setCanvasRect(data.rect)
    }
    window.addEventListener('message', onRectMessage)
    const tick = async () => {
      if (cancelled || ticking || document.visibilityState === 'hidden') return
      ticking = true
      try {
        const frame = await requestVncCanvasFrame(iframeRef.current, 2000)
        if (cancelled) return
        if (frame.rect) setCanvasRect(frame.rect)
        await pollLiveOcr(frame)
      } catch (error) {
        if (!cancelled) {
          setLiveOcrError(error instanceof Error ? error.message : '读取画面帧失败')
        }
      } finally {
        ticking = false
      }
    }
    void tick()
    const timer = window.setInterval(() => void tick(), 1500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('message', onRectMessage)
    }
  }, [active, grabMode, iframeRef, pollLiveOcr, clearLiveOcr, setLiveOcrError])

  return canvasRect
}

function VncFrame({
  className,
  style,
  iframeRef,
}: {
  className?: string
  style?: CSSProperties
  iframeRef?: RefObject<HTMLIFrameElement | null>
}) {
  const nonce = useDesktop((state) => state.vncNonce)
  const scale = useDesktop((state) => state.screenScale)
  const localRef = useRef<HTMLIFrameElement>(null)
  const frameRef = iframeRef ?? localRef

  useEffect(() => {
    return () => {
      try {
        if (frameRef.current) frameRef.current.src = 'about:blank'
      } catch {
        // ignore unmount cleanup failures
      }
    }
  }, [frameRef])

  return (
    <iframe
      ref={frameRef}
      key={nonce}
      className={cn('desktop-vnc-frame', className)}
      style={style}
      src={buildVncUrl(nonce, scale)}
      title="Claude Desktop :99"
      allow="clipboard-read; clipboard-write"
    />
  )
}

function estimateVisualTextUnits(text: string): number {
  let units = 0
  for (const ch of text) {
    if (/[\u2e80-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/.test(ch)) units += 1.0
    else if (/[A-ZMW]/.test(ch)) units += 0.62
    else if (ch === ' ') units += 0.34
    else units += 0.52
  }
  return units
}

function fitParagraphTypography(
  text: string,
  baseFontPx: number,
  availW: number,
  availH: number,
): { fontPx: number; lineHeight: number } {
  const units = estimateVisualTextUnits(text)
  const usableW = Math.max(40, availW - 4)
  const minFontPx = Math.max(10.5, baseFontPx * 0.86)
  let fontPx = baseFontPx
  const estLines = (fs: number) => Math.max(1, Math.ceil((units * fs) / usableW))

  // Shrink slightly only when Chinese would visibly exceed the English paragraph height.
  while (fontPx > minFontPx && estLines(fontPx) * fontPx * 1.32 > availH + 4) {
    fontPx = Math.max(minFontPx, fontPx - 0.35)
  }
  const lines = estLines(fontPx)
  // Keep line-height within a tight band so sibling paragraphs share one uniform vertical rhythm with airy inter-paragraph gaps.
  const idealLh = availH > 0 ? availH / (lines * fontPx) : 1.36
  const lineHeight = Math.max(1.30, Math.min(1.40, Math.round(idealLh * 100) / 100))
  return { fontPx: Math.round(fontPx * 100) / 100, lineHeight }
}

function DesktopLiveOcrOverlay({
  stageWidth,
  stageHeight,
  screenScale,
  canvasRect,
  offsetLeft = 0,
  offsetTop = 0,
}: {
  stageWidth: number
  stageHeight: number
  screenScale: 'fit' | 'actual'
  canvasRect?: CanvasRect | null
  offsetLeft?: number
  offsetTop?: number
}) {
  const liveOcr = useDesktop((state) => state.liveOcr)
  const frameW = liveOcr.width > 0 ? liveOcr.width : 1600
  const frameH = liveOcr.height > 0 ? liveOcr.height : 900
  let fittedW: number
  let fittedH: number
  let left: number
  let top: number
  if (canvasRect && canvasRect.width > 0 && canvasRect.height > 0) {
    fittedW = canvasRect.width
    fittedH = canvasRect.height
    left = offsetLeft + canvasRect.left
    top = offsetTop + canvasRect.top
  } else if (screenScale === 'actual') {
    fittedW = frameW
    fittedH = frameH
    left = offsetLeft + (stageWidth > frameW ? (stageWidth - frameW) / 2 : 0)
    top = offsetTop + (stageHeight > frameH ? (stageHeight - frameH) / 2 : 0)
  } else {
    const fitScale = Math.min(stageWidth / frameW, stageHeight / frameH)
    fittedW = frameW * fitScale
    fittedH = frameH * fitScale
    left = offsetLeft + (stageWidth - fittedW) / 2
    top = offsetTop + (stageHeight - fittedH) / 2
  }
  const scale = fittedW / frameW

  return (
    <div className="desktop-live-ocr-viewport">
      <div
        className="desktop-live-ocr-overlay"
        style={{ left, top, width: fittedW, height: fittedH }}
      >
        {(() => {
          // Compute a unified body line height from the median of main-content boxes so OCR padding jitter
          // never makes sibling list items ("1.", "2.", "3.", "4.") render in mismatched font sizes.
          const bodyHeights = liveOcr.items
            .filter((it) => it.isBody !== false && it.x0 >= 260 && it.y0 >= 48 && it.y0 <= 740)
            .map((it) =>
              it.lineHeight && it.lineHeight > 0
                ? it.lineHeight
                : Math.max(8, it.y1 - it.y0) / Math.max(1, it.lineCount || 1),
            )
            .sort((a, b) => a - b)
          const medianBodyH = bodyHeights.length
            ? bodyHeights[Math.floor(bodyHeights.length / 2)]
            : 0
          const fallbackKeys = new Map<string, number>()
          const prepared = liveOcr.items.map((item) => {
            const baseKey = item.id || `${Math.round(item.x0 / 8)}:${Math.round(item.y0 / 6)}:${item.text}`
            const dup = fallbackKeys.get(baseKey) || 0
            fallbackKeys.set(baseKey, dup + 1)
            const key = dup > 0 ? `${baseKey}#${dup}` : baseKey
            const boxW = Math.max(12, item.x1 - item.x0)
            const boxH = Math.max(8, item.y1 - item.y0)
            const isParagraph = (item.lineCount || 1) > 1
            const rawLineH =
              item.lineHeight && item.lineHeight > 0 ? item.lineHeight : boxH / Math.max(1, item.lineCount || 1)
            const isBodyBox = item.isBody !== false && item.x0 >= 260 && item.y0 >= 48 && item.y0 <= 740
            const unifiedLineH =
              isBodyBox && medianBodyH > 0 && rawLineH >= medianBodyH * 0.72 && rawLineH <= medianBodyH * 1.32
                ? medianBodyH
                : rawLineH
            const isTopBar = item.y0 < 48
            const fontPx = isBodyBox
              ? Math.max(10, Math.min(17.5, unifiedLineH * scale * 0.66))
              : isTopBar
                ? Math.max(11.5, Math.min(14.5, rawLineH * scale * 0.68))
                : Math.max(10.5, Math.min(14.2, rawLineH * scale * 0.63))
            const masks =
              item.lineRects && item.lineRects.length
                ? item.lineRects
                : [{ x0: item.x0, y0: item.y0, x1: item.x1, y1: item.y1 }]
            return { item, key, boxW, boxH, isParagraph, isBodyBox, fontPx, masks }
          })
          return (
            <>
              {prepared.map(({ item, key, masks }) =>
                masks.map((rect, idx) => {
                  const mx0 = Math.max(0, rect.x0 - 4)
                  const my0 = Math.max(0, rect.y0 - 2.5)
                  const mx1 = Math.min(frameW, rect.x1 + 5)
                  const my1 = Math.min(frameH, rect.y1 + 4.5)
                  const rectStyle: CSSProperties = {
                    left: `${(mx0 / frameW) * 100}%`,
                    top: `${(my0 / frameH) * 100}%`,
                    width: `${Math.max(0.8, ((mx1 - mx0) / frameW) * 100)}%`,
                    height: `${Math.max(1.2, ((my1 - my0) / frameH) * 100)}%`,
                    backgroundColor: rect.patch ? undefined : item.bg || undefined,
                  }
                  if (rect.patch) {
                    return (
                      <img
                        key={`mask:${key}:${idx}`}
                        className="desktop-live-ocr-mask desktop-live-ocr-patch"
                        style={rectStyle}
                        src={rect.patch}
                        alt=""
                        aria-hidden="true"
                        draggable={false}
                      />
                    )
                  }
                  return <div key={`mask:${key}:${idx}`} className="desktop-live-ocr-mask" style={rectStyle} />
                }),
              )}
              {prepared.map(({ item, key, boxW, boxH, isParagraph, fontPx }) => {
                const targetW = isParagraph
                  ? Math.max(boxW, (item.colRightEdge || item.x1) - item.x0)
                  : 0
                const fitted = isParagraph
                  ? fitParagraphTypography(item.zh, fontPx, targetW * scale, boxH * scale)
                  : null
                return (
                  <div
                    key={key}
                    className={cn(
                      'desktop-live-ocr-item',
                      isParagraph && 'is-paragraph',
                      item.isHeading && 'is-heading',
                    )}
                    style={{
                      left: `${(item.x0 / frameW) * 100}%`,
                      top: `${(item.y0 / frameH) * 100}%`,
                      width: isParagraph ? `${Math.min(96, (targetW / frameW) * 100)}%` : undefined,
                      minWidth: isParagraph ? undefined : `${(boxW / frameW) * 100}%`,
                      maxWidth: '96%',
                      height: isParagraph ? undefined : `${Math.max(1.4, (boxH / frameH) * 100)}%`,
                      minHeight: isParagraph ? `${Math.max(2, (boxH / frameH) * 100)}%` : undefined,
                      fontSize: `${item.isHeading ? Math.min(20, fontPx * 1.04) : fitted ? fitted.fontPx : fontPx}px`,
                      lineHeight: fitted ? fitted.lineHeight : undefined,
                      backgroundColor: 'transparent',
                      color: item.fg || undefined,
                    }}
                  >
                    <span style={fitted ? { lineHeight: fitted.lineHeight } : undefined}>{item.zh}</span>
                  </div>
                )
              })}
            </>
          )
        })()}
      </div>
    </div>
  )
}

function DesktopLiveOcrStatusPill() {
  const liveOcr = useDesktop((state) => state.liveOcr)
  const label = liveOcr.error
    ? `译屏异常：${liveOcr.error.slice(0, 28)}`
    : `${liveOcr.engine || 'PP-OCRv6'}${liveOcr.elapsedMs ? ` · ${liveOcr.elapsedMs}ms` : ''}${liveOcr.pending > 0 ? ` · 翻译中 ${liveOcr.pending}` : ''}`
  return (
    <span className={cn('desktop-live-ocr-pill', liveOcr.error && 'is-error')} title={liveOcr.error || '实时译屏引擎状态'}>
      <span className={cn('runtime-dot', liveOcr.error ? 'is-warn' : 'is-ok')} />
      <span>{label}</span>
    </span>
  )
}

/**
 * Single shared action bar for all three :99 views (inline split, expanded overlay, standalone window)
 * so button order, icons, dividers, and muscle memory always match 1:1.
 */
function DesktopScreenActions({
  mode,
  translateMenu,
  refreshBusy,
  onRefresh,
  onPopout,
  onDock,
  onToggleTopmost,
  onExpand,
  onCollapse,
}: {
  mode: 'inline' | 'standalone' | 'expanded'
  translateMenu?: ReactNode
  refreshBusy: boolean
  onRefresh: () => void
  onPopout: () => void
  onDock: () => void
  onToggleTopmost: () => void
  onExpand?: () => void
  onCollapse?: () => void
}) {
  const actionBusy = useDesktop((state) => state.actionBusy)
  const screenTopmost = useDesktop((state) => state.screenTopmost)
  const screenScale = useDesktop((state) => state.screenScale)
  const setScreenScale = useDesktop((state) => state.setScreenScale)
  const quickComposerHotkey = useDesktop((state) => state.quickComposerHotkey)
  const toggleQuickComposer = useDesktop((state) => state.toggleQuickComposer)
  const reconnectVnc = useDesktop((state) => state.reconnectVnc)

  return (
    <div className="desktop-screen-actions">
      <Tooltip content={`呼出快捷桌面输入框 (${quickComposerHotkey})`}>
        <button
          type="button"
          className="icon-btn"
          aria-label="呼出快捷桌面输入框"
          onClick={() => toggleQuickComposer()}
        >
          <MessageSquarePlus size={14} />
        </button>
      </Tooltip>
      {translateMenu}
      <span className="toolbar-divider" aria-hidden="true" />
      <Tooltip content="刷新桌面会话与消息">
        <button
          type="button"
          className="icon-btn"
          aria-label="刷新桌面会话与消息"
          disabled={refreshBusy}
          onClick={onRefresh}
        >
          <RefreshCw size={13} className={cn(refreshBusy && 'animate-spin')} />
        </button>
      </Tooltip>
      <Tooltip content="重连 VNC 服务（重启画面链路）">
        <button
          type="button"
          className="icon-btn"
          aria-label="重连 VNC 服务"
          disabled={actionBusy === 'vnc-restart'}
          onClick={() => void reconnectVnc()}
        >
          {actionBusy === 'vnc-restart' ? <LoaderCircle size={13} className="animate-spin" /> : <PlugZap size={13} />}
        </button>
      </Tooltip>
      <span className="toolbar-divider" aria-hidden="true" />
      <Tooltip
        content={
          screenScale === 'actual'
            ? '当前 1:1 原图（点击切为适应窗口整屏缩放）'
            : '当前适应窗口（点击切为 1:1 原图，位置不漂移）'
        }
      >
        <button
          type="button"
          className={cn('scale-pill-btn', screenScale === 'actual' && 'is-active')}
          aria-label={screenScale === 'actual' ? '切为适应窗口' : '切为 1:1 原图'}
          aria-pressed={screenScale === 'actual'}
          onClick={() => setScreenScale(screenScale === 'fit' ? 'actual' : 'fit')}
        >
          1:1
        </button>
      </Tooltip>
      {mode === 'standalone' ? (
        <>
          <Tooltip content={screenTopmost ? '取消窗口置顶' : '置顶 :99 独立窗口'}>
            <button
              type="button"
              className={cn('icon-btn', screenTopmost && 'is-active')}
              aria-label={screenTopmost ? '取消置顶' : '置顶窗口'}
              aria-pressed={screenTopmost}
              onClick={onToggleTopmost}
            >
              {screenTopmost ? <PinOff size={14} /> : <Pin size={14} />}
            </button>
          </Tooltip>
          <Tooltip content="收回主窗口">
            <button
              type="button"
              className="icon-btn"
              aria-label="收回主窗口"
              onClick={onDock}
            >
              <ArrowDownLeft size={15} />
            </button>
          </Tooltip>
        </>
      ) : (
        <>
          {mode === 'expanded' ? (
            <Tooltip content="收起大屏 (Esc)">
              <button
                type="button"
                className="icon-btn"
                aria-label="收起大屏"
                onClick={onCollapse}
              >
                <Minimize2 size={14} />
              </button>
            </Tooltip>
          ) : (
            <Tooltip content="展开大屏（完整 1600×900）">
              <button
                type="button"
                className="icon-btn"
                aria-label="展开大屏"
                onClick={onExpand}
              >
                <Maximize2 size={14} />
              </button>
            </Tooltip>
          )}
          <Tooltip content="弹出为独立窗口（跟随主程序生命周期，可放副屏）">
            <button
              type="button"
              className="icon-btn"
              aria-label="弹出独立窗口"
              onClick={() => {
                if (mode === 'expanded') onCollapse?.()
                onPopout()
              }}
            >
              <ExternalLink size={14} />
            </button>
          </Tooltip>
        </>
      )}
    </div>
  )
}

export function DesktopScreenPaneView({
  translateMenu,
  standalone = false,
  showStartCta = true,
}: {
  translateMenu?: ReactNode
  standalone?: boolean
  showStartCta?: boolean
}) {
  const bridge = useDesktop((state) => state.bridge)
  const screenExpanded = useDesktop((state) => state.screenExpanded)
  const setScreenExpanded = useDesktop((state) => state.setScreenExpanded)
  const screenPoppedOut = useDesktop((state) => state.screenPoppedOut)
  const quickComposerHotkey = useDesktop((state) => state.quickComposerHotkey)
  const screenScale = useDesktop((state) => state.screenScale)
  const grabMode = useDesktop((state) => state.grabMode)
  const reconnectVnc = useDesktop((state) => state.reconnectVnc)
  const ensureBridge = useDesktop((state) => state.ensureBridge)
  const refreshBridgeStatus = useDesktop((state) => state.refreshBridgeStatus)
  const reloadMessages = useDesktop((state) => state.reloadMessages)
  const refreshSessions = useDesktop((state) => state.refreshSessions)
  const sending = useDesktop((state) => state.sending)
  const desktopStatus = useDesktop((state) => state.desktopStatus)
  const stageRef = useRef<HTMLDivElement>(null)
  const vncIframeRef = useRef<HTMLIFrameElement>(null)
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 })

  const vncReady = bridge.ready && bridge.vncOk
  const pausedForPopout = !standalone && screenPoppedOut
  const liveOcrActive = vncReady && !screenExpanded && !pausedForPopout && grabMode === 'ocr'
  const canvasRect = useLiveOcrController(liveOcrActive, grabMode, vncIframeRef, screenScale)
  const refreshBusy = sending || isDesktopBusy(desktopStatus?.state)

  function handlePopout() {
    if (!postHostMessage({ type: 'open-screen-window' })) {
      window.open('/?window=screen', 'claude-zh-screen', 'width=1280,height=780')
    }
  }

  function handleDock() {
    if (!postHostMessage({ type: 'dock-screen-window' })) {
      window.close()
    }
  }

  function handleToggleTopmost() {
    postHostMessage({ type: 'toggle-screen-topmost' })
  }

  function handleFocusMain() {
    postHostMessage({ type: 'focus-main-window' })
  }

  async function handleRefresh() {
    if (useDesktop.getState().activeUuid) await reloadMessages(true)
    else await refreshSessions({ force: true })
  }

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      setStageSize({ width: rect.width, height: rect.height })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <div className={cn('desktop-screen-pane', standalone && 'is-standalone')}>
      <div className="desktop-screen-head">
        <div className="desktop-screen-title">
          <span className={cn('runtime-dot', vncReady ? 'is-ok' : 'is-warn')} />
          <span className="desktop-screen-title-text">:99 画面</span>
          <span className="desktop-screen-note">
            {pausedForPopout
              ? '已弹出独立窗口'
              : vncReady
                ? screenScale === 'fit'
                  ? '1600×900 · 自适应'
                  : stageSize.width >= 1600
                    ? '1600×900 · 原始尺寸'
                    : `1600×900 · 1:1（${Math.round(stageSize.width)}/1600，向左拖分隔线放大）`
                : '准备中…'}
          </span>
          {liveOcrActive && <DesktopLiveOcrStatusPill />}
        </div>
        <DesktopScreenActions
          mode={standalone ? 'standalone' : 'inline'}
          translateMenu={translateMenu}
          refreshBusy={refreshBusy}
          onRefresh={() => void handleRefresh()}
          onPopout={handlePopout}
          onDock={handleDock}
          onToggleTopmost={handleToggleTopmost}
          onExpand={() => setScreenExpanded(true)}
        />
      </div>

      <div className="desktop-vnc-stage" ref={stageRef}>
        {pausedForPopout ? (
          <div className="desktop-vnc-placeholder">
            <Monitor size={22} />
            <div className="desktop-vnc-placeholder-title">:99 画面已在独立窗口运行</div>
            <div className="desktop-vnc-placeholder-desc">
              独立窗口可自由拖动或置顶，主程序退出时会同步关闭；为避免双路解码，此处已自动暂停内嵌画面。
            </div>
            <div className="desktop-vnc-placeholder-actions">
              <Button variant="primary" size="sm" onClick={handlePopout}>
                <ExternalLink size={12} /> 切到独立窗口
              </Button>
              <Button size="sm" onClick={handleDock}>
                <ArrowDownLeft size={12} /> 收回主窗口
              </Button>
            </div>
            <button type="button" className="mini-link mt-1" onClick={handleFocusMain}>
              按 {quickComposerHotkey} 可随时呼出桌面快捷输入框
            </button>
          </div>
        ) : vncReady ? (
          screenExpanded ? (
            <div className="desktop-vnc-hold">大屏已展开</div>
          ) : (
            <>
              <VncFrame iframeRef={vncIframeRef} />
              {liveOcrActive && stageSize.width > 0 && stageSize.height > 0 && (
                <DesktopLiveOcrOverlay
                  stageWidth={stageSize.width}
                  stageHeight={stageSize.height}
                  screenScale={screenScale}
                  canvasRect={canvasRect}
                />
              )}
            </>
          )
        ) : (
          <div className="desktop-vnc-placeholder">
            {bridge.starting ? (
              <LoaderCircle size={22} className="animate-spin" />
            ) : !bridge.ready ? (
              <PlugZap size={22} />
            ) : (
              <Monitor size={22} />
            )}
            <div className="desktop-vnc-placeholder-title">
              {bridge.starting ? '正在启动…' : !bridge.ready ? '桌面服务未启动' : '正在连接画面…'}
            </div>
            {bridge.error ? <div className="desktop-vnc-placeholder-desc">{bridge.error}</div> : null}
            <div className="desktop-vnc-placeholder-actions">
              {!bridge.ready && showStartCta && (
                <Button variant="primary" size="sm" onClick={() => void ensureBridge()}>
                  <PlugZap size={12} /> 启动桌面桥
                </Button>
              )}
              {!bridge.ready && !showStartCta && (
                <Button size="sm" onClick={() => void refreshBridgeStatus()}>
                  <RefreshCw size={12} /> 重新检测
                </Button>
              )}
              {bridge.ready && (
                <>
                  <Button size="sm" onClick={() => void refreshBridgeStatus()}>
                    <RefreshCw size={12} /> 刷新状态
                  </Button>
                  <Button size="sm" onClick={() => void reconnectVnc()}>
                    <PlugZap size={12} /> 重连 VNC
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export function ExpandedScreenOverlay({ translateMenu }: { translateMenu?: ReactNode }) {
  const bridge = useDesktop((state) => state.bridge)
  const setScreenExpanded = useDesktop((state) => state.setScreenExpanded)
  const screenScale = useDesktop((state) => state.screenScale)
  const grabMode = useDesktop((state) => state.grabMode)
  const reconnectVnc = useDesktop((state) => state.reconnectVnc)
  const reloadMessages = useDesktop((state) => state.reloadMessages)
  const refreshSessions = useDesktop((state) => state.refreshSessions)
  const sending = useDesktop((state) => state.sending)
  const desktopStatus = useDesktop((state) => state.desktopStatus)
  const stageRef = useRef<HTMLDivElement>(null)
  const overlayIframeRef = useRef<HTMLIFrameElement>(null)
  const [box, setBox] = useState<{ width: number; height: number }>({ width: 0, height: 0 })
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 })
  // Wait briefly for the inline VNC iframe to release its websockify socket before mounting the overlay frame.
  const [frameReady, setFrameReady] = useState(false)
  const vncReady = bridge.ready && bridge.vncOk
  const liveOcrActive = vncReady && frameReady && grabMode === 'ocr'
  const canvasRect = useLiveOcrController(liveOcrActive, grabMode, overlayIframeRef, `${screenScale}:${box.width}x${box.height}`)
  const refreshBusy = sending || isDesktopBusy(desktopStatus?.state)

  useEffect(() => {
    const timer = window.setTimeout(() => setFrameReady(true), 120)
    return () => window.clearTimeout(timer)
  }, [])

  async function handleRefresh() {
    if (useDesktop.getState().activeUuid) await reloadMessages(true)
    else await refreshSessions({ force: true })
  }

  function handlePopout() {
    if (!postHostMessage({ type: 'open-screen-window' })) {
      window.open('/?window=screen', 'claude-zh-screen', 'width=1280,height=780')
    }
  }

  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      setStageSize({ width: rect.width, height: rect.height })
      if (screenScale === 'actual') {
        setBox({ width: 1600, height: 900 })
        return
      }
      const scale = Math.min(1, Math.max(0, rect.width - 32) / 1600, Math.max(0, rect.height - 32) / 900)
      setBox({
        width: Math.max(160, Math.round(1600 * scale)),
        height: Math.max(90, Math.round(900 * scale)),
      })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [screenScale])

  return (
    <div className="desktop-screen-overlay" role="dialog" aria-modal="true" aria-label=":99 大屏">
      <div className="desktop-screen-overlay-head">
        <div className="desktop-screen-title">
          <span className={cn('runtime-dot', vncReady ? 'is-ok' : 'is-warn')} />
          <span>:99 后台屏 · 大屏展开</span>
          <span className="desktop-screen-note">
            {box.width && box.height ? `${box.width}×${box.height}${box.width === 1600 && box.height === 900 ? ' · 1:1' : ' · 自适应'}` : '1600×900'}
          </span>
          {liveOcrActive && <DesktopLiveOcrStatusPill />}
        </div>
        <DesktopScreenActions
          mode="expanded"
          translateMenu={translateMenu}
          refreshBusy={refreshBusy}
          onRefresh={() => void handleRefresh()}
          onPopout={handlePopout}
          onDock={() => setScreenExpanded(false)}
          onToggleTopmost={() => postHostMessage({ type: 'toggle-screen-topmost' })}
          onCollapse={() => setScreenExpanded(false)}
        />
      </div>
      <div ref={stageRef} className="desktop-screen-overlay-stage">
        {vncReady ? (
          frameReady ? (
            <>
              <VncFrame
                iframeRef={overlayIframeRef}
                style={{ width: box.width || undefined, height: box.height || undefined }}
                className="desktop-vnc-frame-expanded"
              />
              {liveOcrActive && stageSize.width > 0 && stageSize.height > 0 && box.width > 0 && box.height > 0 && (
                <DesktopLiveOcrOverlay
                  stageWidth={box.width}
                  stageHeight={box.height}
                  screenScale={screenScale}
                  canvasRect={canvasRect}
                  offsetLeft={Math.max(0, (stageSize.width - box.width) / 2)}
                  offsetTop={Math.max(0, (stageSize.height - box.height) / 2)}
                />
              )}
            </>
          ) : (
            <div className="desktop-vnc-placeholder">
              <LoaderCircle size={20} className="animate-spin" />
              <div className="desktop-vnc-placeholder-title">正在切换大屏…</div>
            </div>
          )
        ) : (
          <div className="desktop-vnc-placeholder">
            {bridge.starting ? <LoaderCircle size={24} className="animate-spin" /> : <Monitor size={24} />}
            <div className="desktop-vnc-placeholder-title">
              {bridge.starting ? '正在启动桌面桥…' : '正在等待 :99 VNC 就绪…'}
            </div>
            <div className="desktop-vnc-placeholder-actions">
              <Button size="sm" onClick={() => void reconnectVnc()}>
                <RefreshCw size={12} /> 重连 VNC
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
