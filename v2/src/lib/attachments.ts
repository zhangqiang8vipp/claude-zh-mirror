import type { AttachmentPayload } from '../types'

const MAX_FILES = 8
const MAX_BYTES = 10 * 1024 * 1024
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

export interface DraftAttachment extends AttachmentPayload {
  id: string
  size: number
  kind: 'image' | 'document' | 'text'
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`))
    reader.readAsDataURL(file)
  })
}

function buildThumbnail(dataUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      try {
        const maxDim = 240
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(img.width * scale))
        canvas.height = Math.max(1, Math.round(img.height * scale))
        const ctx = canvas.getContext('2d')
        if (!ctx) return resolve(null)
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        resolve(canvas.toDataURL('image/webp', 0.78))
      } catch {
        resolve(null)
      }
    }
    img.onerror = () => resolve(null)
    img.src = dataUrl
  })
}

export async function readDraftAttachments(files: File[], existingCount = 0): Promise<{ added: DraftAttachment[]; errors: string[] }> {
  const added: DraftAttachment[] = []
  const errors: string[] = []
  const remaining = Math.max(0, MAX_FILES - existingCount)
  if (files.length > remaining) {
    errors.push(`最多同时附带 ${MAX_FILES} 个附件`)
  }
  for (const file of files.slice(0, remaining)) {
    if (file.size > MAX_BYTES) {
      errors.push(`${file.name} 超过 10MB 上限`)
      continue
    }
    try {
      const dataUrl = await readDataUrl(file)
      const comma = dataUrl.indexOf(',')
      const data = comma >= 0 ? dataUrl.slice(comma + 1) : ''
      if (!data) continue
      const mediaType = (file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'text/plain')).toLowerCase()
      const kind: DraftAttachment['kind'] = IMAGE_TYPES.has(mediaType)
        ? 'image'
        : mediaType === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
          ? 'document'
          : 'text'
      const thumbDataUrl = kind === 'image' ? await buildThumbnail(dataUrl) : null
      added.push({
        id: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        name: file.name || (kind === 'image' ? 'pasted-image.png' : 'attachment.txt'),
        mediaType,
        data,
        size: file.size,
        kind,
        thumbDataUrl,
      })
    } catch (error) {
      errors.push(error instanceof Error ? error.message : `读取 ${file.name} 失败`)
    }
  }
  return { added, errors }
}
