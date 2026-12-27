import { useEffect, useState } from 'react'
import { Bug, Globe, ShieldCheck, X } from 'lucide-react'
import { toast } from 'sonner'
import { closeWslChromeWindow, openWslChromeWindow, setDesktopServices } from '../lib/desktop'
import { cn } from '../lib/utils'
import { useDesktop, DESKTOP_ENABLED_KEY } from '../store/useDesktop'
import { useWorkbench } from '../store/useWorkbench'
import { readBoolPref, writeBoolPref } from '../lib/ui-prefs'
import { Tooltip } from './ui/Tooltip'

type RuntimeAction = 'power' | 'normal' | 'cdp' | 'checks' | 'close' | null
let desktopAutoStartAttempted = false

/**
 * Always-visible runtime controls for both CLI and desktop channels:
 * on-demand desktop automation switch, US Chrome launchers, and CLI health.
 */
export function SidebarRuntimeCard() {
  const bridge = useDesktop((state) => state.bridge)
  const refreshBridgeStatus = useDesktop((state) => state.refreshBridgeStatus)
  const health = useWorkbench((state) => state.health)
  const live = bridge.ready && (bridge.vncOk || bridge.sseOk || bridge.controlOk)
  const [powered, setPowered] = useState(live)
  const [busy, setBusy] = useState<RuntimeAction>(null)

  useEffect(() => {
    if (busy !== 'power') setPowered(live)
  }, [live, busy])

  useEffect(() => {
    void (async () => {
      const status = await refreshBridgeStatus()
      const isLive = status.ready && (status.vncOk || status.sseOk || status.controlOk)
      if (!desktopAutoStartAttempted && !isLive && readBoolPref(DESKTOP_ENABLED_KEY, false)) {
        desktopAutoStartAttempted = true
        setBusy('power')
        try {
          const data = await setDesktopServices('start')
          const nextStatus = data.status
          const ready = Boolean(nextStatus?.ready)
          useDesktop.setState((state) => ({
            bridge: {
              ...state.bridge,
              ready,
              vncOk: Boolean(nextStatus?.vncOk),
              sseOk: Boolean(nextStatus?.sseOk),
              controlOk: Boolean(nextStatus?.controlOk),
              starting: false,
              checked: true,
              error: null,
            },
            online: ready,
            vncNonce: Date.now(),
          }))
          setPowered(Boolean(nextStatus?.vncOk || nextStatus?.sseOk || nextStatus?.controlOk))
        } catch {
          await refreshBridgeStatus()
        } finally {
          setBusy(null)
        }
      } else {
        desktopAutoStartAttempted = true
      }
    })()
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void refreshBridgeStatus()
    }, 6000)
    return () => window.clearInterval(timer)
  }, [refreshBridgeStatus])

  async function togglePower() {
    if (busy) return
    const next = !powered
    setBusy('power')
    try {
      const data = await setDesktopServices(next ? 'start' : 'stop')
      if (next) {
        const status = data.status
        const ready = Boolean(status?.ready)
        useDesktop.setState((state) => ({
          bridge: {
            ...state.bridge,
            ready,
            vncOk: Boolean(status?.vncOk),
            sseOk: Boolean(status?.sseOk),
            controlOk: Boolean(status?.controlOk),
            starting: false,
            checked: true,
            error: null,
          },
          online: ready,
          vncNonce: Date.now(),
        }))
        setPowered(Boolean(status?.vncOk || status?.sseOk || status?.controlOk))
        writeBoolPref(DESKTOP_ENABLED_KEY, true)
        toast.success('桌面服务已启动')
      } else {
        useDesktop.setState((state) => ({
          bridge: { ...state.bridge, vncOk: false, sseOk: false, controlOk: false, starting: false, checked: true },
          online: false,
        }))
        setPowered(false)
        writeBoolPref(DESKTOP_ENABLED_KEY, false)
        toast.success('桌面服务已停止，内存已释放')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '切换桌面服务失败')
      await refreshBridgeStatus()
    } finally {
      setBusy(null)
    }
  }

  async function openBrowser(action: 'normal' | 'cdp' | 'checks') {
    if (busy) return
    setBusy(action)
    try {
      const mode = action === 'normal' ? 'normal' : 'cdp'
      const data = await openWslChromeWindow({ mode, openChecks: action === 'checks' })
      if (action === 'checks') toast.success('已用 WSL 美区浏览器打开 4 大纯净度检测站')
      else if (action === 'cdp') toast.success(`已启动 WSL 美区浏览器（${data.chromePort || 9333} 调试）`)
      else toast.success('已启动 WSL 美区浏览器')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '启动 WSL 美区浏览器失败')
    } finally {
      setBusy(null)
    }
  }

  async function closeBrowser() {
    if (busy) return
    setBusy('close')
    try {
      await closeWslChromeWindow()
      toast.success('已关闭 WSL 美区 Chrome 与 9333 调试桥')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '关闭 WSL Chrome 失败')
    } finally {
      setBusy(null)
    }
  }

  const claudeAvailable = health?.claude.available
  const translationAvailable = health?.translation.available

  return (
    <div className="runtime-card runtime-card-sidebar">
      <div className="runtime-switch-row">
        <span className={cn('runtime-dot', busy === 'power' ? 'is-warn' : powered && bridge.ready ? 'is-ok' : powered ? 'is-warn' : 'is-down')} />
        <div className="runtime-switch-copy">
          <span className="runtime-label">桌面版</span>
          <span className="runtime-sub">{busy === 'power' ? '处理中…' : powered ? '已开启' : '已关闭'}</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={powered}
          aria-label="开关桌面版"
          className={cn('toggle-track', powered && 'is-on')}
          disabled={busy !== null}
          onClick={() => void togglePower()}
        >
          <span className="toggle-thumb" />
        </button>
      </div>

      <div className="runtime-browser-block">
        <div className="runtime-browser-title">
          <Globe size={11} />
          <span>美区浏览器</span>
        </div>
        <div className="runtime-browser-grid">
          <Tooltip content="启动 WSL 美区浏览器">
            <button type="button" disabled={busy !== null} onClick={() => void openBrowser('normal')}>
              <Globe size={11} />
              <span>{busy === 'normal' ? '…' : '浏览'}</span>
            </button>
          </Tooltip>
          <Tooltip content="启动 WSL 美区浏览器并暴露 9333 调试端口 (CDP)">
            <button type="button" disabled={busy !== null} onClick={() => void openBrowser('cdp')}>
              <Bug size={11} />
              <span>{busy === 'cdp' ? '…' : '调试'}</span>
            </button>
          </Tooltip>
          <Tooltip content="打开 4 大 IP/指纹纯净度检测站">
            <button type="button" disabled={busy !== null} onClick={() => void openBrowser('checks')}>
              <ShieldCheck size={11} />
              <span>{busy === 'checks' ? '…' : '检测'}</span>
            </button>
          </Tooltip>
          <Tooltip content="关闭美区 Chrome 与 9333 调试桥">
            <button type="button" className="is-danger is-icon-only" aria-label="关闭美区浏览器" disabled={busy !== null} onClick={() => void closeBrowser()}>
              <X size={12} />
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="runtime-status-row">
        <span className="runtime-status-item">
          <span className={cn('runtime-dot', claudeAvailable ? 'is-ok' : 'is-down')} />
          Claude Code {claudeAvailable ? health?.claude.version?.split(' ')[0] : '不可用'}
        </span>
        <span className="runtime-status-item">
          <span className={cn('runtime-dot', translationAvailable ? 'is-ok' : 'is-warn')} />
          翻译 {translationAvailable ? '已开启' : '未配置'}
        </span>
      </div>
    </div>
  )
}