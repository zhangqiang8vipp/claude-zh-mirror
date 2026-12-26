import { useCallback, useEffect, useState } from 'react'
import {
  CheckCircle2,
  CircleAlert,
  Globe,
  LoaderCircle,
  Package,
  RefreshCw,
  ShieldCheck,
  Stethoscope,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  fetchDesktopEnvReport,
  openWslChromeWindow,
  readLinkOpenMode,
  resetDesktopDeviceProfile,
  runDesktopEnvInit,
  saveLinkOpenMode,
  type DesktopEnvReport,
  type DesktopLinkOpenMode,
} from '../lib/desktop'
import { cn } from '../lib/utils'
import { Button } from './ui/Button'
import { DialogShell } from './ui/DialogShell'
import { Select } from './ui/Select'

interface EnvironmentDialogProps {
  open: boolean
  onClose: () => void
}

type EnvBusyAction = 'normal' | 'cdp' | 'checks' | 'sync' | 'full' | 'reset' | null

const BUSY_LABELS: Record<Exclude<EnvBusyAction, null>, string> = {
  normal: '正在拉起 WSL 美区浏览器（普通模式）…',
  cdp: '正在拉起 WSL 美区浏览器并开启 9333 调试端口…',
  checks: '正在 WSL 美区浏览器中打开 4 大纯净度检测站…',
  sync: '正在同步 wsl-scripts 与 systemd 单元并重载服务…',
  full: '正在同步脚本、补齐依赖、启用 Linger 并拉起 :99 / mihomo / xfixes…',
  reset: '正在更换 hostname / machine-id，清空登录态、浏览器资料与缓存…',
}

const LINK_MODE_OPTIONS = [
  { value: 'wsl', label: '美区浏览器（普通）', hint: '无调试端口' },
  { value: 'wsl-cdp', label: '美区浏览器（9333 调试）', hint: '供 CDP 工具接入' },
]

export function EnvironmentDialog({ open, onClose }: EnvironmentDialogProps) {
  const [report, setReport] = useState<DesktopEnvReport | null>(null)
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
      const next = await fetchDesktopEnvReport()
      setReport(next)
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
    void loadCheck(false)
  }, [open, loadCheck])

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

  return (
    <>
      <DialogShell open={open} onClose={onClose} className="settings-modal env-modal" ariaLabel="美区环境">
        <div className="settings-head env-head">
          <div>
            <div className="settings-kicker">WSL2 · :99 · 拟人自动化</div>
            <h2 className="settings-title">美区环境</h2>
            <p className="env-subtitle">
              v2 与旧版共用同一套 WSL 美区指纹、:99 后台屏与拟人脚本；在这里体检、同步修复并控制回复链接使用的 WSL 美区浏览器。
            </p>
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
                ) : summaryOk ? (
                  <ShieldCheck size={15} />
                ) : (
                  <CircleAlert size={15} />
                )}
                <span>
                  {checking && !report
                    ? '正在全链路体检（核心服务 / 三域出口 / DNS / 浏览器指纹）…'
                    : report
                      ? summaryOk
                        ? `全部环境已就绪，开箱可用（${report.passed} / ${report.total}）`
                        : `发现 ${Math.max(0, report.total - report.passed)} 项待修复，可用下方「一键初始化 / 修复」（${report.passed} / ${report.total}）`
                      : checkError || '尚未体检'}
                </span>
              </div>
              <Button variant="ghost" size="sm" disabled={checking || Boolean(busyAction)} onClick={() => void loadCheck(false)}>
                <RefreshCw size={13} className={cn(checking && 'animate-spin')} />
                <span>重新体检</span>
              </Button>
            </div>

            <div className="env-actions-row">
              <Button variant="ghost" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleBrowserAction('normal')}>
                <Globe size={13} />
                <span>美区浏览器</span>
              </Button>
              <Button variant="ghost" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleBrowserAction('cdp')}>
                <Wrench size={13} />
                <span>开 9333</span>
              </Button>
              <Button variant="ghost" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleBrowserAction('checks')}>
                <ShieldCheck size={13} />
                <span>测纯净度</span>
              </Button>
              <Button variant="ghost" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleInit('sync')}>
                <Package size={13} />
                <span>仅同步脚本</span>
              </Button>
              <Button variant="primary" size="sm" disabled={Boolean(busyAction)} onClick={() => void handleInit('full')}>
                <Wrench size={13} />
                <span>一键初始化 / 修复</span>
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
            <div className="env-section-title">回复中的外部链接</div>
            <div className="env-link-row">
              <div>
                <div className="env-link-title">统一用 WSL 内置美区 Chrome 打开</div>
                <div className="env-link-desc">不调用 Windows 主机浏览器；普通模式无调试端口，9333 模式供外部 CDP 工具接入。</div>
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
              <span>全链路体检</span>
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
                <LoaderCircle size={14} className="animate-spin" /> 正在检查 WSL2、mihomo、VNC、剪贴板桥、脚本与浏览器指纹…
              </div>
            ) : (
              <div className="env-loading-line">暂无体检结果，点击上方「重新体检」。</div>
            )}
          </section>

          <section className="env-danger">
            <div>
              <div className="env-section-title">
                <Stethoscope size={13} className="inline" />
                <span>独立成第二台设备</span>
              </div>
              <p>
                更换 hostname / machine-id，清空克隆带来的登录态、Chrome 资料与聊天缓存并重启 WSL 服务；完成后需要重新登录 Claude。
              </p>
            </div>
            <Button variant="danger" size="sm" disabled={Boolean(busyAction)} onClick={() => setConfirmReset(true)}>
              <Trash2 size={13} />
              <span>重置身份…</span>
            </Button>
          </section>
        </div>

        <div className="settings-foot">
          <span className="settings-foot-note">与旧版 v1 共用 WSL 环境；初始化 / 修复是幂等的，可反复执行</span>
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
          将更换 hostname / machine-id，并清空 WSL 中克隆来的登录态、Chrome 资料目录与聊天缓存。Claude Desktop 需要重新登录，无法撤销。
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