import { useEffect, useRef } from 'react'
import { registerMediaPlayer } from '../../lib/media-playback'

interface VideoJsPlayerProps {
  src: string
  title: string
  muted?: boolean
  maxHeight?: number
}

// Native HTML5 video player (replaces heavy @videojs/react HLS/DASH bundle).
export default function VideoJsPlayer({ src, title, muted = true, maxHeight = 420 }: VideoJsPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    return registerMediaPlayer(el)
  }, [src])

  return (
    <div className="vjs-wrap" style={{ maxHeight }}>
      <video
        ref={videoRef}
        src={src}
        title={title}
        controls
        muted={muted}
        playsInline
        preload="metadata"
        style={{ width: '100%', maxHeight, display: 'block', borderRadius: 8, background: '#000' }}
      />
    </div>
  )
}
