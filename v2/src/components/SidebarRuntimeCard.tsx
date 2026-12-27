import { useCallback, useEffect, useState } from 'react'
import { Bug, Globe, ShieldCheck, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '../lib/api'
import { closeWslChromeWindow, openWslChromeWindow, setDesktopServices } from '../lib/desktop'
import { cn } from '../lib/utils'
import { useDesktop, DESKTOP_ENABLED_KEY } from '../store/useDesktop'
import { useWorkbench } from '../store/useWorkbench'
import { readBoolPref, writeBoolPref } from '../lib/ui-prefs'
import { confirmAction } from './ui/ConfirmDialog'
import { Switch } from './ui/Switch'
import { Tooltip } from './ui/Tooltip'

type RuntimeAction = 'wsl' | 'power' | 'normal' | 'cdp' | 'checks' | 'close' | null
let desktopAutoStartAttempted = false

/**
 * Always-visible runtime controls for both CLI and desktop channels:
 * WSL distro power switch, on-demand desktop automation switch, US Chrome launchers, and CLI health.
 */
export function SidebarRuntimeCard() {
  const bridge = useDesktop((state) => state.bridge)
  const refreshBridgeStatus = useDesktop((state) => state.refreshBridgeStatus)
  const health = useWorkbench((state) => state.health)
  const live = bridge.ready && (bridge.vncOk || bridge.sseOk || bridge.controlOk)
  const [powered, setPowered] = useState(live)
  const [wslRunning, setWslRunning] = useState<boolean | null>(null)
  const [wslDistro, setWslDistro] = useState('claude')
  const [busy, setBusy] = useState<RuntimeAction>(null)

  const refreshWslStatus = useCallback(async () => {
    try {
      const data = await api.wslStatus()
      setWslDistro(data.distro || 'claude')
      setWslRunning(Boolean(data.running))
      return data
    } catch {
      return null
    }
  }, [])

  useEffect(() => {
    if (busy !== 'power' && busy !== 'wsl') setPowered(live)
  }, [live, busy])

  useEffect(() => {
    void refreshWslStatus()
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
          void refreshWslStatus()
        } catch {
          await refreshBridgeStatus()
        } finally {
          setBusy(null)
        }
      } else {
        desktopAutoStartAttempted = true
      }
    })()

    // Single smart bridge poll (25s when healthy, 8s while degraded) + 30s passive WSL poll.
    let lastFocusRefresh = Date.now()
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'hidden') return
      const now = Date.now()
      if (now - lastFocusRefresh < 3000) return
      lastFocusRefresh = now
      void refreshBridgeStatus()
      void refreshWslStatus()
    }
    const bridgeTimer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      const { bridge: b } = useDesktop.getState()
      if (b.starting) return
      const healthy = b.ready && b.vncOk && b.sseOk && b.controlOk
      if (healthy) void refreshBridgeStatus()
    }, 25_000)
    const bridgeRetryTimer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      const { bridge: b } = useDesktop.getState()
      if (b.starting) return
      const healthy = b.ready && b.vncOk && b.sseOk && b.controlOk
      if (!healthy) void refreshBridgeStatus()
    }, 8_000)
    const wslTimer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void refreshWslStatus()
    }, 30_000)
    window.addEventListener('focus', onFocusOrVisible)
    document.addEventListener('visibilitychange', onFocusOrVisible)
    return () => {
      window.clearInterval(bridgeTimer)
      window.clearInterval(bridgeRetryTimer)
      window.clearInterval(wslTimer)
      window.removeEventListener('focus', onFocusOrVisible)
      document.removeEventListener('visibilitychange', onFocusOrVisible)
    }
  }, [refreshBridgeStatus, refreshWslStatus])

  async function toggleWsl() {
    if (busy) return
    const targetOn = !wslRunning
    if (!targetOn) {
      const confirmed = await confirmAction({
        tone: 'warning',
        icon: 'power',
        title: '关闭 WSL 发行版？',
        target: `WSL · ${wslDistro}`,
        targetMono: true,
        description: '随时可重新开启；关闭后会释放虚拟机占用的宿主机内存。',
        impacts: [
          { text: '同步关闭桌面版 :99 与当前底部终端', tone: 'warn' },
          { text: '不影响 docker-desktop 等其他发行版', tone: 'safe' },
          { text: '会话记录与 WSL 磁盘数据完整保留', tone: 'safe' },
        ],
        confirmLabel: '停止 WSL',
        cancelLabel: '保留运行',
      })
      if (!confirmed) return
    }
    setBusy('wsl')
    try {
      const res = await api.wslControl(targetOn ? 'start' : 'stop')
      setWslDistro(res.status.distro || wslDistro)
      setWslRunning(Boolean(res.status.running))
      if (res.health) {
        useWorkbench.setState({ health: res.health })
      } else if (targetOn) {
        void useWorkbench.getState().refreshHealth(true)
      }
      if (!targetOn) {
        useDesktop.setState((state) => ({
          bridge: { ...state.bridge, ready: false, vncOk: false, sseOk: false, controlOk: false, starting: false, checked: true },
          online: false,
        }))
        setPowered(false)
        toast.success(`WSL ${res.status.distro} 已停止，内存已释放`)
      } else {
        toast.success(`WSL ${res.status.distro} 已启动`)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : targetOn ? '启动 WSL 失败' : '停止 WSL 失败')
      void refreshWslStatus()
    } finally {
      setBusy(null)
    }
  }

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
        void refreshWslStatus()
        toast.success('noVNC 与桌面桥接已连接')
      } else {
        useDesktop.getState().clearLiveOcr()
        useDesktop.setState((state) => ({
          bridge: { ...state.bridge, ready: false, vncOk: false, sseOk: false, controlOk: false, starting: false, checked: true },
          online: false,
        }))
        setPowered(false)
        writeBoolPref(DESKTOP_ENABLED_KEY, false)
        toast.success('已关闭 noVNC 与桥接（Claude Desktop 窗口保持运行）')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '切换 noVNC 与桥接失败')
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
      void refreshWslStatus()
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
  const wslDotClass =
    busy === 'wsl'
      ? 'is-warn'
      : wslRunning === true
        ? 'is-ok'
        : wslRunning === false
          ? 'is-down'
          : 'is-warn'
  const wslSubText =
    busy === 'wsl'
      ? wslRunning
        ? '停止中…'
        : '启动中…'
      : wslRunning === true
        ? '运行中'
        : wslRunning === false
          ? '已停止'
          : '检测中…'

  return (
    <div className="runtime-card runtime-card-sidebar">
      <div className="runtime-switch-row">
        <span className={cn('runtime-dot', wslDotClass)} />
        <div className="runtime-switch-copy">
          <span className="runtime-label">WSL {wslDistro}</span>
          <span className="runtime-sub">{wslSubText}</span>
        </div>
        <Tooltip content={wslRunning ? `停止 WSL「${wslDistro}」释放内存（不影响其他发行版）` : `启动 WSL「${wslDistro}」`}>
          <span className="inline-flex shrink-0">
            <Switch
              checked={Boolean(wslRunning)}
              aria-label={`开关 WSL ${wslDistro}`}
              disabled={busy !== null}
              onCheckedChange={() => void toggleWsl()}
            />
          </span>
        </Tooltip>
      </div>

      <div className="runtime-switch-row runtime-switch-divider">
        <span className={cn('runtime-dot', busy === 'power' ? 'is-warn' : powered && bridge.ready ? 'is-ok' : powered ? 'is-warn' : 'is-down')} />
        <div className="runtime-switch-copy">
          <span className="runtime-label">noVNC 画面</span>
          <span className="runtime-sub">{busy === 'power' ? '处理中…' : powered ? '已连接' : '已关闭'}</span>
        </div>
        <Tooltip content={powered ? '关闭 noVNC、剪贴板与控制桥（不关闭 Claude Desktop 窗口）' : '连接 noVNC 画面与桌面桥接'}>
          <span className="inline-flex shrink-0">
            <Switch
              checked={powered}
              aria-label="开关桌面版 noVNC"
              disabled={busy !== null}
              onCheckedChange={() => void togglePower()}
            />
          </span>
        </Tooltip>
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