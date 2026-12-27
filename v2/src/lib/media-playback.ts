const activePlayers = new Set<HTMLMediaElement>()

/** Keep inline audio/video playback mutually exclusive across the whole workbench. */
export function registerMediaPlayer(el: HTMLMediaElement | null): () => void {
  if (!el) return () => {}
  const onPlay = () => {
    for (const other of activePlayers) {
      if (other !== el && !other.paused) {
        try {
          other.pause()
        } catch {
          // ignore detached element errors
        }
      }
    }
  }
  activePlayers.add(el)
  el.addEventListener('play', onPlay)
  return () => {
    el.removeEventListener('play', onPlay)
    activePlayers.delete(el)
  }
}

export function formatMediaDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return ''
  const total = Math.round(seconds)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}
