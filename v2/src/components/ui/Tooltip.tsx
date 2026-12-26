import type { ReactElement, ReactNode } from 'react'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import { cn } from '../../lib/utils'

interface TooltipProps {
  content: ReactNode
  children: ReactElement
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  delayDuration?: number
  className?: string
  disabled?: boolean
}

/**
 * Shared Radix tooltip. Replaces native `title` bubbles with a portal-rendered,
 * collision-aware and keyboard-accessible layer styled for the warm workbench.
 */
export function Tooltip({
  content,
  children,
  side = 'top',
  align = 'center',
  delayDuration = 320,
  className,
  disabled = false,
}: TooltipProps) {
  if (disabled || content === null || content === undefined || content === '') return children

  return (
    <TooltipPrimitive.Root delayDuration={delayDuration}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          className={cn('ui-tooltip', className)}
          side={side}
          align={align}
          sideOffset={7}
          collisionPadding={10}
          avoidCollisions
        >
          {content}
          <TooltipPrimitive.Arrow className="ui-tooltip-arrow" width={10} height={5} />
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

export const TooltipProvider = TooltipPrimitive.Provider