import { useEffect, useMemo, useRef, useState } from 'react'

export interface TypeaheadItem {
  id: string
  label: string
  hint?: string
  keywords?: string
}

interface UseTypeaheadOptions<T extends TypeaheadItem> {
  open: boolean
  items: T[]
  onChoose: (item: T) => void
  enabled?: boolean
  filter?: boolean
  alwaysNavigate?: boolean
}

export function typeaheadScore(item: TypeaheadItem, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return 1
  const label = item.label.toLowerCase()
  if (label === q) return 120
  if (label.startsWith(q)) return 100
  const direct = label.indexOf(q)
  if (direct >= 0) return 80 - Math.min(direct, 20)
  const meta = `${item.hint || ''} ${item.keywords || ''}`.toLowerCase()
  if (meta.includes(q)) return 55
  const combined = `${label} ${meta}`
  let cursor = 0
  for (const ch of q) {
    if (ch === ' ') continue
    const next = combined.indexOf(ch, cursor)
    if (next < 0) return -1
    cursor = next + 1
  }
  return 25
}

export function useTypeahead<T extends TypeaheadItem>({
  open,
  items,
  onChoose,
  enabled = true,
  filter = true,
  alwaysNavigate = false,
}: UseTypeaheadOptions<T>) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const onChooseRef = useRef(onChoose)
  onChooseRef.current = onChoose

  const matches = useMemo(() => {
    const raw = query.trim()
    if (!raw || !filter) return items
    return items
      .map((item, index) => ({ item, index, score: typeaheadScore(item, raw) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map((entry) => entry.item)
  }, [items, query, filter])

  useEffect(() => {
    if (!open) {
      setQuery('')
      setActiveIndex(0)
    }
  }, [open])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  useEffect(() => {
    if (activeIndex >= matches.length) setActiveIndex(0)
  }, [matches.length, activeIndex])

  useEffect(() => {
    if (!open || !enabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target as HTMLElement | null
      const typingTarget = Boolean(
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable),
      )
      const searching = query.trim().length > 0
      const canNavigate = alwaysNavigate || searching

      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (!canNavigate || matches.length === 0) return
        event.preventDefault()
        setActiveIndex((index) =>
          event.key === 'ArrowDown'
            ? (index + 1) % matches.length
            : (index - 1 + matches.length) % matches.length,
        )
        return
      }
      if ((event.key === 'Home' || event.key === 'End') && alwaysNavigate && matches.length > 0 && !typingTarget) {
        event.preventDefault()
        setActiveIndex(event.key === 'Home' ? 0 : matches.length - 1)
        return
      }
      if (event.key === 'Enter') {
        if (!canNavigate || matches.length === 0) return
        event.preventDefault()
        const chosen = matches[Math.min(activeIndex, matches.length - 1)]
        if (chosen) onChooseRef.current(chosen)
        return
      }
      if (event.key === 'Escape' && searching) {
        event.preventDefault()
        event.stopPropagation()
        setQuery('')
        return
      }
      if (typingTarget) return
      if (event.key === 'Backspace') {
        if (!query) return
        event.preventDefault()
        setQuery((value) => value.slice(0, -1))
        return
      }
      if (event.key === ' ' && !query) return
      if (event.key.length === 1) {
        event.preventDefault()
        setQuery((value) => value + event.key)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, enabled, alwaysNavigate, query, matches, activeIndex])

  const activeItem = matches.length ? matches[Math.min(activeIndex, matches.length - 1)] : null

  return { query, setQuery, matches, activeIndex, setActiveIndex, activeItem }
}