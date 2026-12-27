import { lazy, Suspense, useState } from 'react'
import {
  Braces,
  Check,
  ChevronDown,
  CircleAlert,
  FilePenLine,
  FileText,
  Globe,
  LoaderCircle,
  Search,
  Terminal,
  Wrench,
} from 'lucide-react'
import type { ToolCall, ToolPatchHunk } from '../types'
import { cn, summarizeToolInput } from '../lib/utils'
import { extractToolDiffs } from '../lib/tool-diffs'
import { Tooltip } from './ui/Tooltip'

const LazyDiffView = lazy(() => import('./DiffView').then((mod) => ({ default: mod.DiffView })))

function ToolIcon({ name }: { name: string }) {
  const lower = name.toLowerCase()
  if (lower.includes('bash') || lower.includes('terminal')) return <Terminal size={14} />
  if (lower.includes('read') || lower.includes('write')) return <FileText size={14} />
  if (lower.includes('edit') || lower.includes('patch')) return <FilePenLine size={14} />
  if (lower.includes('glob') || lower.includes('grep') || lower.includes('search')) return <Search size={14} />
  if (lower.includes('web') || lower.includes('fetch')) return <Globe size={14} />
  if (lower.includes('json')) return <Braces size={14} />
  return <Wrench size={14} />
}

export function ToolCard({ tool }: { tool: ToolCall }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const summary = summarizeToolInput(tool.input)
  const structuredPatch = Array.isArray(tool.structuredPatch) && tool.structuredPatch.length ? tool.structuredPatch : null
  const diffs = structuredPatch ? [] : extractToolDiffs(tool.name, tool.input)
  const patchFile = tool.filePath || String(tool.input?.file_path || tool.input?.path || tool.input?.filePath || '文件改动')
  const diffCount = structuredPatch ? structuredPatch.length : diffs.length
  const running = tool.status === 'running'
  const failed = tool.status === 'error' || tool.isError
  const elapsed = tool.progress?.elapsedSeconds != null ? `${Math.max(0, Math.floor(tool.progress.elapsedSeconds))}s` : ''

  async function copyResult() {
    try {
      await navigator.clipboard.writeText(tool.result || JSON.stringify(tool.input, null, 2))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    } catch {
      // ignore
    }
  }

  return (
    <div className={cn('tool-card', failed && 'tool-card-error', open && 'tool-card-open')}>
      <button type="button" className="tool-card-head" onClick={() => setOpen((value) => !value)}>
        <span className={cn('tool-card-icon', running && 'tool-card-icon-running', failed && 'tool-card-icon-error')}>
          {running ? <LoaderCircle size={14} className="animate-spin" /> : failed ? <CircleAlert size={14} /> : <ToolIcon name={tool.name} />}
        </span>
        <span className="tool-card-name">{tool.name}</span>
        <span className="tool-card-summary">{summary || '无参数'}</span>
        {diffCount > 0 && (
          <span className="tool-card-diff-badge">
            {structuredPatch ? `patch · ${diffCount} 段` : diffCount > 1 ? `${diffCount} 处 diff` : 'diff'}
          </span>
        )}
        <span className={cn('tool-card-status', running && 'is-running', failed && 'is-failed')}>
          {running ? (elapsed ? `运行中 ${elapsed}` : '运行中') : failed ? '失败' : <Check size={13} />}
        </span>
        <ChevronDown size={14} className={cn('tool-card-chevron', open && 'rotate-180')} />
      </button>
      {structuredPatch ? (
        <div className="tool-diff-list">
          <div className="tool-diff-block">
            <div className="tool-diff-head">
              <FilePenLine size={12} />
              <span className="tool-diff-label">官方 structuredPatch</span>
              <Tooltip content={patchFile}>
                <code>{patchFile}</code>
              </Tooltip>
            </div>
            <StructuredPatchView hunks={structuredPatch} />
          </div>
        </div>
      ) : (
        diffs.length > 0 && (
          <div className="tool-diff-list">
            {diffs.map((block) => (
              <div key={block.key} className="tool-diff-block">
                <div className="tool-diff-head">
                  <FilePenLine size={12} />
                  <span className="tool-diff-label">{block.label}</span>
                  <Tooltip content={block.filePath}>
                    <code>{block.filePath}</code>
                  </Tooltip>
                </div>
                <Suspense fallback={null}>
                  <LazyDiffView oldValue={block.oldValue} newValue={block.newValue} fileName={block.filePath} />
                </Suspense>
              </div>
            ))}
          </div>
        )
      )}
      {open && (
        <div className="tool-card-body">
          <div className="tool-card-section">
            <div className="tool-card-label">
              <span>参数</span>
              <button type="button" className="mini-link" onClick={copyResult}>
                {copied ? '已复制' : '复制'}
              </button>
            </div>
            <pre>{JSON.stringify(tool.input ?? {}, null, 2)}</pre>
          </div>
          {tool.result != null && (
            <div className="tool-card-section">
              <div className="tool-card-label">
                <span>结果</span>
                <span className="text-[10px] opacity-60">{tool.result.length} 字符</span>
              </div>
              <pre className={cn(failed && 'text-[var(--danger)]')}>{tool.result || '（空）'}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function StructuredPatchView({ hunks }: { hunks: ToolPatchHunk[] }) {
  return (
    <div className="patch-view">
      {hunks.map((hunk, hunkIndex) => (
        <div key={`${hunk.oldStart}-${hunk.newStart}-${hunkIndex}`} className="patch-hunk">
          <div className="patch-hunk-head">
            @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
          </div>
          {hunk.lines.map((line, lineIndex) => {
            const prefix = line[0]
            const kind = prefix === '+' ? 'add' : prefix === '-' ? 'del' : prefix === '\\' ? 'meta' : 'ctx'
            return (
              <div key={lineIndex} className={`patch-line is-${kind}`}>
                <span className="patch-prefix">{prefix === ' ' ? ' ' : prefix}</span>
                <span className="patch-text">{line.slice(1) || ' '}</span>
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}