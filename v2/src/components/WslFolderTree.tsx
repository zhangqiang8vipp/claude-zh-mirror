import { useEffect, useMemo, useRef, useState } from 'react'
import { useTree } from '@headless-tree/react'
import {
  asyncDataLoaderFeature,
  hotkeysCoreFeature,
  selectionFeature,
  type TreeConfig,
} from '@headless-tree/core'
import { ChevronRight, File as FileIcon, FileCode2, FileText, Folder, FolderOpen, LoaderCircle } from 'lucide-react'
import { api } from '../lib/api'
import { cn, formatBytes } from '../lib/utils'
import type { FolderEntry, FileEntry } from '../types'
import { Tooltip } from './ui/Tooltip'

export interface WslTreeNode {
  id: string
  name: string
  path: string
  isFolder: boolean
  size?: number | null
  truncated?: boolean
}

interface WslFolderTreeProps {
  mode: 'folders' | 'files'
  focusPath?: string | null
  focusKey?: number
  refreshKey?: number
  selectedPath?: string | null
  onSelectFolder?: (path: string) => void
  onOpenFile?: (path: string) => void
  onLoadError?: (message: string) => void
  emptyHint?: string
}

const ROOT_ID = '/'

function ancestorsOf(path: string): string[] {
  const parts = path.split('/').filter(Boolean)
  const result: string[] = [ROOT_ID]
  for (let i = 0; i < parts.length; i += 1) {
    result.push(`/${parts.slice(0, i + 1).join('/')}`)
  }
  return result
}

function baseName(path: string) {
  return path.split('/').filter(Boolean).pop() || 'WSL 根目录'
}

function fileIcon(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() || ''
  if (
    ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'css', 'scss', 'html', 'json', 'yaml', 'yml', 'toml', 'sh', 'ps1', 'sql'].includes(
      ext,
    )
  ) {
    return <FileCode2 size={14} />
  }
  if (['md', 'mdx', 'txt', 'log', 'rst'].includes(ext)) return <FileText size={14} />
  return <FileIcon size={14} />
}

export function WslFolderTree({
  mode,
  focusPath,
  focusKey = 0,
  refreshKey = 0,
  selectedPath,
  onSelectFolder,
  onOpenFile,
  onLoadError,
  emptyHint,
}: WslFolderTreeProps) {
  const initialFocus = focusPath && focusPath.startsWith('/') ? focusPath : mode === 'folders' ? '/home/claude' : '/home/claude'
  const [expandedItems, setExpandedItems] = useState<string[]>(() => {
    const ancestors = ancestorsOf(initialFocus)
    return ancestors
  })
  const [selectedItems, setSelectedItems] = useState<string[]>(() => [initialFocus])
  const [focusedItem, setFocusedItem] = useState<string | null>(() => initialFocus)
  const cacheRef = useRef<Map<string, WslTreeNode>>(new Map())
  const errorRef = useRef(onLoadError)
  errorRef.current = onLoadError

  if (cacheRef.current.size === 0) {
    cacheRef.current.set(ROOT_ID, { id: ROOT_ID, name: 'WSL 根目录', path: ROOT_ID, isFolder: true })
  }

  const dataLoader = useMemo<TreeConfig<WslTreeNode>['dataLoader']>(
    () => ({
      getItem: (itemId: string) => {
        const cached = cacheRef.current.get(itemId)
        if (cached) return cached
        return { id: itemId, name: baseName(itemId), path: itemId, isFolder: true }
      },
      getChildrenWithData: async (itemId: string) => {
        try {
          if (mode === 'folders') {
            const listing = await api.folders(itemId)
            return listing.entries.map((entry: FolderEntry) => {
              const data: WslTreeNode = {
                id: entry.posixPath,
                name: entry.name,
                path: entry.posixPath,
                isFolder: true,
              }
              cacheRef.current.set(data.id, data)
              return { id: data.id, data }
            })
          }
          const listing = await api.fileTree(itemId)
          return listing.entries.map((entry: FileEntry) => {
            const isFolder = entry.type === 'directory'
            const data: WslTreeNode = {
              id: entry.posixPath,
              name: entry.name,
              path: entry.posixPath,
              isFolder,
              size: entry.size,
            }
            cacheRef.current.set(data.id, data)
            return { id: data.id, data }
          })
        } catch (error) {
          errorRef.current?.(error instanceof Error ? error.message : '读取 WSL 目录失败')
          return []
        }
      },
    }),
    [mode],
  )

  const tree = useTree<WslTreeNode>({
    rootItemId: ROOT_ID,
    features: [asyncDataLoaderFeature, selectionFeature, hotkeysCoreFeature],
    dataLoader,
    getItemName: (item) => (item.getId() === ROOT_ID ? 'WSL 根目录' : item.getItemData()?.name || item.getItemName()),
    isItemFolder: (item) => item.getItemData()?.isFolder ?? true,
    state: { expandedItems, selectedItems, focusedItem },
    setExpandedItems,
    setSelectedItems,
    setFocusedItem,
    onPrimaryAction: (item) => {
      const data = item.getItemData()
      if (!data) return
      if (data.isFolder) onSelectFolder?.(data.path)
      else onOpenFile?.(data.path)
    },
  })

  // Keep external navigation (quick buttons / breadcrumb / refresh) in sync with the tree.
  useEffect(() => {
    if (!focusPath || !focusPath.startsWith('/')) return
    const ancestors = ancestorsOf(focusPath)
    setExpandedItems((current) => Array.from(new Set([...current, ...ancestors])))
    setSelectedItems([focusPath])
    setFocusedItem(focusPath)
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (cancelled) return
      try {
        const instance = tree.getItemInstance(focusPath)
        if (instance) {
          instance.select?.()
          void instance.scrollTo?.({ block: 'center' })
        }
      } catch {
        // item may not be loaded yet; expanded state will load it
      }
    }, 260)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusPath, focusKey, refreshKey])

  const items = tree.getItems()
  const selectedAll = selectedItems

  return (
    <div className="ht-tree-wrap">
      <div {...tree.getContainerProps('WSL 目录树')} className="ht-tree">
        {items.length === 0 && (
          <div className="ht-tree-empty">
            <LoaderCircle size={15} className="animate-spin" /> 正在读取目录…
          </div>
        )}
        {items.map((item) => {
          const data = item.getItemData()
          if (!data) return null
          const level = item.getItemMeta().level
          const isRoot = item.getId() === ROOT_ID
          const isSelected = selectedAll.includes(item.getId()) || (selectedPath != null && selectedPath === data.path)
          const expanded = item.isExpanded()
          const loading = item.isLoading()
          const props = item.getProps()
          return (
            <div
              key={item.getId()}
              {...props}
              className={cn(
                'ht-row',
                data.isFolder ? 'is-folder' : 'is-file',
                isRoot && 'is-root',
                isSelected && 'is-selected',
                item.isFocused() && 'is-focused',
                loading && 'is-loading',
              )}
              style={{ ...(props.style || {}), paddingLeft: 8 + level * 15 }}
              onDoubleClick={(event) => {
                props.onDoubleClick?.(event)
                if (data.isFolder) {
                  if (expanded) item.collapse()
                  else item.expand()
                }
              }}
            >
              <button
                type="button"
                className={cn('ht-toggle', !data.isFolder && 'is-leaf', expanded && 'is-expanded')}
                tabIndex={-1}
                aria-label={expanded ? '折叠' : '展开'}
                onClick={(event) => {
                  event.stopPropagation()
                  if (data.isFolder) {
                    if (expanded) item.collapse()
                    else item.expand()
                  }
                }}
              >
                {data.isFolder ? <ChevronRight size={13} /> : <span className="ht-leaf-dot" />}
              </button>
              <span className="ht-icon">
                {loading ? (
                  <LoaderCircle size={14} className="animate-spin" />
                ) : data.isFolder ? (
                  expanded ? (
                    <FolderOpen size={14} />
                  ) : (
                    <Folder size={14} />
                  )
                ) : (
                  fileIcon(data.name)
                )}
              </span>
              <Tooltip content={data.path} side="right" align="start">
                <span className="ht-name">{isRoot ? 'WSL 根目录' : data.name}</span>
              </Tooltip>
              {!data.isFolder && data.size != null && <span className="ht-size">{formatBytes(data.size)}</span>}
              {data.isFolder && expanded && loading && <span className="ht-loading-dot" />}
            </div>
          )
        })}
      </div>
      {items.length === 0 && emptyHint && <div className="ht-tree-hint">{emptyHint}</div>}
    </div>
  )
}