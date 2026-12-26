import * as SelectPrimitive from '@radix-ui/react-select'
import { Check, ChevronDown } from 'lucide-react'
import { cn } from '../../lib/utils'

export interface SelectOption {
  value: string
  label: string
  hint?: string
  disabled?: boolean
}

interface SelectProps {
  value: string
  onValueChange: (value: string) => void
  options: SelectOption[]
  placeholder?: string
  ariaLabel?: string
  className?: string
  disabled?: boolean
}

/**
 * Shared Radix Select styled as the existing field control, replacing native
 * OS dropdowns with a portal-rendered list that matches the workbench palette.
 */
/** Radix Select reserves the empty string; map it to a sentinel so "default" options work. */
const EMPTY_VALUE = '__select_empty__'
const toItemValue = (value: string) => (value === '' ? EMPTY_VALUE : value)

export function Select({
  value,
  onValueChange,
  options,
  placeholder = '请选择',
  ariaLabel,
  className,
  disabled,
}: SelectProps) {
  return (
    <SelectPrimitive.Root
      value={toItemValue(value)}
      onValueChange={(next) => onValueChange(next === EMPTY_VALUE ? '' : next)}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger
        className={cn('ui-select-trigger field-input', className)}
        aria-label={ariaLabel}
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon asChild>
          <ChevronDown size={13} className="ui-select-chevron" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          className="ui-select-content"
          position="popper"
          sideOffset={5}
          collisionPadding={10}
        >
          <SelectPrimitive.Viewport className="ui-select-viewport">
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={toItemValue(option.value)}
                disabled={option.disabled}
                className="ui-select-item"
              >
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                {option.hint && <span className="ui-select-hint">{option.hint}</span>}
                <SelectPrimitive.ItemIndicator className="ui-select-check">
                  <Check size={13} />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}