import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  CheckCircle2,
  CircleAlert,
  Copy,
  Languages,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react'
import { api } from '../lib/api'
import { copyText, cn } from '../lib/utils'
import { useWorkbench } from '../store/useWorkbench'
import { Button } from './ui/Button'
import { DialogShell } from './ui/DialogShell'

interface DistroItem {
  distro: string
  isDefault: boolean
  running: boolean
  state: string
  version: number | null
}

interface TranslateTestResult {
  ok: boolean
  output?: string
  provider?: string
  error?: string
  latencyMs: number
}

const STEPS = ['WSL 环境检测', '翻译连通性', '安全默认确认'] as const

export function OnboardingDialog() {
  const open = useWorkbench((state) => state.onboardingOpen)
  const settings = useWorkbench((state) => state.settings)
  const health = useWorkbench((state) => state.health)
  const setOnboardingOpen = useWorkbench((state) => state.setOnboardingOpen)
  const setSettingsOpen = useWorkbench((state) => state.setSettingsOpen)
  const updateSettings = useWorkbench((state) => state.updateSettings)
  const refreshHealth = useWorkbench((state) => state.refreshHealth)

  const [step, setStep] = useState(0)
  const [distros, setDistros] = useState<DistroItem[]>([])
  const [selectedDistro, setSelectedDistro] = useState(settings?.distro || 'claude')
  const [loadingEnv, setLoadingEnv] = useState(false)
  const [testingTrans, setTestingTrans] = useState(false)
  const [testResult, setTestResult] = useState<TranslateTestResult | null>(null)
  const [finishing, setFinishing] = useState(false)

  useEffect(() => {
    if (!open) return
    setStep(0)
    setSelectedDistro(settings?.distro || 'claude')
    setTestResult(null)
    void loadEnv()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  async function loadEnv() {
    setLoadingEnv(true)
    try {
      const [res] = await Promise.all([api.wslDistros(), refreshHealth(true)])
      const list = res.distros || []
      setDistros(list)
      if (list.length > 0 && !list.some((d) => d.distro === selectedDistro)) {
        const preferred = list.find((d) => d.distro.toLowerCase() === 'claude') || list.find((d) => d.isDefault) || list[0]
        if (preferred) setSelectedDistro(preferred.distro)
      }
    } catch {
      // Keep health state when wsl.exe listing is unavailable
    } finally {
      setLoadingEnv(false)
    }
  }

  async function runTranslateTest() {
    setTestingTrans(true)
    try {
      const res = await api.testTranslation()
      setTestResult(res)
    } catch (error) {
      setTestResult({
        ok: false,
        error: error instanceof Error ? error.message : '翻译测试失败',
        latencyMs: 0,
      })
    } finally {
      setTestingTrans(false)
    }
  }

  async function finish(saveDistro: boolean) {
    if (finishing) return
    setFinishing(true)
    try {
      const patch: Record<string, unknown> = { onboardingDone: true }
      if (saveDistro && selectedDistro && selectedDistro !== settings?.distro) {
        patch.distro = selectedDistro
      }
      await updateSettings(patch)
      if (saveDistro && selectedDistro && selectedDistro !== settings?.distro) {
        await refreshHealth(true)
      }
      setOnboardingOpen(false)
    } finally {
      setFinishing(false)
    }
  }

  async function copyCmd(cmd: string) {
    if (await copyText(cmd)) toast.success('已复制命令')
  }

  const claude = health?.claude
  const translation = health?.translation
  const wslReady = distros.length > 0

  return (
    <DialogShell
      open={open}
      onClose={() => void finish(false)}
      className="onboarding-modal"
      ariaLabel="首次使用引导"
    >
      <div className="onboarding-head">
        <div>
          <h2 className="settings-title">欢迎使用 Claude ZH</h2>
          <p className="onboarding-sub">3 步完成环境与翻译核验，可随时跳过或在「设置」重新打开。</p>
        </div>
        <button type="button" className="icon-btn" aria-label="跳过引导" onClick={() => void finish(false)}>
          <X size={16} />
        </button>
      </div>

      <div className="onboarding-steps" role="tablist" aria-label="引导步骤">
        {STEPS.map((label, idx) => (
          <button
            key={label}
            type="button"
            className={cn('onboarding-step-pill', step === idx && 'is-active', idx < step && 'is-done')}
            onClick={() => setStep(idx)}
          >
            <span className="onboarding-step-num">{idx + 1}</span>
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div className="onboarding-body">
        {step === 0 && (
          <div className="onboarding-panel">
            <div className="onboarding-check-row">
              {wslReady ? (
                <CheckCircle2 size={16} className="onboarding-ok" />
              ) : (
                <CircleAlert size={16} className="onboarding-warn" />
              )}
              <div className="onboarding-check-copy">
                <strong>WSL2 发行版</strong>
                <span>
                  {wslReady
                    ? `已检测到 ${distros.length} 个发行版`
                    : '未检测到 WSL 发行版（请先安装 Ubuntu-24.04 并启用 WSL2）'}
                </span>
              </div>
              <Button variant="ghost" size="sm" onClick={() => void loadEnv()} disabled={loadingEnv}>
                <RefreshCw size={12} className={cn(loadingEnv && 'animate-spin')} /> 刷新
              </Button>
            </div>

            {wslReady && (
              <div className="onboarding-field">
                <label htmlFor="onboarding-distro">选择目标 WSL 发行版</label>
                <select
                  id="onboarding-distro"
                  className="onboarding-select"
                  value={selectedDistro}
                  onChange={(e) => setSelectedDistro(e.target.value)}
                >
                  {distros.map((d) => (
                    <option key={d.distro} value={d.distro}>
                      {d.distro}（{d.running ? '运行中' : '已停止'} · WSL{d.version ?? '?'}）
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="onboarding-check-row">
              {claude?.available ? (
                <CheckCircle2 size={16} className="onboarding-ok" />
              ) : (
                <CircleAlert size={16} className="onboarding-warn" />
              )}
              <div className="onboarding-check-copy">
                <strong>Claude Code CLI</strong>
                <span>
                  {claude?.available
                    ? `${claude.version || '已就绪'}（${claude.distro}）`
                    : claude?.error || '未检测到 claude CLI（确保发行版已安装 @anthropic-ai/claude-code）'}
                </span>
              </div>
            </div>

            {!wslReady && (
              <div className="onboarding-hint-box">
                <div className="onboarding-hint-title">
                  <Terminal size={13} /> 快速安装 WSL2 命令
                </div>
                <div className="onboarding-cmd-row">
                  <code>wsl --install Ubuntu-24.04 --name claude</code>
                  <button
                    type="button"
                    className="mini-link inline-flex items-center gap-1"
                    onClick={() => void copyCmd('wsl --install Ubuntu-24.04 --name claude')}
                  >
                    <Copy size={12} /> 复制
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {step === 1 && (
          <div className="onboarding-panel">
            <div className="onboarding-check-row">
              {translation?.llmAvailable ? (
                <CheckCircle2 size={16} className="onboarding-ok" />
              ) : translation?.googleFallback ? (
                <Languages size={16} className="onboarding-ok" />
              ) : (
                <CircleAlert size={16} className="onboarding-warn" />
              )}
              <div className="onboarding-check-copy">
                <strong>
                  {translation?.llmAvailable
                    ? '已检测到 LLM 翻译渠道'
                    : translation?.googleFallback
                      ? '默认使用 Google 免费翻译（免 Key 兜底）'
                      : '当前未配置任何翻译渠道'}
                </strong>
                <span>
                  所有翻译请求仅在 Windows 侧发起，绝不将中文发送到 WSL 隔离发行版。如需更自然的工程表达，可在 config.json 填写 LLM API Key。
                </span>
              </div>
            </div>

            <div className="onboarding-test-bar">
              <Button variant="primary" size="sm" onClick={() => void runTranslateTest()} disabled={testingTrans}>
                {testingTrans ? <LoaderCircle size={13} className="animate-spin" /> : <Languages size={13} />}
                测试翻译连通性
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setOnboardingOpen(false)
                  setSettingsOpen(true)
                }}
              >
                去设置查看
              </Button>
            </div>

            {testResult && (
              <div className={cn('onboarding-result', testResult.ok ? 'is-ok' : 'is-err')}>
                {testResult.ok ? (
                  <>
                    <strong>连通正常（{testResult.provider} · {testResult.latencyMs}ms）</strong>
                    <span>示例译文：{testResult.output}</span>
                  </>
                ) : (
                  <>
                    <strong>暂不可用</strong>
                    <span>{testResult.error}</span>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="onboarding-panel">
            <div className="onboarding-check-row">
              <ShieldCheck size={16} className="onboarding-ok" />
              <div className="onboarding-check-copy">
                <strong>安全默认已就绪</strong>
                <span>您可以放心开始使用；高风险自动化功能默认保持关闭。</span>
              </div>
            </div>
            <ul className="onboarding-safe-list">
              <li>CLI 权限模式：默认手动确认（执行敏感命令前弹出审批卡）。</li>
              <li>桌面自动化：默认关闭，仅复制英文、不自动代发。</li>
              <li>AT-SPI / OCR / 9333 调试口 / GPS 模拟：默认全部关闭，按需在侧栏开启。</li>
              <li>翻译边界：中文仅留在 Windows 宿主机，不传入 WSL <code>{selectedDistro}</code>。</li>
            </ul>
          </div>
        )}
      </div>

      <div className="onboarding-foot">
        <Button variant="ghost" size="sm" onClick={() => void finish(false)} disabled={finishing}>
          跳过
        </Button>
        <div className="inline-flex items-center gap-2">
          {step > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setStep((s) => s - 1)} disabled={finishing}>
              上一步
            </Button>
          )}
          {step < STEPS.length - 1 ? (
            <Button variant="primary" size="sm" onClick={() => setStep((s) => s + 1)}>
              下一步
            </Button>
          ) : (
            <Button variant="primary" size="sm" onClick={() => void finish(true)} disabled={finishing}>
              开始使用
            </Button>
          )}
        </div>
      </div>
    </DialogShell>
  )
}
