import * as CheckboxPrimitive from '@radix-ui/react-checkbox'
import { Check } from 'lucide-react'
import { cn } from '../../lib/utils'

interface CheckboxProps {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  className?: string
  ariaLabel?: string
  disabled?: boolean
  id?: string
}

export function Checkbox({ checked, onCheckedChange, className, ariaLabel, disabled, id }: CheckboxProps) {
  return (
    <CheckboxPrimitive.Root
      id={id}
      className={cn('ui-checkbox', className)}
      checked={checked}
      onCheckedChange={(value) => onCheckedChange(value === true)}
      aria-label={ariaLabel}
      disabled={disabled}
    >
      <CheckboxPrimitive.Indicator className="ui-checkbox-indicator">
        <Check size={11} strokeWidth={3} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}