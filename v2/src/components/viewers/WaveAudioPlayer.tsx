import { useEffect, useRef, useState } from 'react'
import WaveSurfer from 'wavesurfer.js'
import { Pause, Play, Repeat } from 'lucide-react'
import { formatMediaDuration, registerMediaPlayer } from '../../lib/media-playback'

const SPEEDS = [1, 1.25, 1.5, 2] as const

interface WaveAudioPlayerProps {
  src: string
  title: string
  height?: number
}

export default function WaveAudioPlayer({ src, title, height = 48 }: WaveAudioPlayerProps) {
  const waveRef = useRef<HTMLDivElement>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const wsRef = useRef<WaveSurfer | null>(null)
  const loopRef = useRef(false)
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(false)
  const [rate, setRate] = useState<number>(1)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(0)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    loopRef.current = loop
  }, [loop])

  useEffect(() => {
    const container = waveRef.current
    const media = audioRef.current
    if (!container || !media) return
    setReady(false)
    setError(null)
    setPlaying(false)
    setCurrent(0)
    setDuration(0)

    const detachMutex = registerMediaPlayer(media)
    const ws = WaveSurfer.create({
      container,
      media,
      height,
      waveColor: 'rgba(140, 126, 111, 0.42)',
      progressColor: '#bd5d3b',
      cursorColor: '#a2492b',
      cursorWidth: 2,
      barWidth: 2,
      barGap: 2,
      barRadius: 2,
      normalize: true,
      dragToSeek: true,
    })
    wsRef.current = ws

    ws.on('ready', (d) => {
      setDuration(d)
      setReady(true)
    })
    ws.on('timeupdate', (t) => setCurrent(t))
    ws.on('play', () => setPlaying(true))
    ws.on('pause', () => setPlaying(false))
    ws.on('finish', () => {
      if (loopRef.current) {
        ws.setTime(0)
        void ws.play()
      } else {
        setPlaying(false)
      }
    })
    ws.on('error', (err) => setError(err instanceof Error ? err.message : '音频加载失败'))

    return () => {
      detachMutex()
      wsRef.current = null
      ws.destroy()
    }
  }, [src, height])

  function togglePlay() {
    void wsRef.current?.playPause()
  }

  function cycleRate() {
    const next = SPEEDS[(SPEEDS.indexOf(rate as (typeof SPEEDS)[number]) + 1) % SPEEDS.length]
    setRate(next)
    wsRef.current?.setPlaybackRate(next)
  }

  return (
    <div className="wave-player">
      <audio ref={audioRef} src={src} preload="metadata" aria-label={title} />
      <div className="wave-player-row">
        <button
          type="button"
          className="wave-play-btn"
          aria-label={playing ? `暂停 ${title}` : `播放 ${title}`}
          onClick={togglePlay}
        >
          {playing ? <Pause size={14} /> : <Play size={14} fill="currentColor" />}
        </button>
        <div ref={waveRef} className="wave-canvas" />
      </div>
      <div className="wave-controls">
        <span className="wave-time">
          {formatMediaDuration(current)} / {duration ? formatMediaDuration(duration) : ready ? '0:00' : '…'}
        </span>
        <div className="wave-actions">
          <button
            type="button"
            className={`reply-media-btn ${loop ? 'is-active' : ''}`}
            aria-label="循环播放"
            aria-pressed={loop}
            onClick={() => setLoop((v) => !v)}
          >
            <Repeat size={11} />
          </button>
          <button type="button" className="reply-media-btn" onClick={cycleRate}>
            {rate}×
          </button>
        </div>
      </div>
      {error && <div className="viewer-inline-error">{error}</div>}
    </div>
  )
}
