import claudeSvg from '@lobehub/icons-static-svg/icons/claude-color.svg?raw'
import { cn } from '../lib/utils'

/**
 * Official Claude starburst mark, sourced from the open-source
 * `@lobehub/icons-static-svg` collection (MIT). Inlined so it stays crisp offline.
 */
export function ClaudeBrandIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <span
      className={cn('claude-brand-icon', className)}
      style={{ width: size, height: size }}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: claudeSvg }}
    />
  )
}