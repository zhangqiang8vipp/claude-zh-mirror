import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog'
import { useEffect, useRef, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { AlertTriangle, Info, Power, Trash2, Undo2 } from 'lucide-react'
import { create } from 'zustand'
import { cn } from '../../lib/utils'
import { buttonVariants } from './Button'
import { Tooltip } from './Tooltip'

export type ConfirmTone = 'danger' | 'warning' | 'info'
export type ConfirmIcon = 'trash' | 'power' | 'undo' | 'alert' | 'info'
export type ConfirmImpactItem = string | { text: string; tone?: 'neutral' | 'warn' | 'danger' | 'safe' }

export interface ConfirmOptions {
  title: string
  description?: string
  /** Highlighted target identifier (e.g. distro name, file path, session title). */
  target?: string
  /** Whether the target represents a path/command rendered in monospace. */
  targetMono?: boolean
  /** Short consequence rows shown under the description. */
  impacts?: ConfirmImpactItem[]
  tone?: ConfirmTone
  icon?: ConfirmIcon
  confirmLabel?: string
  cancelLabel?: string
  closeOnBackdrop?: boolean
}

interface ConfirmDialogProps extends ConfirmOptions {
  open: boolean
  busy?: boolean
  children?: ReactNode
  onCancel: () => void
  onConfirm: () => void
}

interface PendingConfirmRequest {
  id: number
  options: ConfirmOptions
  resolve: (confirmed: boolean) => void
}

interface ConfirmStore {
  queue: PendingConfirmRequest[]
  enqueue: (options: ConfirmOptions) => Promise<boolean>
  settleCurrent: (confirmed: boolean) => void
}

let nextRequestId = 1

const useConfirmStore = create<ConfirmStore>((set, get) => ({
  queue: [],
  enqueue(options) {
    return new Promise<boolean>((resolve) => {
      const request: PendingConfirmRequest = { id: nextRequestId++, options, resolve }
      set((state) => ({ queue: [...state.queue, request] }))
    })
  },
  settleCurrent(confirmed) {
    const [current, ...rest] = get().queue
    if (!current) return
    set({ queue: rest })
    current.resolve(confirmed)
  },
}))

/**
 * Imperative replacement for `window.confirm`.
 * Mount `<ConfirmDialogHost />` once near the app root.
 */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  return useConfirmStore.getState().enqueue(options)
}

function renderIcon(icon: ConfirmIcon | undefined, tone: ConfirmTone) {
  const kind: ConfirmIcon = icon || (tone === 'danger' ? 'trash' : tone === 'warning' ? 'alert' : 'info')
  switch (kind) {
    case 'trash':
      return <Trash2 size={19} strokeWidth={1.9} />
    case 'power':
      return <Power size={19} strokeWidth={1.9} />
    case 'undo':
      return <Undo2 size={19} strokeWidth={1.9} />
    case 'alert':
      return <AlertTriangle size={19} strokeWidth={1.9} />
    default:
      return <Info size={19} strokeWidth={1.9} />
  }
}

const EASE_OUT = [0.22, 1, 0.36, 1] as const

/**
 * Accessible AlertDialog powered by `@radix-ui/react-alert-dialog` and `motion/react`.
 * Radix handles strict WAI-ARIA roles, focus trap, scroll lock, and restore focus;
 * destructive/warning prompts safely focus Cancel by default.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  target,
  targetMono = false,
  impacts,
  tone = 'danger',
  icon,
  confirmLabel = '确定',
  cancelLabel = '取消',
  busy = false,
  closeOnBackdrop = true,
  children,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const reduceMotion = useReducedMotion()
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null)
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null)
  const settledRef = useRef(false)

  useEffect(() => {
    if (open) settledRef.current = false
  }, [open])

  const safeCancel = () => {
    if (busy || settledRef.current) return
    settledRef.current = true
    onCancel()
  }

  const safeConfirm = () => {
    if (busy || settledRef.current) return
    settledRef.current = true
    onConfirm()
  }

  const buttonVariant = tone === 'danger' ? 'danger' : tone === 'warning' ? 'warning' : 'primary'

  return (
    <AlertDialogPrimitive.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) safeCancel()
      }}
    >
      <AnimatePresence>
        {open && (
          <AlertDialogPrimitive.Portal forceMount>
            <AlertDialogPrimitive.Overlay forceMount asChild>
              <motion.div
                className="modal-backdrop confirm-backdrop-v2"
                initial={reduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: reduceMotion ? 0 : 0.16, ease: 'easeOut' }}
                onMouseDown={(event) => {
                  if (closeOnBackdrop && !busy && event.target === event.currentTarget) safeCancel()
                }}
              >
                <AlertDialogPrimitive.Content
                  forceMount
                  asChild
                  onOpenAutoFocus={(event) => {
                    event.preventDefault()
                    const preferred = tone === 'info' ? confirmBtnRef.current : cancelBtnRef.current
                    preferred?.focus()
                  }}
                  onEscapeKeyDown={(event) => {
                    if (busy) {
                      event.preventDefault()
                      return
                    }
                    event.preventDefault()
                    safeCancel()
                  }}
                >
                  <motion.div
                    className={cn('confirm-modal-v2', `is-${tone}`)}
                    initial={reduceMotion ? false : { opacity: 0, y: 14, scale: 0.972 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.982 }}
                    transition={{ duration: reduceMotion ? 0 : 0.22, ease: EASE_OUT }}
                  >
                    <div className="confirm-v2-inner">
                      <span className={cn('confirm-accent-glow', `is-${tone}`)} aria-hidden="true" />
                      <motion.div
                        className={cn('confirm-icon-v2', `is-${tone}`)}
                        initial={reduceMotion ? false : { scale: 0.78, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={{ duration: reduceMotion ? 0 : 0.22, ease: EASE_OUT }}
                      >
                        {renderIcon(icon, tone)}
                      </motion.div>

                      <AlertDialogPrimitive.Title className="confirm-v2-title">
                        {title}
                      </AlertDialogPrimitive.Title>

                      {target && (
                        <Tooltip content={target}>
                          <div className={cn('confirm-target-chip', targetMono && 'is-mono')}>
                            {target}
                          </div>
                        </Tooltip>
                      )}

                      {description ? (
                        <AlertDialogPrimitive.Description className="confirm-v2-desc">
                          {description}
                        </AlertDialogPrimitive.Description>
                      ) : (
                        <AlertDialogPrimitive.Description className="sr-only">
                          {title}
                        </AlertDialogPrimitive.Description>
                      )}

                      {impacts && impacts.length > 0 && (
                        <ul className="confirm-impacts">
                          {impacts.map((raw, index) => {
                            const item =
                              typeof raw === 'string'
                                ? { text: raw, tone: 'neutral' as const }
                                : { text: raw.text, tone: raw.tone || 'neutral' }
                            return (
                              <li key={`${index}-${item.text}`} className={cn('confirm-impact-item', `is-${item.tone}`)}>
                                <span className="confirm-impact-dot" aria-hidden="true" />
                                <span>{item.text}</span>
                              </li>
                            )
                          })}
                        </ul>
                      )}

                      {children}

                      <div className="confirm-v2-actions">
                        <AlertDialogPrimitive.Cancel asChild>
                          <button
                            ref={cancelBtnRef}
                            type="button"
                            className={cn(buttonVariants({ variant: 'ghost' }), 'confirm-v2-btn')}
                            disabled={busy}
                            onClick={(event) => {
                              event.preventDefault()
                              safeCancel()
                            }}
                          >
                            <span>{cancelLabel}</span>
                            <kbd className="confirm-kbd">Esc</kbd>
                          </button>
                        </AlertDialogPrimitive.Cancel>
                        <AlertDialogPrimitive.Action asChild>
                          <button
                            ref={confirmBtnRef}
                            type="button"
                            className={cn(buttonVariants({ variant: buttonVariant }), 'confirm-v2-btn')}
                            disabled={busy}
                            onClick={(event) => {
                              event.preventDefault()
                              safeConfirm()
                            }}
                          >
                            {confirmLabel}
                          </button>
                        </AlertDialogPrimitive.Action>
                      </div>
                    </div>
                  </motion.div>
                </AlertDialogPrimitive.Content>
              </motion.div>
            </AlertDialogPrimitive.Overlay>
          </AlertDialogPrimitive.Portal>
        )}
      </AnimatePresence>
    </AlertDialogPrimitive.Root>
  )
}

export function ConfirmDialogHost() {
  const current = useConfirmStore((state) => state.queue[0] || null)
  const settleCurrent = useConfirmStore((state) => state.settleCurrent)

  return (
    <ConfirmDialog
      open={Boolean(current)}
      title={current?.options.title || ''}
      description={current?.options.description}
      target={current?.options.target}
      targetMono={current?.options.targetMono}
      impacts={current?.options.impacts}
      tone={current?.options.tone || 'danger'}
      icon={current?.options.icon}
      confirmLabel={current?.options.confirmLabel}
      cancelLabel={current?.options.cancelLabel}
      closeOnBackdrop={current?.options.closeOnBackdrop ?? true}
      onCancel={() => settleCurrent(false)}
      onConfirm={() => settleCurrent(true)}
    />
  )
}
