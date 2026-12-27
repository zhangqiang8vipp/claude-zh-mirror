import { useEffect, useRef } from 'react'
import { Video, VideoPlayer, VideoSkin } from '@videojs/react/video'
import '@videojs/react/video/skin.css'
import { registerMediaPlayer } from '../../lib/media-playback'

interface VideoJsPlayerProps {
  src: string
  title: string
  muted?: boolean
  maxHeight?: number
}

export default function VideoJsPlayer({ src, title, muted = true, maxHeight = 420 }: VideoJsPlayerProps) {
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let detach = () => {}
    const bind = () => {
      const el = host.querySelector('video')
      if (el) {
        detach()
        detach = registerMediaPlayer(el)
      }
    }
    bind()
    const observer = new MutationObserver(bind)
    observer.observe(host, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      detach()
    }
  }, [src])

  return (
    <div ref={hostRef} className="vjs-wrap" style={{ maxHeight }}>
      <VideoPlayer title={title}>
        <VideoSkin>
          <Video src={src} muted={muted} playsInline preload="metadata" />
        </VideoSkin>
      </VideoPlayer>
    </div>
  )
}
