import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Folder, FolderPlus, HardDrive, Home, Search, X } from 'lucide-react'
import { api } from '../lib/api'
import { cn } from '../lib/utils'
import { type TypeaheadItem, useTypeahead } from '../lib/useTypeahead'
import type { FolderEntry } from '../types'
import { WslFolderTree } from './WslFolderTree'
import { Button } from './ui/Button'
import { DialogShell } from './ui/DialogShell'
import { Tooltip } from './ui/Tooltip'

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
  const [searchResults, setSearchResults] = useState<FolderEntry[]>([])
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchTruncated, setSearchTruncated] = useState(false)
  const querySetterRef = useRef<(value: string) => void>(() => {})
  const resultRefs = useRef(new Map<string, HTMLButtonElement>())

  const searchRoot = useMemo(() => {
    if (selectedPath.startsWith(HOME_ROOT)) return HOME_ROOT
    if (selectedPath === FS_ROOT) return HOME_ROOT
    return selectedPath
  }, [selectedPath])
  const searchItems = useMemo<Array<TypeaheadItem & { folder: FolderEntry }>>(
    () =>
      searchResults.map((folder) => ({
        id: folder.posixPath,
        label: folder.name,
        hint: shortPath(folder.posixPath),
        keywords: folder.posixPath,
        folder,
      })),
    [searchResults],
  )

  function chooseSearchFolder(folder: FolderEntry) {
    setSelectedPath(folder.posixPath)
    setError(null)
    setFocusKey((value) => value + 1)
    querySetterRef.current('')
  }

  const typeahead = useTypeahead({
    open,
    enabled: !creating,
    filter: false,
    items: searchItems,
    onChoose: (item) => chooseSearchFolder(item.folder),
  })
  querySetterRef.current = typeahead.setQuery
  const searching = typeahead.query.trim().length > 0
  const activeSearchId = typeahead.activeItem?.id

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
    const query = typeahead.query.trim()
    if (!open || creating || !query) {
      setSearchResults([])
      setSearchLoading(false)
      setSearchTruncated(false)
      return
    }
    let cancelled = false
    setSearchResults([])
    setSearchLoading(true)
    setSearchTruncated(false)
    const timer = setTimeout(async () => {
      try {
        const response = await api.searchFolders(query, searchRoot, 24)
        if (cancelled) return
        setSearchResults(response.results)
        setSearchTruncated(Boolean(response.truncated))
      } catch (err) {
        if (cancelled) return
        setSearchResults([])
        setError(err instanceof Error ? err.message : '搜索文件夹失败')
      } finally {
        if (!cancelled) setSearchLoading(false)
      }
    }, 160)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, creating, typeahead.query, searchRoot])

  useEffect(() => {
    if (!searching || !activeSearchId) return
    resultRefs.current.get(activeSearchId)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [searching, activeSearchId, searchResults])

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

  const canCreate = selectedPath !== FS_ROOT
  const validSelection = Boolean(selectedPath) && selectedPath.startsWith('/') && selectedPath !== FS_ROOT

  return (
    <DialogShell
      open={open}
      onClose={onClose}
      closeOnBackdrop={!busy}
      className="folder-modal"
      ariaLabel="选择工作文件夹"
    >
        <div className="folder-head">
          <div className="folder-head-mark">
            <Folder size={18} />
          </div>
          <div className="folder-head-copy">
            <h2>选择工作文件夹</h2>
            <p>输入名称搜索或展开树选择 WSL 目录；不访问 Windows 磁盘，也不在 WSL 安装服务。</p>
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

        <div className="folder-search">
          <Search size={13} />
          <input
            value={typeahead.query}
            onChange={(event) => typeahead.setQuery(event.target.value)}
            placeholder="直接输入搜索文件夹…"
            aria-label="搜索文件夹"
            spellCheck={false}
          />
          {searching ? (
            <button
              type="button"
              className="folder-search-clear"
              onClick={() => typeahead.setQuery('')}
              aria-label="清除搜索"
            >
              <X size={12} />
            </button>
          ) : (
            <span className="folder-search-hint">↑↓ 跳转 · Enter 定位</span>
          )}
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
          {searching ? (
            <div className="folder-search-results">
              {searchLoading && searchResults.length === 0 ? (
                <div className="folder-search-state">搜索中…</div>
              ) : searchItems.length === 0 ? (
                <div className="folder-search-state">没有匹配的文件夹</div>
              ) : (
                searchItems.map((item) => {
                  const active = typeahead.activeItem?.id === item.id
                  return (
                      <Tooltip key={item.id} content={item.folder.posixPath}>
                        <button
                          type="button"
                          ref={(element) => {
                            if (element) resultRefs.current.set(item.id, element)
                            else resultRefs.current.delete(item.id)
                          }}
                          className={cn('folder-search-item', active && 'is-active')}
                          onClick={() => chooseSearchFolder(item.folder)}
                        >
                          <Folder size={14} />
                          <span className="folder-search-copy">
                            <span className="folder-search-name">{item.label}</span>
                            <span className="folder-search-path">{shortPath(item.folder.posixPath)}</span>
                          </span>
                        </button>
                      </Tooltip>
                    )
                })
              )}
              {!searchLoading && searchItems.length > 0 && (
                <div className="folder-search-foot">
                  {searchTruncated
                    ? `找到 ${searchItems.length} 个，结果已截断 · 继续输入缩小范围`
                    : `找到 ${searchItems.length} 个文件夹 · ↑↓ 跳转 · Enter 定位`}
                </div>
              )}
            </div>
          ) : (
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
          )}
        </div>

        {error && <div className="folder-error folder-error-inline">{error}</div>}

        <div className="folder-foot">
          <div className="folder-foot-left">
            <Tooltip content={canCreate ? '在选中目录新建文件夹' : '不能在根目录新建文件夹'}>
              <button
                type="button"
                className="btn-ghost folder-new-btn"
                disabled={!canCreate || busy}
                onClick={() => {
                  typeahead.setQuery('')
                  setCreating(true)
                }}
              >
                <FolderPlus size={14} /> 新建文件夹
              </button>
            </Tooltip>
            <Tooltip content={selectedPath}>
              <span className="folder-selected-path">
                {selectedPath === FS_ROOT ? '根目录不能直接作为工作区' : shortPath(selectedPath)}
              </span>
            </Tooltip>
          </div>
          <div className="folder-foot-right">
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() => onSelect(selectedPath)}
              disabled={busy || !validSelection}
            >
              <Check size={14} /> {hasMessages ? '在新文件夹中开会话' : '使用此文件夹'}
            </Button>
          </div>
        </div>
        {hasMessages && (
          <div className="folder-foot-note">当前会话已有消息，选择新文件夹会基于它新建一个会话，原对话会保留在侧栏。</div>
        )}
    </DialogShell>
  )
}