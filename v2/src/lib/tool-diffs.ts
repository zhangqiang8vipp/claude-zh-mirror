export interface ToolDiffBlock {
  key: string
  filePath: string
  label: string
  oldValue: string
  newValue: string
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asPath(input: Record<string, unknown>): string {
  return asString(input.file_path) || asString(input.path) || asString(input.filePath) || '未知文件'
}

/**
 * Extract before/after text from Claude Code file-editing tool inputs so the UI can render a
 * line-level diff without waiting for extra backend round-trips. Edit/MultiEdit/Write inputs are
 * already part of the official Agent SDK tool_use payload.
 */
export function extractToolDiffs(name: string, input: Record<string, unknown> | null | undefined): ToolDiffBlock[] {
  if (!input) return []
  const tool = String(name || '').toLowerCase()
  const filePath = asPath(input)

  if (tool === 'edit' || tool.endsWith('.edit')) {
    const oldValue = asString(input.old_string)
    const newValue = asString(input.new_string)
    if (!oldValue && !newValue) return []
    return [{ key: 'edit-0', filePath, label: oldValue ? '编辑' : '新增', oldValue, newValue }]
  }

  if (tool === 'multiedit' || tool.endsWith('.multiedit')) {
    const edits = Array.isArray(input.edits) ? input.edits : []
    return edits
      .map((edit, index) => {
        if (!edit || typeof edit !== 'object') return null
        const record = edit as Record<string, unknown>
        const oldValue = asString(record.old_string)
        const newValue = asString(record.new_string)
        if (!oldValue && !newValue) return null
        return {
          key: `multiedit-${index}`,
          filePath,
          label: edits.length > 1 ? `编辑 ${index + 1}/${edits.length}` : '编辑',
          oldValue,
          newValue,
        }
      })
      .filter((block): block is ToolDiffBlock => Boolean(block))
  }

  if (tool === 'write' || tool.endsWith('.write')) {
    const content = asString(input.content)
    if (!content) return []
    return [{ key: 'write-0', filePath, label: '写入文件', oldValue: '', newValue: content }]
  }

  return []
}

export function summarizeDiffStats(blocks: ToolDiffBlock[]): { blocks: number; added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const block of blocks) {
    const oldLines = block.oldValue ? block.oldValue.split('\n').length : 0
    const newLines = block.newValue ? block.newValue.split('\n').length : 0
    if (oldLines === 0) added += newLines
    else if (block.oldValue !== block.newValue) {
      removed += oldLines
      added += newLines
    }
  }
  return { blocks: blocks.length, added, removed }
}