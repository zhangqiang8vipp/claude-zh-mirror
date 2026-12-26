import { ArrowUpRight, Braces, Compass, FileSearch, GitBranch, Sparkles, Terminal } from 'lucide-react'
import { useWorkbench } from '../store/useWorkbench'
import { compactPath } from '../lib/utils'

const SUGGESTIONS = [
  {
    icon: Compass,
    title: '梳理当前项目',
    text: '帮我检查当前项目的目录结构，说明主要模块和启动方式。',
    hint: '项目理解',
  },
  {
    icon: FileSearch,
    title: '排查一个问题',
    text: '帮我找出这个项目里最值得优先修复的三个问题，并说明原因。',
    hint: '代码审查',
  },
  {
    icon: Terminal,
    title: '给出执行方案',
    text: '先不要改文件，给我一个分步骤的实现计划，并指出可能的风险。',
    hint: '先想后做',
  },
  {
    icon: Braces,
    title: '写一个功能',
    text: '查看当前代码风格，然后实现一个小功能，并补上对应的测试。',
    hint: '编码实现',
  },
]

export function EmptyState() {
  const session = useWorkbench((state) => state.session)
  const setComposerDraft = useWorkbench((state) => state.setComposerDraft)

  function pick(text: string) {
    setComposerDraft(text)
    window.setTimeout(() => {
      const input = document.getElementById('composer-input') as HTMLTextAreaElement | null
      input?.focus()
      if (input) {
        input.setSelectionRange(input.value.length, input.value.length)
        input.style.height = 'auto'
        input.style.height = `${Math.min(input.scrollHeight, 220)}px`
      }
    }, 20)
  }

  return (
    <div className="empty-state">
      <div className="empty-mark">
        <span className="empty-mark-glow" />
        <Sparkles size={21} />
      </div>
      <h1 className="empty-title">今天想一起做点什么？</h1>
      <p className="empty-subtitle">
        中文输入与阅读，英文直达 WSL 里的原版 Claude Code。
        <br />
        Windows 只做界面、翻译与文件预览，不在 WSL 安装任何服务。
      </p>
      {session && (
        <div className="empty-context">
          <span className="empty-context-pill">
            <FolderGlyph /> {compactPath(session.cwd)}
          </span>
          <span className="empty-context-dot" />
          <span className="empty-context-pill">
            <GitBranch size={12} /> 原版 CLI 直连
          </span>
        </div>
      )}
      <div className="suggestion-grid">
        {SUGGESTIONS.map((item) => {
          const Icon = item.icon
          return (
            <button key={item.title} type="button" className="suggestion-card" onClick={() => pick(item.text)}>
              <span className="suggestion-icon">
                <Icon size={15} />
              </span>
              <span className="suggestion-body">
                <span className="suggestion-head">
                  <span className="suggestion-title">{item.title}</span>
                  <span className="suggestion-hint">{item.hint}</span>
                </span>
                <span className="suggestion-text">{item.text}</span>
              </span>
              <ArrowUpRight size={14} className="suggestion-arrow" />
            </button>
          )
        })}
      </div>
      <div className="empty-footnote">Enter 发送 · Shift + Enter 换行 · 中文会自动改写为英文后交给 Claude</div>
    </div>
  )
}

function FolderGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h5l2 2h8A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z" />
    </svg>
  )
}