import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../../lib/utils'

/**
 * Shared button recipe powered by class-variance-authority.
 * Visual tokens still live in styles.css so existing dialogs keep their look.
 */
export const buttonVariants = cva('ui-button', {
  variants: {
    variant: {
      primary: 'btn-primary',
      ghost: 'btn-ghost',
      warning: 'btn-warn',
      danger: 'btn-danger',
    },
    size: {
      sm: 'btn-compact',
      md: '',
      icon: 'icon-btn',
    },
  },
  defaultVariants: {
    variant: 'ghost',
    size: 'md',
  },
})

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonVariants>

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant, size, className, type = 'button', ...props },
  ref,
) {
  return <button ref={ref} type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
})