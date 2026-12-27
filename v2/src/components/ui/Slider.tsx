import * as SliderPrimitive from '@radix-ui/react-slider'
import { forwardRef, type ComponentPropsWithoutRef } from 'react'
import { cn } from '../../lib/utils'

/**
 * Theme-matched slider powered by `@radix-ui/react-slider`.
 */
export const Slider = forwardRef<HTMLSpanElement, ComponentPropsWithoutRef<typeof SliderPrimitive.Root>>(
  function Slider({ className, ...props }, ref) {
    return (
      <SliderPrimitive.Root ref={ref} className={cn('radix-slider', className)} {...props}>
        <SliderPrimitive.Track className="radix-slider-track">
          <SliderPrimitive.Range className="radix-slider-range" />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb className="radix-slider-thumb" />
      </SliderPrimitive.Root>
    )
  },
)
