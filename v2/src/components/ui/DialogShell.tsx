import type { ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { cn } from '../../lib/utils'

interface DialogShellProps {
  open: boolean
  onClose: () => void
  children: ReactNode
  className?: string
  backdropClassName?: string
  role?: 'dialog' | 'alertdialog'
  ariaLabel: string
  closeOnBackdrop?: boolean
  zIndex?: number
}

const EASE_OUT = [0.22, 1, 0.36, 1] as const

/**
 * Motion-backed modal shell shared by every overlay dialog.
 * AnimatePresence keeps the panel mounted long enough to play the exit transition.
 */
export function DialogShell({
  open,
  onClose,
  children,
  className,
  backdropClassName,
  role = 'dialog',
  ariaLabel,
  closeOnBackdrop = true,
  zIndex,
}: DialogShellProps) {
  const reduceMotion = useReducedMotion()

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className={cn('motion-backdrop', backdropClassName || 'modal-backdrop')}
          role="presentation"
          style={zIndex ? { zIndex } : undefined}
          initial={reduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduceMotion ? 0 : 0.16, ease: 'easeOut' }}
          onMouseDown={(event) => {
            if (closeOnBackdrop && event.target === event.currentTarget) onClose()
          }}
        >
          <motion.div
            className={className}
            role={role}
            aria-modal="true"
            aria-label={ariaLabel}
            initial={reduceMotion ? false : { opacity: 0, y: 14, scale: 0.972 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.982 }}
            transition={{ duration: reduceMotion ? 0 : 0.22, ease: EASE_OUT }}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}