import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Folder,
  FolderPlus,
  HardDrive,
  Home,
  LoaderCircle,
  X,
} from 'lucide-react'
import { api } from '../lib/api'
import { cn } from '../lib/utils'
import type { FolderEntry } from '../types'

const PROJECTS_ROOT = '/home/claude/projects'
const HOME_ROOT = '/home/claude'
const FS_ROOT = '/'

interface FolderPickerDialogProps {
  open: boolean
  currentCwd: string
  hasMessages: boolean
  onClose: () => void
  onSelect: (posixPath: string) => void
}

function parentPosix(target: string) {
  if (target === '/') return null
  const parts = target.split('/').filter(Boolean)
  parts.pop()
  return parts.length ? `/${parts.join('/')}` : '/'
}

export function FolderPickerDialog({ open, currentCwd, hasMessages, onClose, onSelect }: FolderPickerDialogProps) {
  const [path, setPath] = useState(PROJECTS_ROOT)
  const [parent, setParent] = useState<string | null>(HOME_ROOT)
  const [entries, setEntries] = useState<FolderEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setError(null)
    setCreating(false)
    setNewName('')
    const start = currentCwd && currentCwd.startsWith('/') ? currentCwd : PROJECTS_ROOT
    void load(start)
  }, [open, currentCwd])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, busy, onClose])

  async function load(target: string) {
    setLoading(true)
    setError(null)
    try {
      const res = await api.folders(target)
      setPath(res.path)
      setParent(res.parent)
      setEntries(res.entries)
    } catch (err) {
      setPath(target)
      setParent(parentPosix(target))
      setEntries([])
      setError(err instanceof Error ? err.message : '读取文件夹失败')
    } finally {
      setLoading(false)
    }
  }

  async function handleCreate() {
    const name = newName.trim()
    if (!name) return
    setBusy(true)
    setError(null)
    try {
      const created = await api.createFolder(path, name)
      setNewName('')
      setCreating(false)
      await load(created.posixPath)
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建文件夹失败')
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null

  const canCreate = path !== FS_ROOT
  const segments: Array<{ label: string; path: string }> = [{ label: '根目录', path: FS_ROOT }]
  const parts = path.split('/').filter(Boolean)
  parts.forEach((part, index) => {
    segments.push({ label: part, path: `/${parts.slice(0, index + 1).join('/')}` })
  })

  const displayPath = path === HOME_ROOT ? '~' : path.startsWith(`${HOME_ROOT}/`) ? `~${path.slice(HOME_ROOT.length)}` : path

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose() }}>
      <div className="folder-modal" role="dialog" aria-modal="true" aria-label="选择工作文件夹">
        <div className="folder-head">
          <div className="folder-head-mark">
            <Folder size={18} />
          </div>
          <div className="folder-head-copy">
            <h2>选择工作文件夹</h2>
            <p>浏览 WSL 内的任意目录；不会访问 Windows 磁盘，也不在 WSL 安装任何服务。</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="folder-quick">
          <button type="button" className={cn('folder-quick-btn', path === HOME_ROOT && 'is-active')} onClick={() => void load(HOME_ROOT)}>
            <Home size={13} /> 主目录
          </button>
          <button type="button" className={cn('folder-quick-btn', path === PROJECTS_ROOT && 'is-active')} onClick={() => void load(PROJECTS_ROOT)}>
            <Folder size={13} /> projects
          </button>
          <button type="button" className={cn('folder-quick-btn', path === FS_ROOT && 'is-active')} onClick={() => void load(FS_ROOT)}>
            <HardDrive size={13} /> 根目录
          </button>
          <span className="folder-quick-hint">WSL 全部真实目录 · 已屏蔽 /mnt /proc /sys /dev /run</span>
        </div>

        <div className="folder-crumbs">
          {parent && (
            <button type="button" className="folder-up-btn" onClick={() => void load(parent)} title="返回上一级">
              <ArrowLeft size={13} />
            </button>
          )}
          <div className="folder-crumb-list">
            {segments.map((segment, index) => (
              <span key={segment.path} className="folder-crumb-item">
                {index > 0 && <ChevronRight size={12} className="folder-crumb-sep" />}
                <button
                  type="button"
                  className={cn('folder-crumb', index === segments.length - 1 && 'is-current')}
                  onClick={() => void load(segment.path)}
                >
                  {segment.label}
                </button>
              </span>
            ))}
          </div>
        </div>

        <div className="folder-list">
          {loading && (
            <div className="folder-empty">
              <LoaderCircle size={16} className="animate-spin" /> 正在读取 WSL 文件夹…
            </div>
          )}
          {!loading && error && <div className="folder-error">{error}</div>}
          {!loading && !error && entries.length === 0 && (
            <div className="folder-empty">
              <Folder size={18} />
              <span>这个文件夹里还没有子文件夹，可以直接选择当前目录。</span>
            </div>
          )}
          {!loading && !error && entries.map((entry) => (
            <button key={entry.posixPath} type="button" className="folder-row" onClick={() => void load(entry.posixPath)}>
              <span className="folder-row-icon">
                <Folder size={15} />
              </span>
              <span className="folder-row-main">
                <span className="folder-row-name">{entry.name}</span>
                <span className="folder-row-path">{entry.posixPath}</span>
              </span>
              <ChevronRight size={14} className="folder-row-arrow" />
            </button>
          ))}
        </div>

        {creating && (
          <div className="folder-new-row">
            <FolderPlus size={15} />
            <input
              autoFocus
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void handleCreate()
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  setCreating(false)
                }
              }}
              placeholder="新文件夹名称"
              maxLength={80}
              disabled={busy}
            />
            <button type="button" className="btn-ghost" onClick={() => void handleCreate()} disabled={busy || !newName.trim()}>
              创建
            </button>
            <button type="button" className="btn-ghost" onClick={() => setCreating(false)} disabled={busy}>
              取消
            </button>
          </div>
        )}

        <div className="folder-foot">
          <div className="folder-foot-left">
            <button
              type="button"
              className="btn-ghost folder-new-btn"
              disabled={!canCreate || busy}
              title={canCreate ? '在当前位置新建文件夹' : '不能在根目录新建文件夹'}
              onClick={() => setCreating(true)}
            >
              <FolderPlus size={14} /> 新建文件夹
            </button>
            <span className="folder-selected-path" title={path}>{displayPath}</span>
          </div>
          <div className="folder-foot-right">
            <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button type="button" className="btn-primary" onClick={() => onSelect(path)} disabled={busy || loading || Boolean(error)}>
              <Check size={14} /> {hasMessages ? '在新文件夹中开会话' : '使用此文件夹'}
            </button>
          </div>
        </div>
        {hasMessages && (
          <div className="folder-foot-note">当前会话已有消息，选择新文件夹会基于它新建一个会话，原对话会保留在侧栏。</div>
        )}
      </div>
    </div>
  )
}