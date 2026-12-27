import Lightbox from 'yet-another-react-lightbox'
import Zoom from 'yet-another-react-lightbox/plugins/zoom'
import Thumbnails from 'yet-another-react-lightbox/plugins/thumbnails'
import Fullscreen from 'yet-another-react-lightbox/plugins/fullscreen'
import Captions from 'yet-another-react-lightbox/plugins/captions'
import Counter from 'yet-another-react-lightbox/plugins/counter'
import Download from 'yet-another-react-lightbox/plugins/download'
import 'yet-another-react-lightbox/styles.css'
import 'yet-another-react-lightbox/plugins/thumbnails.css'
import 'yet-another-react-lightbox/plugins/captions.css'
import 'yet-another-react-lightbox/plugins/counter.css'
import { Copy, ExternalLink, FolderOpen } from 'lucide-react'
import { mediaUrlOf } from '../../lib/reply-files'
import { formatBytes } from '../../lib/utils'

export interface LightboxImageItem {
  path: string
  uncPath: string
  size: number | null
}

interface ImageLightboxProps {
  items: LightboxImageItem[]
  index: number
  onClose: () => void
  onReveal: (path: string, action: 'reveal' | 'open') => void
  onCopyUnc: (uncPath: string) => void
}

export default function ImageLightbox({ items, index, onClose, onReveal, onCopyUnc }: ImageLightboxProps) {
  const open = index >= 0 && index < items.length
  const slides = items.map((item) => {
    const name = item.path.slice(item.path.lastIndexOf('/') + 1)
    return {
      src: mediaUrlOf(item.path),
      alt: name,
      title: name,
      description: `${item.size != null ? `${formatBytes(item.size)} · ` : ''}${item.path}`,
      download: mediaUrlOf(item.path, { download: true }),
    }
  })

  return (
    <Lightbox
      open={open}
      index={Math.max(0, index)}
      close={onClose}
      slides={slides}
      plugins={[Zoom, Fullscreen, Captions, Counter, Download, ...(items.length > 1 ? [Thumbnails] : [])]}
      zoom={{ maxZoomPixelRatio: 6, scrollToZoom: true }}
      captions={{ descriptionTextAlign: 'center', descriptionMaxLines: 2 }}
      carousel={{ finite: items.length <= 1 }}
      toolbar={{
        buttons: [
          <button
            key="reveal"
            type="button"
            className="yarl__button"
            title="在资源管理器中定位"
            aria-label="在资源管理器中定位"
            onClick={() => {
              const item = items[index]
              if (item) onReveal(item.path, 'reveal')
            }}
          >
            <FolderOpen size={18} />
          </button>,
          <button
            key="open"
            type="button"
            className="yarl__button"
            title="用系统默认应用打开"
            aria-label="用系统默认应用打开"
            onClick={() => {
              const item = items[index]
              if (item) onReveal(item.path, 'open')
            }}
          >
            <ExternalLink size={18} />
          </button>,
          <button
            key="copy"
            type="button"
            className="yarl__button"
            title="复制 UNC 路径"
            aria-label="复制 UNC 路径"
            onClick={() => {
              const item = items[index]
              if (item) onCopyUnc(item.uncPath)
            }}
          >
            <Copy size={18} />
          </button>,
          'close',
        ],
      }}
    />
  )
}
