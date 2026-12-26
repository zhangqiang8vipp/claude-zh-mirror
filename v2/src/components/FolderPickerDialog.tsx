import { useEffect, useState } from 'react'
import { Check, Folder, FolderPlus, HardDrive, Home, X } from 'lucide-react'
import { api } from '../lib/api'
import { cn } from '../lib/utils'
import { WslFolderTree } from './WslFolderTree'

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

function initialPath(currentCwd: string) {
  if (currentCwd && currentCwd.startsWith('/')) return currentCwd
  return PROJECTS_ROOT
}

function shortPath(path: string) {
  if (path === HOME_ROOT) return '~'
  if (path.startsWith(`${HOME_ROOT}/`)) return `~${path.slice(HOME_ROOT.length)}`
  return path
}

export function FolderPickerDialog({ open, currentCwd, hasMessages, onClose, onSelect }: FolderPickerDialogProps) {
  const [selectedPath, setSelectedPath] = useState(() => initialPath(currentCwd))
  const [focusKey, setFocusKey] = useState(0)
  const [refreshKey, setRefreshKey] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setError(null)
    setCreating(false)
    setNewName('')
    setSelectedPath(initialPath(currentCwd))
    setFocusKey((value) => value + 1)
    setRefreshKey((value) => value + 1)
  }, [open, currentCwd])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, busy, onClose])

  function quickSelect(path: string) {
    setSelectedPath(path)
    setError(null)
    setFocusKey((value) => value + 1)
  }

  async function handleCreate() {
    const name = newName.trim()
    if (!name || selectedPath === FS_ROOT) return
    setBusy(true)
    setError(null)
    try {
      const created = await api.createFolder(selectedPath, name)
      setNewName('')
      setCreating(false)
      setSelectedPath(created.posixPath)
      setFocusKey((value) => value + 1)
      setRefreshKey((value) => value + 1)
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建文件夹失败')
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null

  const canCreate = selectedPath !== FS_ROOT
  const validSelection = Boolean(selectedPath) && selectedPath.startsWith('/') && selectedPath !== FS_ROOT

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div className="folder-modal" role="dialog" aria-modal="true" aria-label="选择工作文件夹">
        <div className="folder-head">
          <div className="folder-head-mark">
            <Folder size={18} />
          </div>
          <div className="folder-head-copy">
            <h2>选择工作文件夹</h2>
            <p>展开左侧树选择 WSL 内任意目录；不会访问 Windows 磁盘，也不在 WSL 安装任何服务。</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="folder-quick">
          <button
            type="button"
            className={cn('folder-quick-btn', selectedPath === HOME_ROOT && 'is-active')}
            onClick={() => quickSelect(HOME_ROOT)}
          >
            <Home size={13} /> 主目录
          </button>
          <button
            type="button"
            className={cn('folder-quick-btn', selectedPath === PROJECTS_ROOT && 'is-active')}
            onClick={() => quickSelect(PROJECTS_ROOT)}
          >
            <Folder size={13} /> projects
          </button>
          <button
            type="button"
            className={cn('folder-quick-btn', selectedPath === FS_ROOT && 'is-active')}
            onClick={() => quickSelect(FS_ROOT)}
          >
            <HardDrive size={13} /> 根目录
          </button>
          <span className="folder-quick-hint">WSL 全部真实目录 · 已屏蔽 /mnt /proc /sys /dev /run</span>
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
              placeholder={`在 ${shortPath(selectedPath)} 下新建文件夹`}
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

        <div className="folder-list folder-list-tree">
          <WslFolderTree
            key={`pick-${refreshKey}`}
            mode="folders"
            focusPath={selectedPath}
            focusKey={focusKey}
            refreshKey={refreshKey}
            selectedPath={selectedPath}
            onSelectFolder={(path) => {
              setSelectedPath(path)
              setError(null)
            }}
            onLoadError={(message) => setError(message)}
          />
        </div>

        {error && <div className="folder-error folder-error-inline">{error}</div>}

        <div className="folder-foot">
          <div className="folder-foot-left">
            <button
              type="button"
              className="btn-ghost folder-new-btn"
              disabled={!canCreate || busy}
              title={canCreate ? '在选中目录新建文件夹' : '不能在根目录新建文件夹'}
              onClick={() => setCreating(true)}
            >
              <FolderPlus size={14} /> 新建文件夹
            </button>
            <span className="folder-selected-path" title={selectedPath}>
              {selectedPath === FS_ROOT ? '根目录不能直接作为工作区' : shortPath(selectedPath)}
            </span>
          </div>
          <div className="folder-foot-right">
            <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={() => onSelect(selectedPath)}
              disabled={busy || !validSelection}
            >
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