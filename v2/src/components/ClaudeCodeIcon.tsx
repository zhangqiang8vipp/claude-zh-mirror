import claudeCodeSvg from '@lobehub/icons-static-svg/icons/claudecode-color.svg?raw'
import { cn } from '../lib/utils'

/**
 * Official Claude Code mark, sourced from the open-source `@lobehub/icons-static-svg`
 * collection (MIT). Inlined so it keeps crisp edges and does not need a network request.
 */
export function ClaudeCodeIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <span
      className={cn('claude-code-icon', className)}
      style={{ width: size, height: size }}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: claudeCodeSvg }}
    />
  )
}