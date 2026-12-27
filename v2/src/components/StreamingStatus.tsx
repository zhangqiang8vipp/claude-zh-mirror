import { cn } from '../lib/utils'

const DOT_DELAYS = [0, 110, 220, 330, 165, 110, 220, 330, 440]

interface StreamingStatusProps {
  label: string
  className?: string
}

/**
 * Calm streaming footer indicator: a 3x3 breathing dot grid paired with a soft shimmer label.
 * Replaces the dangling block-level text caret without triggering layout shifts or JS timers.
 */
export function StreamingStatus({ label, className }: StreamingStatusProps) {
  return (
    <div className={cn('stream-status', className)} role="status" aria-live="polite">
      <span className="stream-dots" aria-hidden="true">
        {DOT_DELAYS.map((delay, index) => (
          <span
            key={index}
            className="stream-dot"
            style={{ animationDelay: `${delay}ms` }}
          />
        ))}
      </span>
      <span className="stream-status-label">{label}</span>
    </div>
  )
}
