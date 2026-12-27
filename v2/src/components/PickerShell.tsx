import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '../lib/utils'

interface PickerShellProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  align?: 'left' | 'right'
  trigger: ReactNode
  children: ReactNode
  className?: string
}

export function PickerShell({ open, onOpenChange, align = 'left', trigger, children, className }: PickerShellProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [maxHeight, setMaxHeight] = useState<number | null>(null)

  useLayoutEffect(() => {
    if (!open) {
      setMaxHeight(null)
      return
    }
    const update = () => {
      const rect = rootRef.current?.getBoundingClientRect()
      if (!rect) return
      // Clamp popover height below the 40px topbar so headers and search boxes are never covered or clipped.
      setMaxHeight(Math.max(180, Math.floor(rect.top - 56)))
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onOpenChange(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onOpenChange(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onOpenChange])

  return (
    <div className={cn('picker-anchor', className)} ref={rootRef}>
      {trigger}
      {open && (
        <div
          className={cn('picker-popover', align === 'right' && 'is-right')}
          style={maxHeight != null ? { maxHeight } : undefined}
        >
          {children}
        </div>
      )}
    </div>
  )
}