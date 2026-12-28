import { useCallback, useEffect, useState } from 'react'
import { AppWindow, Bug, Globe, MapPin, Monitor, Pencil, ShieldCheck, TerminalSquare, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '../lib/api'
import {
  closeWslChromeWindow,
  controlDesktopWindow,
  getGpsStatus,
  getWslgViewerStatus,
  openWslChromeWindow,
  openWslTerminalWindow,
  setDesktopServices,
  setGpsSimulation,
  setWslgNative,
  setWslgViewer,
  type GpsStatus,
} from '../lib/desktop'
import { cn } from '../lib/utils'
import { useDesktop, DESKTOP_ENABLED_KEY } from '../store/useDesktop'
import { useWorkbench } from '../store/useWorkbench'
import { readBoolPref, writeBoolPref } from '../lib/ui-prefs'
import { confirmAction } from './ui/ConfirmDialog'
import { GpsConfigDialog } from './GpsConfigDialog'
import { Switch } from './ui/Switch'
import { Tooltip } from './ui/Tooltip'

type RuntimeAction = 'wsl' | 'desktop' | 'power' | 'wslg' | 'term' | 'normal' | 'cdp' | 'checks' | 'close' | 'gps' | null
type DesktopLaunchMode = 'x99' | 'native'
const DESKTOP_MODE_KEY = 'claude-zh:desktop-launch-mode'
let desktopAutoStartAttempted = false

function readLaunchModePref(): DesktopLaunchMode {
  try {
    return window.localStorage.getItem(DESKTOP_MODE_KEY) === 'native' ? 'native' : 'x99'
  } catch {
    return 'x99'
  }
}

function writeLaunchModePref(mode: DesktopLaunchMode) {
  try {
    window.localStorage.setItem(DESKTOP_MODE_KEY, mode)
  } catch {
    /* ignore */
  }
}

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
  const [wslgActive, setWslgActive] = useState<boolean>(false)
  const [wslgNativeActive, setWslgNativeActive] = useState<boolean>(false)
  const [vncActive, setVncActive] = useState<boolean>(false)
  const [desktopMode, setDesktopMode] = useState<'native' | 'x99' | 'none'>('none')
  const [selectedMode, setSelectedMode] = useState<DesktopLaunchMode>(readLaunchModePref)
  const [gpsStatus, setGpsStatus] = useState<GpsStatus | null>(null)
  const [gpsDialogOpen, setGpsDialogOpen] = useState(false)
  const [busy, setBusy] = useState<RuntimeAction>(null)

  const applyWslgStatus = useCallback((data?: Awaited<ReturnType<typeof getWslgViewerStatus>> | null) => {
    if (!data) return
    const nextNative = Boolean(data.nativeActive)
    const nextX99 = Boolean(data.x99Active)
    const nextMode = data.desktopMode || (nextNative ? 'native' : nextX99 ? 'x99' : 'none')
    setWslgActive(Boolean(data.active))
    setWslgNativeActive(nextNative)
    useDesktop.getState().setWslgNativeActive(nextNative)
    setVncActive(Boolean(data.vncActive))
    setDesktopMode(nextMode)
    if (nextMode === 'native' || nextMode === 'x99') {
      setSelectedMode(nextMode)
      writeLaunchModePref(nextMode)
    }
  }, [])

  const refreshWslgStatus = useCallback(async () => {
    try {
      const data = await getWslgViewerStatus()
      applyWslgStatus(data)
      return data
    } catch {
      return null
    }
  }, [applyWslgStatus])

  const refreshGpsStatus = useCallback(async () => {
    try {
      const data = await getGpsStatus()
      if (data?.ok) setGpsStatus(data)
      return data
    } catch {
      return null
    }
  }, [])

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
    void refreshGpsStatus()
    void (async () => {
      const [status, wslg] = await Promise.all([refreshBridgeStatus(), refreshWslgStatus()])
      const isLive = status.ready && (status.vncOk || status.sseOk || status.controlOk)
      const wslgKnownNonNative = Boolean(wslg?.ok && !wslg.nativeActive)
      if (!desktopAutoStartAttempted && !isLive && wslgKnownNonNative && readBoolPref(DESKTOP_ENABLED_KEY, false)) {
        desktopAutoStartAttempted = true
        setBusy('power')
        try {
          const data = await setDesktopServices('start', { source: 'auto' })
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
          void refreshWslgStatus()
        } catch {
          await refreshBridgeStatus()
          await refreshWslgStatus()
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
      void refreshWslgStatus()
      void refreshGpsStatus()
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
      if (document.visibilityState !== 'hidden') {
        void refreshWslStatus()
        void refreshWslgStatus()
        void refreshGpsStatus()
      }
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
  }, [refreshBridgeStatus, refreshWslStatus, refreshWslgStatus, refreshGpsStatus])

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
        setWslgActive(false)
        setWslgNativeActive(false)
        useDesktop.getState().setWslgNativeActive(false)
        setVncActive(false)
        setDesktopMode('none')
        setGpsStatus((prev) => (prev ? { ...prev, active: false, guardActive: false, geoclueActive: false, attachedPages: 0, port: null } : prev))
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

  async function startX99Stack(toastText: string) {
    const data = await setDesktopServices('start')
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
    setWslgNativeActive(false)
    useDesktop.getState().setWslgNativeActive(false)
    setDesktopMode('x99')
    setVncActive(Boolean(status?.vncOk))
    setSelectedMode('x99')
    writeLaunchModePref('x99')
    writeBoolPref(DESKTOP_ENABLED_KEY, true)
    void refreshWslStatus()
    void refreshWslgStatus()
    toast.success(toastText)
  }

  async function startNativeStack(toastText: string) {
    const res = await setWslgNative('start')
    applyWslgStatus(res)
    useDesktop.getState().clearLiveOcr()
    useDesktop.setState((state) => ({
      bridge: { ...state.bridge, ready: false, vncOk: false, sseOk: false, controlOk: false, starting: false, checked: true },
      online: false,
    }))
    setPowered(false)
    setSelectedMode('native')
    writeLaunchModePref('native')
    writeBoolPref(DESKTOP_ENABLED_KEY, false)
    void refreshWslStatus()
    toast.success(toastText)
  }

  async function togglePower() {
    if (busy) return
    const next = wslgNativeActive ? true : !powered
    setBusy('power')
    try {
      if (next) {
        await startX99Stack('noVNC 与桌面桥接已连接')
      } else {
        await setDesktopServices('stop')
        useDesktop.getState().clearLiveOcr()
        useDesktop.setState((state) => ({
          bridge: { ...state.bridge, ready: false, vncOk: false, sseOk: false, controlOk: false, starting: false, checked: true },
          online: false,
        }))
        setPowered(false)
        writeBoolPref(DESKTOP_ENABLED_KEY, false)
        void refreshWslgStatus()
        toast.success('已关闭 noVNC 与桥接（Claude 桌面仍在 :99 后台运行）')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '切换 noVNC 与桥接失败')
      await refreshBridgeStatus()
      void refreshWslgStatus()
    } finally {
      setBusy(null)
    }
  }

  async function toggleWslg() {
    if (busy || wslgNativeActive) return
    const next = !wslgActive
    setBusy('wslg')
    try {
      const res = await setWslgViewer(next ? 'start' : 'stop')
      applyWslgStatus(res)
      if (next) {
        void refreshWslStatus()
        toast.success('已在 WSLg 打开同一 :99 画面（可与 noVNC 并开交互）')
      } else {
        toast.success('已关闭 WSLg 共享窗口（noVNC 与 Claude 桌面保持运行）')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '切换 WSLg 窗口失败')
      void refreshWslgStatus()
    } finally {
      setBusy(null)
    }
  }

  const hasX99Running = powered || wslgActive || vncActive || desktopMode === 'x99'
  const desktopRunning = wslgNativeActive || hasX99Running
  const effectiveMode: DesktopLaunchMode = wslgNativeActive ? 'native' : hasX99Running ? 'x99' : selectedMode

  async function toggleDesktop() {
    if (busy) return
    if (desktopRunning) {
      setBusy('desktop')
      try {
        if (wslgNativeActive) {
          const res = await setWslgNative('stop')
          applyWslgStatus(res)
          writeBoolPref(DESKTOP_ENABLED_KEY, false)
          toast.success('已关闭 Claude 桌面（原生 :0）')
        } else {
          await controlDesktopWindow('stop')
          useDesktop.getState().clearLiveOcr()
          useDesktop.setState((state) => ({
            bridge: { ...state.bridge, ready: false, vncOk: false, sseOk: false, controlOk: false, starting: false, checked: true },
            online: false,
          }))
          setPowered(false)
          setWslgActive(false)
          setVncActive(false)
          setDesktopMode('none')
          writeBoolPref(DESKTOP_ENABLED_KEY, false)
          void refreshWslgStatus()
          toast.success('已关闭 Claude 桌面（:99）及关联桥接')
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '关闭 Claude 桌面失败')
        void refreshWslgStatus()
      } finally {
        setBusy(null)
      }
      return
    }
    setBusy('desktop')
    try {
      if (effectiveMode === 'native') {
        await startNativeStack('已启动 Claude 桌面（WSLg 原生 :0）')
      } else {
        await startX99Stack('已启动 Claude 桌面（:99）并连接 noVNC')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '启动 Claude 桌面失败')
      void refreshWslgStatus()
    } finally {
      setBusy(null)
    }
  }

  async function chooseDesktopMode(target: DesktopLaunchMode) {
    if (busy) return
    if (!desktopRunning) {
      setSelectedMode(target)
      writeLaunchModePref(target)
      return
    }
    if (target === effectiveMode) return
    if (target === 'native') {
      const confirmed = await confirmAction({
        tone: 'warning',
        icon: 'power',
        title: '切换到 WSLg 原生 :0？',
        target: 'DISPLAY=:0 · 原生启动（无自动化参数）',
        targetMono: true,
        description: powered || wslgActive
          ? '仅保留一个 Claude 桌面实例：会停止 :99 与 noVNC 桥接并释放 SingletonLock，再用 WSLg 原生窗口重新拉起。'
          : '检测到后台 :99 Claude 桌面正在运行：将先关闭 :99 实例并释放 SingletonLock，再用 WSLg 原生 :0 窗口重新拉起。',
        impacts: [
          { text: '切过去期间实时译屏、:99 无感打字与 AT-SPI 暂停', tone: 'warn' },
          { text: '无 --disable-gpu / 无 --force-renderer-accessibility', tone: 'safe' },
          { text: '随时再点「:99 后台」即可切回', tone: 'safe' },
        ],
        confirmLabel: '切到原生 :0',
        cancelLabel: '保留 :99',
      })
      if (!confirmed) return
      setBusy('desktop')
      try {
        await startNativeStack('已切换到 Claude 桌面（WSLg 原生 :0）')
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '切换到 WSLg 原生 :0 失败')
        void refreshWslgStatus()
      } finally {
        setBusy(null)
      }
      return
    }
    const confirmed = await confirmAction({
      tone: 'warning',
      icon: 'power',
      title: '切回 :99 后台模式？',
      target: 'DISPLAY=:99 · 含 noVNC / 译屏 / 自动化桥',
      targetMono: true,
      description: '仅保留一个 Claude 桌面实例：会停止当前原生 :0 窗口，并在 :99 启动 Claude 桌面与 noVNC 桥接。',
      impacts: [
        { text: '恢复实时译屏、noVNC 画面与后台控制能力', tone: 'safe' },
        { text: '可同时点「WSLg」打开共享 :99 窗口', tone: 'safe' },
      ],
      confirmLabel: '切回 :99',
      cancelLabel: '保留原生 :0',
    })
    if (!confirmed) return
    setBusy('desktop')
    try {
      await startX99Stack('已切回 Claude 桌面（:99）并连接 noVNC')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '切回 :99 模式失败')
      void refreshWslgStatus()
    } finally {
      setBusy(null)
    }
  }

  async function launchTerminal() {
    if (busy) return
    setBusy('term')
    try {
      await openWslTerminalWindow()
      void refreshWslStatus()
      toast.success(`已打开 WSL「${wslDistro}」终端窗口`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '打开 WSL 终端失败')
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

  async function toggleGps() {
    if (busy) return
    const nextOn = !gpsStatus?.active
    setBusy('gps')
    try {
      const res = await setGpsSimulation(nextOn ? 'start' : 'stop')
      setGpsStatus(res)
      if (nextOn) {
        const coord = Number.isFinite(res.latitude) && Number.isFinite(res.longitude)
          ? `${res.latitude?.toFixed(5)}, ${res.longitude?.toFixed(5)}`
          : 'NY 10004'
        const acc = res.accuracy ? ` · ±${res.accuracy}m` : ''
        toast.success(`已开启 GPS 模拟（${coord}${acc} · 仅作用于调试浏览器与 geoclue）`)
      } else {
        toast.success('已关闭 GPS 模拟并清理位置覆写')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : nextOn ? '开启 GPS 模拟失败' : '关闭 GPS 模拟失败')
      void refreshGpsStatus()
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

      <div className="runtime-desktop-block">
        <div className="runtime-switch-row">
          <span
            className={cn(
              'runtime-dot',
              busy === 'desktop' || busy === 'power' || busy === 'wslg'
                ? 'is-warn'
                : desktopRunning
                  ? 'is-ok'
                  : 'is-down',
            )}
          />
          <div className="runtime-switch-copy">
            <span className="runtime-label">Claude 桌面</span>
            <span className="runtime-sub">
              {busy === 'desktop'
                ? '处理中…'
                : wslgNativeActive
                  ? '原生 :0 运行中'
                  : hasX99Running
                    ? powered
                      ? ':99 运行中 · noVNC'
                      : ':99 后台运行中'
                    : `已关闭 · 预设${selectedMode === 'native' ? '原生 :0' : ':99'}`}
            </span>
          </div>
          <Tooltip
            content={
              desktopRunning
                ? wslgNativeActive
                  ? '关闭 Claude 桌面（WSLg 原生 :0）'
                  : '关闭 Claude 桌面（:99）及关联桥接'
                : `以「${effectiveMode === 'native' ? 'WSLg 原生 :0' : ':99 后台'}」模式启动 Claude 桌面`
            }
          >
            <span className="inline-flex shrink-0">
              <Switch
                checked={desktopRunning}
                aria-label="开关 Claude 桌面"
                disabled={busy !== null}
                onCheckedChange={() => void toggleDesktop()}
              />
            </span>
          </Tooltip>
        </div>
        <div className="runtime-mode-segmented" role="group" aria-label="Claude 桌面运行模式">
          <Tooltip content={effectiveMode === 'x99' && desktopRunning ? '当前正在 :99 后台运行' : desktopRunning ? '切回 :99 后台模式（含 noVNC / 译屏 / 控制桥）' : '设为 :99 后台模式'}>
            <button
              type="button"
              className={cn(effectiveMode === 'x99' && 'is-active', hasX99Running && 'is-live')}
              aria-pressed={effectiveMode === 'x99'}
              disabled={busy !== null}
              onClick={() => void chooseDesktopMode('x99')}
            >
              :99 后台
            </button>
          </Tooltip>
          <Tooltip content={effectiveMode === 'native' && desktopRunning ? '当前正在 WSLg 原生 :0 运行' : desktopRunning ? '切换到 WSLg 原生 :0（零自动化参数）' : '设为 WSLg 原生 :0 模式（零自动化参数）'}>
            <button
              type="button"
              className={cn(effectiveMode === 'native' && 'is-active', wslgNativeActive && 'is-live')}
              aria-pressed={effectiveMode === 'native'}
              disabled={busy !== null}
              onClick={() => void chooseDesktopMode('native')}
            >
              WSLg 原生
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="runtime-browser-block">
        <div className="runtime-browser-title">
          <Monitor size={11} />
          <span>画面与终端</span>
        </div>
        <div className="runtime-viewer-grid">
          <Tooltip
            content={
              wslgNativeActive
                ? '当前在 WSLg 原生 :0 模式，切回 :99 后可用'
                : powered
                  ? '断开 noVNC 与桥接（Claude 桌面保持 :99 后台运行）'
                  : '连接 noVNC 画面与桌面桥接'
            }
          >
            <button
              type="button"
              className={cn(powered && !wslgNativeActive && 'is-active')}
              aria-pressed={powered && !wslgNativeActive}
              disabled={busy !== null || wslgNativeActive}
              onClick={() => void togglePower()}
            >
              <Monitor size={11} />
              <span>{busy === 'power' ? '…' : 'noVNC'}</span>
            </button>
          </Tooltip>
          <Tooltip
            content={
              wslgNativeActive
                ? '当前已直接运行原生 WSLg :0 窗口'
                : wslgActive
                  ? '关闭 :99 共享 WSLg 窗口（不影响 noVNC 与桌面）'
                  : '共享 :99：在 WSLg 打开同一画面（与 noVNC 并开交互）'
            }
          >
            <button
              type="button"
              className={cn(wslgActive && !wslgNativeActive && 'is-active')}
              aria-pressed={wslgActive && !wslgNativeActive}
              disabled={busy !== null || wslgNativeActive}
              onClick={() => void toggleWslg()}
            >
              <AppWindow size={11} />
              <span>{busy === 'wslg' ? '…' : 'WSLg'}</span>
            </button>
          </Tooltip>
          <Tooltip content={`用 Windows Terminal 打开 WSL「${wslDistro}」终端（/home/claude）`}>
            <button type="button" disabled={busy !== null} onClick={() => void launchTerminal()}>
              <TerminalSquare size={11} />
              <span>{busy === 'term' ? '…' : '终端'}</span>
            </button>
          </Tooltip>
        </div>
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

      <div className="runtime-browser-block">
        <div className="runtime-switch-row">
          <span
            className={cn(
              'runtime-dot',
              busy === 'gps'
                ? 'is-warn'
                : gpsStatus?.active
                  ? (gpsStatus.attachedPages > 0 ? 'is-ok' : 'is-warn')
                  : 'is-down',
            )}
          />
          <div className="runtime-switch-copy">
            <span className="runtime-label inline-flex items-center gap-1">
              <MapPin size={11} className="opacity-70" />
              GPS 模拟
            </span>
            <span className="runtime-sub">
              {busy === 'gps'
                ? (gpsStatus?.active ? '关闭中…' : '开启中…')
                : gpsStatus?.active
                  ? (gpsStatus.attachedPages > 0
                    ? `NY 10004 · 已注入 ${gpsStatus.attachedPages} 页`
                    : '已开 · 等调试浏览器')
                  : '已关闭 · 默认不用'}
            </span>
          </div>
          <Tooltip content="配置 GPS 住宅位置与精度（支持按出口 IP 自动填充）">
            <button
              type="button"
              className="mini-icon-btn runtime-gps-edit-btn"
              aria-label="配置 GPS 位置"
              disabled={busy !== null}
              onClick={() => setGpsDialogOpen(true)}
            >
              <Pencil size={11} />
            </button>
          </Tooltip>
          <Tooltip
            content={
              gpsStatus?.active
                ? `${gpsStatus.name || 'Millennium Tower Residences'}（${gpsStatus.address || '30 West Street, NY 10004'}）· 坐标 ${gpsStatus.latitude?.toFixed(5) ?? '40.70615'}, ${gpsStatus.longitude?.toFixed(5) ?? '-74.01687'}${gpsStatus.accuracy ? ` · ±${gpsStatus.accuracy}m` : ''} · geoclue=${gpsStatus.geoclueActive ? '开' : '关'}；点击关闭并清理覆写`
                : '默认关闭。开启后启动 geoclue 静态住宅坐标并监听「调试」浏览器（9333/19333），以 ±15m 抖动 / 60~140m 精度在引擎层注入，不装插件、不改纯净浏览器。'
            }
          >
            <span className="inline-flex shrink-0">
              <Switch
                checked={Boolean(gpsStatus?.active)}
                aria-label="开关 GPS 模拟"
                disabled={busy !== null}
                onCheckedChange={() => void toggleGps()}
              />
            </span>
          </Tooltip>
        </div>
      </div>

      <GpsConfigDialog
        open={gpsDialogOpen}
        status={gpsStatus}
        onClose={() => setGpsDialogOpen(false)}
        onSaved={(next) => setGpsStatus(next)}
      />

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