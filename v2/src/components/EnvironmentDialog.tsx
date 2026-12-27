import { useCallback, useEffect, useState } from 'react'
import {
  CheckCircle2,
  CircleAlert,
  CircleDashed,
  Globe,
  LoaderCircle,
  Monitor,
  Package,
  Power,
  PowerOff,
  RefreshCw,
  ShieldCheck,
  Stethoscope,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  closeWslChromeWindow,
  controlDesktopWindow,
  fetchDesktopEnvReport,
  fetchDesktopWindowStatus,
  openWslChromeWindow,
  readLinkOpenMode,
  resetDesktopDeviceProfile,
  runDesktopEnvInit,
  saveLinkOpenMode,
  setDesktopServices,
  type DesktopEnvItem,
  type DesktopEnvReport,
  type DesktopLinkOpenMode,
  type DesktopWindowStatus,
} from '../lib/desktop'
import { cn } from '../lib/utils'
import { useDesktop } from '../store/useDesktop'
import { Button } from './ui/Button'
import { confirmAction } from './ui/ConfirmDialog'
import { DialogShell } from './ui/DialogShell'
import { Select } from './ui/Select'
import { Switch } from './ui/Switch'

interface EnvironmentDialogProps {
  open: boolean
  onClose: () => void
}

type EnvBusyAction =
  | 'normal'
  | 'cdp'
  | 'checks'
  | 'browser-stop'
  | 'desktop-stop'
  | 'desktop-start'
  | 'window-start'
  | 'window-restart'
  | 'window-stop'
  | 'sync'
  | 'full'
  | 'reset'
  | null

const BUSY_LABELS: Record<Exclude<EnvBusyAction, null>, string> = {
  normal: '正在打开浏览器…',
  cdp: '正在启动 9333 调试…',
  checks: '正在打开检测站…',
  'browser-stop': '正在关闭浏览器…',
  'desktop-stop': '正在关闭 noVNC 与桥接…',
  'desktop-start': '正在连接 noVNC 与桥接…',
  'window-start': '正在启动 Claude 桌面窗口…',
  'window-restart': '正在重启 Claude 桌面窗口…',
  'window-stop': '正在停止 Claude 桌面窗口…',
  sync: '正在同步脚本…',
  full: '正在初始化环境…',
  reset: '正在重置设备…',
}

const LINK_MODE_OPTIONS = [
  { value: 'wsl', label: '美区浏览器（普通）', hint: '无调试端口' },
  { value: 'wsl-cdp', label: '美区浏览器（9333 调试）', hint: '供 CDP 工具接入' },
]

export function EnvironmentDialog({ open, onClose }: EnvironmentDialogProps) {
  const bridge = useDesktop((state) => state.bridge)
  const [report, setReport] = useState<DesktopEnvReport | null>(null)
  const [windowStatus, setWindowStatus] = useState<DesktopWindowStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<EnvBusyAction>(null)
  const [linkMode, setLinkMode] = useState<DesktopLinkOpenMode>(() => readLinkOpenMode())
  const [confirmReset, setConfirmReset] = useState(false)

  const loadCheck = useCallback(async (silent = false) => {
    if (!silent) {
      setChecking(true)
      setCheckError(null)
    }
    try {
      const [next, win] = await Promise.all([
        fetchDesktopEnvReport(),
        fetchDesktopWindowStatus().catch(() => null),
      ])
      setReport(next)
      if (win) setWindowStatus(win)
      setCheckError(null)
    } catch (error) {
      setCheckError(error instanceof Error ? error.message : '环境体检失败')
    } finally {
      setChecking(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setLinkMode(readLinkOpenMode())
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !confirmReset) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose, confirmReset])

  function changeLinkMode(next: string) {
    const mode: DesktopLinkOpenMode = next === 'wsl-cdp' ? 'wsl-cdp' : 'wsl'
    setLinkMode(mode)
    saveLinkOpenMode(mode)
    toast.success(mode === 'wsl-cdp' ? '回复链接将用 WSL 美区浏览器（9333 调试）打开' : '回复链接将用 WSL 美区浏览器打开')
  }

  async function handleBrowserAction(action: 'normal' | 'cdp' | 'checks') {
    if (busyAction) return
    setBusyAction(action)
    try {
      const mode = action === 'normal' ? 'normal' : 'cdp'
      const data = await openWslChromeWindow({ mode, openChecks: action === 'checks' })
      if (action === 'checks') toast.success('已用 WSL 美区浏览器打开 4 大纯净度检测站')
      else if (action === 'cdp') toast.success(`已启动 WSL 美区浏览器（${data.chromePort || 9333} 调试）`)
      else toast.success('已启动 WSL 美区浏览器')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '启动 WSL 美区浏览器失败')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleCloseBrowser() {
    if (busyAction) return
    setBusyAction('browser-stop')
    try {
      await closeWslChromeWindow()
      toast.success('已关闭 WSL 美区 Chrome 与 9333 调试桥')
      if (report) {
        await new Promise((resolve) => window.setTimeout(resolve, 700))
        await loadCheck(true)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '关闭 WSL Chrome 失败')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleDesktopServices(action: 'start' | 'stop') {
    if (busyAction) return
    setBusyAction(action === 'stop' ? 'desktop-stop' : 'desktop-start')
    try {
      await setDesktopServices(action)
      if (action === 'stop') {
        useDesktop.getState().clearLiveOcr()
      }
      toast.success(
        action === 'stop'
          ? '已关闭 noVNC 与桥接（Claude Desktop 窗口保持运行）'
          : 'noVNC 与桌面桥接已连接',
      )
      await useDesktop.getState().refreshBridgeStatus()
      if (report) {
        await new Promise((resolve) => window.setTimeout(resolve, 800))
        await loadCheck(true)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : action === 'stop' ? '关闭 noVNC 与桥接失败' : '连接 noVNC 与桥接失败')
      if (report) await loadCheck(true)
    } finally {
      setBusyAction(null)
    }
  }

  async function handleDesktopWindow(action: 'start' | 'restart' | 'stop') {
    if (busyAction) return
    if (action === 'stop') {
      const confirmed = await confirmAction({
        tone: 'warning',
        icon: 'power',
        title: '停止 Claude 桌面窗口？',
        target: 'claude-vnc · :99 桌面窗口',
        targetMono: true,
        description: '会同步关闭 :99 中的 Claude Desktop 与 noVNC 代理，释放约 1.5 GB WSL 内存。',
        impacts: [
          { text: '不影响 CLI 会话与 WSL 网络代理（mihomo）', tone: 'safe' },
          { text: '未发送的桌面草稿可能丢失，下次需重新启动', tone: 'warn' },
        ],
        confirmLabel: '停止窗口',
        cancelLabel: '保留运行',
      })
      if (!confirmed) return
    }
    setBusyAction(action === 'start' ? 'window-start' : action === 'restart' ? 'window-restart' : 'window-stop')
    try {
      const status = await controlDesktopWindow(action)
      setWindowStatus({ ...status, wslRunning: true })
      if (action === 'stop') {
        useDesktop.getState().clearLiveOcr()
        useDesktop.setState((state) => ({
          bridge: { ...state.bridge, ready: false, vncOk: false, sseOk: false, controlOk: false, starting: false, checked: true },
          online: false,
        }))
        toast.success('已停止 Claude 桌面窗口与相关服务，内存已释放')
      } else if (action === 'restart') {
        useDesktop.setState({ vncNonce: Date.now() })
        toast.success('已重启 Claude 桌面窗口（:99）')
      } else {
        toast.success('已启动 Claude 桌面窗口（:99）')
      }
      await useDesktop.getState().refreshBridgeStatus()
      if (report) await loadCheck(true)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '操作 Claude 桌面窗口失败')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleInit(mode: 'sync' | 'full') {
    if (busyAction) return
    setBusyAction(mode)
    try {
      await runDesktopEnvInit(mode)
      toast.success(mode === 'sync' ? 'WSL 脚本已同步并重载服务' : 'WSL 美区环境初始化 / 修复完成')
      await new Promise((resolve) => window.setTimeout(resolve, mode === 'sync' ? 500 : 1200))
      await loadCheck(true)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '环境初始化失败')
      await loadCheck(true)
    } finally {
      setBusyAction(null)
    }
  }

  async function handleReset() {
    if (busyAction) return
    setConfirmReset(false)
    setBusyAction('reset')
    try {
      const data = await resetDesktopDeviceProfile()
      toast.success(`已重置为独立设备：${data.oldHostname || '旧主机'} → ${data.newHostname || '新主机'}`)
      await loadCheck(true)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '重置设备身份失败')
    } finally {
      setBusyAction(null)
    }
  }

  const summaryOk = report ? report.ok : false
  const busyLabel = busyAction ? BUSY_LABELS[busyAction] : ''
  const optionalItems: DesktopEnvItem[] = report?.optional || []
  const desktopItem = optionalItems.find((item) => item.id === 'desktop-services')
  const desktopActive = report
    ? Boolean(desktopItem?.active)
    : Boolean(bridge.ready && (bridge.vncOk || bridge.sseOk || bridge.controlOk))
  const windowStateLabel = windowStatus
    ? windowStatus.wslRunning === false
      ? 'WSL 已停止'
      : windowStatus.windowActive
        ? '运行中'
        : '已停止'
    : bridge.ready && bridge.vncOk
      ? '运行中'
      : '未检测'
  const windowStateOn = windowStatus ? Boolean(windowStatus.windowActive) : Boolean(bridge.ready && bridge.vncOk)
  const desktopBusy = busyAction === 'desktop-stop' || busyAction === 'desktop-start'
  const browserBusy = busyAction === 'normal' || busyAction === 'cdp' || busyAction === 'checks' || busyAction === 'browser-stop'

  return (
    <>
      <DialogShell open={open} onClose={onClose} className="settings-modal env-modal" ariaLabel="美区环境">
        <div className="settings-head env-head">
          <div>
            <div className="settings-kicker">WSL 环境</div>
            <h2 className="settings-title">美区环境</h2>
            <p className="env-subtitle">核心体检与按需服务分开管理，按需项随时开关。</p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭美区环境">
            <X size={16} />
          </Button>
        </div>

        <div className="settings-scroll env-scroll">
          <section className="env-section">
            <div className="env-summary-row">
              <div className={cn('env-summary', report ? (summaryOk ? 'is-ok' : 'is-warn') : '')}>
                {checking && !report ? (
                  <LoaderCircle size={15} className="animate-spin" />
                ) : report ? (
                  summaryOk ? <ShieldCheck size={15} /> : <CircleAlert size={15} />
                ) : checkError ? (
                  <CircleAlert size={15} />
                ) : (
                  <CircleDashed size={15} />
                )}
                <span>
                  {checking && !report
                    ? '正在检测…'
                    : report
                      ? summaryOk
                        ? `环境正常 · 核心 ${report.passed} / ${report.total}`
                        : `${Math.max(0, report.total - report.passed)} 项需要修复 · 核心 ${report.passed} / ${report.total}`
                      : checkError || '尚未检测，点击右侧「开始检测」'}
                </span>
              </div>
              <Button variant={report ? 'ghost' : 'primary'} size="sm" disabled={checking || Boolean(busyAction)} onClick={() => void loadCheck(false)}>
                <RefreshCw size={13} className={cn(checking && 'animate-spin')} />
                <span>{report ? '重新体检' : '开始检测'}</span>
              </Button>
            </div>

            <div className="env-actions-row">
              <Button variant="ghost" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleInit('sync')}>
                <Package size={13} />
                <span>同步脚本</span>
              </Button>
              <Button variant="primary" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleInit('full')}>
                <Wrench size={13} />
                <span>一键修复</span>
              </Button>
            </div>

            {busyLabel && (
              <div className="env-busy-line" role="status">
                <LoaderCircle size={13} className="animate-spin" />
                <span>{busyLabel}</span>
              </div>
            )}
          </section>

          <section className="env-section">
            <div className="env-section-title">
              <span>按需服务</span>
              <span className="env-count">随时开关</span>
            </div>

            <div className="env-ondemand-card">
              <div className="env-ondemand-row">
                <div className="env-ondemand-main">
                  <div className="env-ondemand-title">
                    <Monitor size={14} />
                    <span>noVNC 与桌面桥接</span>
                    <span className={cn('env-state-pill', desktopActive && 'is-on')}>{desktopActive ? '已连接' : '已关闭'}</span>
                  </div>
                  <div className="env-ondemand-desc">仅启停 noVNC、剪贴板与控制桥，不关闭 Claude Desktop 窗口</div>
                </div>
                <Switch
                  checked={desktopActive}
                  aria-label="开关桌面版 noVNC 与桥接"
                  disabled={Boolean(busyAction)}
                  onCheckedChange={() => void handleDesktopServices(desktopActive ? 'stop' : 'start')}
                  thumbContent={
                    desktopBusy ? <LoaderCircle size={12} className="animate-spin env-switch-spinner" /> : undefined
                  }
                />
              </div>

              <div className="env-ondemand-row env-ondemand-browser">
                <div className="env-ondemand-main">
                  <div className="env-ondemand-title">
                    <Power size={14} />
                    <span>Claude 桌面窗口</span>
                    <span className={cn('env-state-pill', windowStateOn && 'is-on')}>{windowStateLabel}</span>
                  </div>
                  <div className="env-ondemand-desc">管理 :99 内的 Xvnc + Claude Desktop（停止可释放约 1.5 GB 内存）</div>
                </div>
                <div className="env-actions-row env-ondemand-actions">
                  {windowStatus && !windowStatus.windowActive && (
                    <Button variant="ghost" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleDesktopWindow('start')}>
                      {busyAction === 'window-start' ? <LoaderCircle size={13} className="animate-spin" /> : <Power size={13} />}
                      <span>启动</span>
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleDesktopWindow('restart')}>
                    {busyAction === 'window-restart' ? <LoaderCircle size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                    <span>重启窗口</span>
                  </Button>
                  <Button variant="ghost" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleDesktopWindow('stop')}>
                    {busyAction === 'window-stop' ? <LoaderCircle size={13} className="animate-spin" /> : <PowerOff size={13} />}
                    <span>停止窗口</span>
                  </Button>
                </div>
              </div>

              <div className="env-ondemand-row env-ondemand-browser">
                <div className="env-ondemand-main">
                  <div className="env-ondemand-title">
                    <Globe size={14} />
                    <span>美区浏览器</span>
                    <span className="env-state-pill">Chrome 9333</span>
                  </div>
                  <div className="env-ondemand-desc">打开外部链接、测试与调试</div>
                </div>
                <div className="env-actions-row env-ondemand-actions">
                  <Button variant="ghost" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleBrowserAction('normal')}>
                    <Globe size={13} />
                    <span>浏览器</span>
                  </Button>
                  <Button variant="ghost" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleBrowserAction('cdp')}>
                    <Wrench size={13} />
                    <span>9333</span>
                  </Button>
                  <Button variant="ghost" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleBrowserAction('checks')}>
                    <ShieldCheck size={13} />
                    <span>测纯净度</span>
                  </Button>
                  <Button variant="ghost" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleCloseBrowser()}>
                    {busyAction === 'browser-stop' ? <LoaderCircle size={13} className="animate-spin" /> : <PowerOff size={13} />}
                    <span>关闭</span>
                  </Button>
                </div>
              </div>
            </div>

            {optionalItems.length ? (
              <div className="env-list env-list-optional">
                {optionalItems.map((item) => {
                  const state = item.state || (item.ok ? 'ok' : 'warn')
                  const friendlyName =
                    item.id === 'desktop-services'
                      ? 'noVNC 与桌面桥接'
                      : item.id === 'cdp-bridge'
                        ? '9333 调试桥'
                        : item.id === 'browser-fingerprint'
                          ? '浏览器指纹与 WebRTC'
                          : item.name.replace(/（[^）]*按需[^）]*）/g, '').trim()
                  return (
                    <div key={item.id} className={cn('env-item', `is-${state}`)}>
                      <span className="env-item-icon">
                        {state === 'ok' ? (
                          <CheckCircle2 size={14} />
                        ) : state === 'off' ? (
                          <CircleDashed size={14} />
                        ) : (
                          <CircleAlert size={14} />
                        )}
                      </span>
                      <div className="env-item-body">
                        <div className="env-item-name">
                          <span>{friendlyName}</span>
                          {state === 'off' && <span className="env-off-tag">未开启</span>}
                        </div>
                        {state !== 'off' && <div className="env-item-detail">{item.detail}</div>}
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : report ? (
              <div className="env-loading-line">暂无需展示的按需服务。</div>
            ) : null}
          </section>

          <section className="env-section">
            <div className="env-section-title">链接打开方式</div>
            <div className="env-link-row">
              <div>
                <div className="env-link-title">用 WSL 美区 Chrome 打开</div>
                <div className="env-link-desc">普通模式或 9333 调试模式</div>
              </div>
              <Select
                value={linkMode}
                onValueChange={changeLinkMode}
                options={LINK_MODE_OPTIONS}
                ariaLabel="回复链接打开方式"
              />
            </div>
          </section>

          <section className="env-section">
            <div className="env-section-title">
              <span>核心体检</span>
              <span className="env-count">{report ? `${report.passed} / ${report.total}` : checking ? '检测中…' : '—'}</span>
            </div>
            {checkError && (
              <div className="env-error-line" role="alert">
                <CircleAlert size={13} />
                <span>{checkError}</span>
              </div>
            )}
            {report?.items?.length ? (
              <div className="env-list">
                {report.items.map((item) => (
                  <div key={item.id} className={cn('env-item', item.ok ? 'is-ok' : 'is-fail')}>
                    <span className="env-item-icon">
                      {item.ok ? <CheckCircle2 size={14} /> : <CircleAlert size={14} />}
                    </span>
                    <div className="env-item-body">
                      <div className="env-item-name">{item.name}</div>
                      <div className="env-item-detail">{item.detail}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : checking ? (
              <div className="env-loading-line">
                <LoaderCircle size={14} className="animate-spin" /> 正在检测…
              </div>
            ) : (
              <div className="env-loading-line">默认不自动检测；点击上方「开始检测」后再运行 WSL 出口与环境体检。</div>
            )}
          </section>

          <section className="env-danger">
            <div>
              <div className="env-section-title">重置为独立设备</div>
              <p>更换设备标识并清空登录态与缓存，完成后需要重新登录 Claude。</p>
            </div>
            <Button variant="danger" size="sm" disabled={Boolean(busyAction)} onClick={() => setConfirmReset(true)}>
              <Trash2 size={13} />
              <span>重置身份…</span>
            </Button>
          </section>
        </div>

        <div className="settings-foot">
          <span className="settings-foot-note" />
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
        </div>
      </DialogShell>

      <DialogShell
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        className="confirm-modal"
        backdropClassName="modal-backdrop confirm-backdrop"
        role="alertdialog"
        ariaLabel="重置设备身份"
      >
        <div className="confirm-icon">
          <Trash2 size={18} />
        </div>
        <h3 className="confirm-title">把当前环境重置为独立设备？</h3>
        <p className="confirm-desc">
          将更换设备标识并清空登录态、浏览器资料与缓存，完成后需要重新登录 Claude，无法撤销。
        </p>
        <div className="confirm-actions">
          <Button variant="ghost" onClick={() => setConfirmReset(false)}>
            取消
          </Button>
          <Button variant="danger" onClick={() => void handleReset()}>
            确认重置
          </Button>
        </div>
      </DialogShell>
    </>
  )
}