import * as SwitchPrimitive from '@radix-ui/react-switch'
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { cn } from '../../lib/utils'

export interface SwitchProps extends ComponentPropsWithoutRef<typeof SwitchPrimitive.Root> {
  thumbContent?: ReactNode
}

/**
 * Accessible switch powered by `@radix-ui/react-switch`, styled with Claude ZH's matte toggle track tokens.
 */
export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  { className, checked, thumbContent, ...props },
  ref,
) {
  return (
    <SwitchPrimitive.Root
      ref={ref}
      checked={checked}
      className={cn('toggle-track radix-switch', checked && 'is-on', className)}
      {...props}
    >
      {thumbContent ? (
        thumbContent
      ) : (
        <SwitchPrimitive.Thumb className="toggle-thumb radix-switch-thumb" />
      )}
    </SwitchPrimitive.Root>
  )
})
