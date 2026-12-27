import { useEffect, useMemo, useRef } from 'react'
import {
  BookOpen,
  Bot,
  Brain,
  Bug,
  CircleAlert,
  CircleHelp,
  Command,
  Cpu,
  Eraser,
  FileCog,
  FileText,
  FlaskConical,
  FolderSearch,
  Gauge,
  GitBranch,
  GitPullRequest,
  History,
  Image,
  KeyRound,
  Languages,
  Layers,
  ListTree,
  LoaderCircle,
  Minimize2,
  Package,
  PieChart,
  Plug,
  Puzzle,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Target,
  Terminal,
  Users,
  Webhook,
  Workflow,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import type { SlashCommandInfo } from '../types'
import { cn } from '../lib/utils'
import { Tooltip } from './ui/Tooltip'

const ICON_RULES: Array<[RegExp, LucideIcon]> = [
  [/^(compact|compress)/i, Minimize2],
  [/^(clear|reset|new)$/i, Eraser],
  [/^goal$/i, Target],
  [/^plan/i, ListTree],
  [/^(usage|cost|stats|status)/i, Gauge],
  [/^(context|tokens?)/i, PieChart],
  [/^code-review|^review|pull.?request/i, GitPullRequest],
  [/^(advisor|think|ultra)/i, Sparkles],
  [/^help$/i, CircleHelp],
  [/^init$/i, FileCog],
  [/^(model|effort|fast)/i, Cpu],
  [/^(permission|security|sandbox|allow)/i, ShieldCheck],
  [/^(mcp|plugin)/i, Plug],
  [/^(agent|subagent|team)/i, Bot],
  [/^hook/i, Webhook],
  [/^(memory|remember|claude-md)/i, Brain],
  [/^(config|setting|theme|output-style|statusline)/i, Settings2],
  [/^(resume|history|rewind|fork|export|rewind)/i, History],
  [/^(doctor|debug|troubleshoot)/i, Stethoscope],
  [/bug/i, Bug],
  [/test/i, FlaskConical],
  [/^(skill|slash)/i, Puzzle],
  [/^(add-dir|dir|files?)/i, FolderSearch],
  [/^(doc|readme|explain|summary)/i, BookOpen],
  [/^(translate|language|locale)/i, Languages],
  [/^(image|screenshot|vision)/i, Image],
  [/^(install|update|upgrade|release|marketplace)/i, Package],
  [/^(login|logout|auth|account|key)/i, KeyRound],
  [/^(terminal|bash|shell)/i, Terminal],
  [/^(git|branch|commit|diff)/i, GitBranch],
  [/^(workflow|tasks?|todo)/i, Workflow],
  [/^(loop|schedule|repeat)/i, RefreshCw],
  [/^(search|find)/i, Search],
  [/^users?|^members?/i, Users],
  [/^(context|layers)/i, Layers],
  [/^(run|execute|quick)/i, Zap],
  [/^(setup|tools?)/i, Wrench],
  [/^(write|draft|note)/i, FileText],
]

export function iconForSlashCommand(name: string): LucideIcon {
  const clean = name.replace(/^\//, '')
  for (const [pattern, icon] of ICON_RULES) {
    if (pattern.test(clean)) return icon
  }
  return Command
}

export function filterSlashCommands(commands: SlashCommandInfo[], query: string): SlashCommandInfo[] {
  const needle = query.trim().toLowerCase().replace(/^\//, '')
  if (!needle) return commands
  const scored: Array<{ command: SlashCommandInfo; score: number; index: number }> = []
  commands.forEach((command, index) => {
    const name = command.name.toLowerCase()
    const aliases = (command.aliases || []).map((alias) => alias.toLowerCase())
    const desc = (command.description || '').toLowerCase()
    let score = 0
    if (name === needle) score = 100
    else if (name.startsWith(needle)) score = 80 - Math.min(20, name.length - needle.length)
    else if (aliases.some((alias) => alias === needle)) score = 75
    else if (aliases.some((alias) => alias.startsWith(needle))) score = 65
    else if (name.includes(needle)) score = 50
    else if (aliases.some((alias) => alias.includes(needle))) score = 40
    else if (desc.includes(needle)) score = 20
    if (score > 0) scored.push({ command, score, index })
  })
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map((item) => item.command)
}

export function SlashCommandMenu({
  query,
  commands,
  loading,
  error,
  activeIndex,
  onActiveIndexChange,
  onSelect,
  onRefresh,
}: {
  query: string
  commands: SlashCommandInfo[]
  loading: boolean
  error: string | null
  activeIndex: number
  onActiveIndexChange: (index: number) => void
  onSelect: (command: SlashCommandInfo) => void
  onRefresh: () => void
}) {
  const filtered = useMemo(() => filterSlashCommands(commands, query), [commands, query])
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, filtered.length])

  return (
    <div className="slash-menu" role="listbox" aria-label="Claude Code 斜杠命令">
      <div className="slash-menu-head">
        <span className="slash-menu-title">
          <Command size={13} />
          斜杠命令
          {filtered.length > 0 && <span className="slash-menu-count">{filtered.length}</span>}
        </span>
        <span className="slash-menu-meta">
          Claude Code · supportedCommands
          <Tooltip content="刷新斜杠命令">
            <button
              type="button"
              className="slash-refresh"
              onMouseDown={(event) => event.preventDefault()}
              onClick={onRefresh}
            >
              <RefreshCw size={12} className={cn(loading && 'animate-spin')} />
            </button>
          </Tooltip>
        </span>
      </div>

      <div className="slash-menu-list">
        {loading && commands.length === 0 && (
          <div className="slash-empty">
            <LoaderCircle size={14} className="animate-spin" />
            正在从原版 Claude Code 读取命令…
          </div>
        )}
        {!loading && error && commands.length === 0 && (
          <div className="slash-empty is-error">
            <CircleAlert size={14} />
            <span>{error}</span>
            <button type="button" className="slash-retry" onClick={onRefresh}>
              重试
            </button>
          </div>
        )}
        {!loading && !error && filtered.length === 0 && (
          <div className="slash-empty">
            {commands.length === 0 ? '暂无可用斜杠命令' : `没有匹配 “/${query}” 的命令`}
          </div>
        )}
        {filtered.map((command, index) => {
          const Icon = iconForSlashCommand(command.name)
          const active = index === activeIndex
          return (
            <button
              key={command.name}
              ref={(el) => {
                itemRefs.current[index] = el
              }}
              type="button"
              role="option"
              aria-selected={active}
              className={cn('slash-item', active && 'is-active')}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => onActiveIndexChange(index)}
              onClick={() => onSelect(command)}
            >
              <span className="slash-item-icon">
                <Icon size={15} />
              </span>
              <span className="slash-item-main">
                <span className="slash-item-title">
                  <span className="slash-item-name">/{command.name}</span>
                  {command.argumentHint && <span className="slash-item-args">{command.argumentHint}</span>}
                </span>
                {command.description && <span className="slash-item-desc">{command.description}</span>}
              </span>
              {active && <span className="slash-item-enter">↵</span>}
            </button>
          )
        })}
      </div>

      <div className="slash-menu-foot">
        <span>↑↓ / PgUp·PgDn / Home·End</span>
        <span>Enter / Tab 补全</span>
        <span>Esc 关闭</span>
      </div>
    </div>
  )
}