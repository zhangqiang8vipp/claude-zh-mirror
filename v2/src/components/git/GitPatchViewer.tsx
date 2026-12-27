import { useMemo } from 'react'
import { PatchDiff } from '@pierre/diffs/react'

interface GitPatchViewerProps {
  patch: string
  diffStyle?: 'unified' | 'split'
}

/** Split multi-file unified diff output into per-file patches for @pierre/diffs PatchDiff. */
function splitPatchByFile(raw: string): Array<{ key: string; patch: string }> {
  if (!raw.trim()) return []
  const chunks: string[] = []
  const lines = raw.split(/\r?\n/)
  let buf: string[] = []
  for (const line of lines) {
    if (line.startsWith('diff --git ') && buf.length > 0) {
      chunks.push(buf.join('\n'))
      buf = [line]
    } else {
      buf.push(line)
    }
  }
  if (buf.length > 0) chunks.push(buf.join('\n'))
  return chunks.map((text, idx) => {
    const first = text.split('\n')[0] || `patch-${idx}`
    return { key: `${idx}-${first.slice(0, 80)}`, patch: `${text}\n` }
  })
}

export default function GitPatchViewer({ patch, diffStyle = 'unified' }: GitPatchViewerProps) {
  const files = useMemo(() => splitPatchByFile(patch), [patch])
  const isDark = typeof document !== 'undefined' && document.documentElement.classList.contains('dark')

  if (!files.length) return null

  return (
    <div className="pierre-diff-list">
      {files.map((item) => (
        <div key={item.key} className="pierre-diff-item">
          <PatchDiff
            patch={item.patch}
            disableWorkerPool
            options={{
              diffStyle,
              themeType: isDark ? 'dark' : 'light',
              overflow: 'scroll',
            }}
          />
        </div>
      ))}
    </div>
  )
}
