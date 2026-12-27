import { useEffect, useRef } from 'react'
import { FileText, Folder, LoaderCircle } from 'lucide-react'
import type { FileSearchEntry } from '../types'
import { cn } from '../lib/utils'

interface FileMentionMenuProps {
  query: string
  results: FileSearchEntry[]
  loading: boolean
  activeIndex: number
  onActiveIndexChange: (index: number) => void
  onSelect: (entry: FileSearchEntry) => void
}

export function FileMentionMenu({
  query,
  results,
  loading,
  activeIndex,
  onActiveIndexChange,
  onSelect,
}: FileMentionMenuProps) {
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, results.length])

  return (
    <div className="slash-menu mention-menu" role="listbox" aria-label="引用工作区文件">
      <div className="slash-menu-head">
        <span className="slash-menu-title">引用文件 {query ? `@${query}` : '@'}</span>
        <span className="slash-menu-hint">↑↓ / Home·End · Enter/Tab 插入</span>
      </div>
      {loading && results.length === 0 ? (
        <div className="slash-menu-empty">
          <LoaderCircle size={13} className="animate-spin" /> 正在搜索文件…
        </div>
      ) : results.length === 0 ? (
        <div className="slash-menu-empty">未找到匹配文件</div>
      ) : (
        <div className="slash-menu-list">
          {results.map((entry, index) => (
            <button
              key={entry.posixPath}
              ref={(el) => {
                itemRefs.current[index] = el
              }}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              className={cn('slash-menu-item', index === activeIndex && 'is-active')}
              onMouseEnter={() => onActiveIndexChange(index)}
              onMouseDown={(event) => {
                event.preventDefault()
                onSelect(entry)
              }}
            >
              <span className="slash-menu-icon">
                {entry.type === 'directory' ? <Folder size={13} /> : <FileText size={13} />}
              </span>
              <span className="slash-menu-name">{entry.relPath}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
