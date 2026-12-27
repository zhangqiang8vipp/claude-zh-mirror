import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react'
import type { FileSearchEntry, SlashCommandInfo } from '../types'

export interface ComposerMentionInputHandle {
  focus: () => void
  insertMention: (entry: FileSearchEntry) => void
  insertSlashCommand: (command: SlashCommandInfo) => void
  setTextAndCaretEnd: (text: string) => void
}

interface ComposerMentionInputProps {
  id?: string
  value: string
  placeholder: string
  ariaLabel?: string
  disabled?: boolean
  onChange: (value: string, textBeforeCaret: string) => void
  onCaretChange: (textBeforeCaret: string) => void
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
  onPasteFiles: (files: File[]) => void
}

const SVG_NS = 'http://www.w3.org/2000/svg'
const CHIP_CLASS = 'composer-mention-chip'
const CHIP_ATTR = 'data-mention-path'
const CHIP_TYPE_ATTR = 'data-mention-type'
const SLASH_ATTR = 'data-slash-name'
const CHIP_REMOVE_CLASS = 'composer-mention-x'
const HYDRATE_MENTION_RE = /(^|\s)(@([^\s@]+(?:\/[^\s@]*|\.[A-Za-z0-9]{1,12})))(?=\s|$)/g

function createSvgIcon(kind: 'file' | 'directory' | 'slash' | 'close'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', kind === 'close' ? '10' : '12')
  svg.setAttribute('height', kind === 'close' ? '10' : '12')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', kind === 'close' ? '1.8' : '1.4')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(SVG_NS, 'path')
  if (kind === 'directory') {
    path.setAttribute('d', 'M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.3 1.5h4.7A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z')
  } else if (kind === 'slash') {
    path.setAttribute('d', 'M10 2.5 6 13.5M3.5 6h9M3 10h9')
  } else if (kind === 'close') {
    path.setAttribute('d', 'M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5')
  } else {
    path.setAttribute('d', 'M4 2.5h5.2L12.5 5.8v7.7a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1zM9 2.5v3.5h3.5')
  }
  svg.appendChild(path)
  return svg
}

function createSlashChip(commandName: string, description?: string): HTMLSpanElement {
  const cleanName = commandName.replace(/^\//, '')
  const chip = document.createElement('span')
  chip.className = `${CHIP_CLASS} is-slash`
  chip.contentEditable = 'false'
  chip.setAttribute(SLASH_ATTR, cleanName)
  chip.setAttribute('title', description ? `/${cleanName} — ${description}` : `/${cleanName}`)

  const icon = document.createElement('span')
  icon.className = 'composer-mention-icon'
  icon.appendChild(createSvgIcon('slash'))

  const label = document.createElement('span')
  label.className = 'composer-mention-label'
  label.textContent = `/${cleanName}`

  const removeBtn = document.createElement('button')
  removeBtn.type = 'button'
  removeBtn.className = CHIP_REMOVE_CLASS
  removeBtn.tabIndex = -1
  removeBtn.setAttribute('aria-label', `移除命令 /${cleanName}`)
  removeBtn.appendChild(createSvgIcon('close'))

  chip.appendChild(icon)
  chip.appendChild(label)
  chip.appendChild(removeBtn)
  return chip
}

function createMentionChip(relPath: string, type: 'file' | 'directory' = 'file'): HTMLSpanElement {
  const chip = document.createElement('span')
  chip.className = type === 'directory' ? `${CHIP_CLASS} is-dir` : CHIP_CLASS
  chip.contentEditable = 'false'
  chip.setAttribute(CHIP_ATTR, relPath)
  chip.setAttribute(CHIP_TYPE_ATTR, type)
  chip.setAttribute('title', `@${relPath}`)

  const icon = document.createElement('span')
  icon.className = 'composer-mention-icon'
  icon.appendChild(createSvgIcon(type))

  const label = document.createElement('span')
  label.className = 'composer-mention-label'
  label.textContent = `@${relPath}`

  const removeBtn = document.createElement('button')
  removeBtn.type = 'button'
  removeBtn.className = CHIP_REMOVE_CLASS
  removeBtn.tabIndex = -1
  removeBtn.setAttribute('aria-label', `移除引用 ${relPath}`)
  removeBtn.appendChild(createSvgIcon('close'))

  chip.appendChild(icon)
  chip.appendChild(label)
  chip.appendChild(removeBtn)
  return chip
}

function isMentionChip(node: Node | null): node is HTMLSpanElement {
  if (!node || node.nodeType !== Node.ELEMENT_NODE) return false
  const el = node as HTMLElement
  return Boolean(el.hasAttribute?.(CHIP_ATTR) || el.hasAttribute?.(SLASH_ATTR))
}

function serializeNodeList(node: Node, { maskChips = false } = {}): string {
  const parts: string[] = []
  node.childNodes.forEach((child, index) => {
    if (child.nodeType === Node.TEXT_NODE) {
      parts.push((child.nodeValue || '').replace(/\u00a0/g, ' '))
      return
    }
    if (child.nodeType !== Node.ELEMENT_NODE) return
    const el = child as HTMLElement
    if (el.hasAttribute(CHIP_ATTR)) {
      parts.push(maskChips ? ' ' : `@${el.getAttribute(CHIP_ATTR) || ''}`)
      return
    }
    if (el.hasAttribute(SLASH_ATTR)) {
      parts.push(maskChips ? ' ' : `/${el.getAttribute(SLASH_ATTR) || ''}`)
      return
    }
    if (el.tagName === 'BR') {
      parts.push('\n')
      return
    }
    if (el.tagName === 'DIV' || el.tagName === 'P') {
      if (index > 0 && !parts[parts.length - 1]?.endsWith('\n')) {
        parts.push('\n')
      }
      parts.push(serializeNodeList(el, { maskChips }))
      return
    }
    parts.push(serializeNodeList(el, { maskChips }))
  })
  return parts.join('')
}

function serializeEditor(root: HTMLElement): string {
  let text = serializeNodeList(root)
  // Ignore Chromium's single phantom trailing newline created by an empty block/BR after content deletion.
  if (text === '\n' && root.childNodes.length === 1 && root.firstChild?.nodeName === 'BR') {
    return ''
  }
  return text
}

function hydrateEditor(
  root: HTMLElement,
  value: string,
  knownTypes: Map<string, 'file' | 'directory'>,
) {
  root.textContent = ''
  if (!value) return
  const lines = value.split('\n')
  const frag = document.createDocumentFragment()
  lines.forEach((line, lineIdx) => {
    if (lineIdx > 0) frag.appendChild(document.createElement('br'))
    if (!line) return
    let cursor = 0
    HYDRATE_MENTION_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = HYDRATE_MENTION_RE.exec(line)) !== null) {
      const lead = match[1] || ''
      const relPath = match[3]
      const chipStart = match.index + lead.length
      if (chipStart > cursor) {
        frag.appendChild(document.createTextNode(line.slice(cursor, chipStart)))
      }
      const kind = knownTypes.get(relPath) || (relPath.endsWith('/') ? 'directory' : 'file')
      frag.appendChild(createMentionChip(relPath, kind))
      cursor = chipStart + 1 + relPath.length
    }
    if (cursor < line.length) {
      frag.appendChild(document.createTextNode(line.slice(cursor)))
    }
  })
  root.appendChild(frag)
}

function placeCaretAfter(node: Node) {
  const sel = window.getSelection()
  if (!sel) return
  const range = document.createRange()
  range.setStartAfter(node)
  range.collapse(true)
  sel.removeAllRanges()
  sel.addRange(range)
}

function placeCaretAtEnd(root: HTMLElement) {
  const sel = window.getSelection()
  if (!sel) return
  const range = document.createRange()
  range.selectNodeContents(root)
  range.collapse(false)
  sel.removeAllRanges()
  sel.addRange(range)
}

function getTextBeforeCaret(root: HTMLElement): string {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) return ''
  const range = sel.getRangeAt(0)
  if (!root.contains(range.endContainer)) return ''
  const prefix = document.createRange()
  prefix.selectNodeContents(root)
  prefix.setEnd(range.endContainer, range.endOffset)
  // Mask confirmed chip spans as spaces so placing the caret beside a chip never re-opens the mention menu.
  return serializeNodeList(prefix.cloneContents(), { maskChips: true })
}

function getAdjacentChip(root: HTMLElement, direction: 'backward' | 'forward'): HTMLSpanElement | null {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) return null
  const range = sel.getRangeAt(0)
  if (!range.collapsed || !root.contains(range.startContainer)) return null

  const { startContainer, startOffset } = range
  if (startContainer.nodeType === Node.TEXT_NODE) {
    const len = (startContainer.nodeValue || '').length
    if (direction === 'backward' && startOffset === 0) {
      let prev = startContainer.previousSibling
      while (prev && prev.nodeType === Node.TEXT_NODE && !(prev.nodeValue || '').length) {
        prev = prev.previousSibling
      }
      return isMentionChip(prev) ? prev : null
    }
    if (direction === 'forward' && startOffset === len) {
      let next = startContainer.nextSibling
      while (next && next.nodeType === Node.TEXT_NODE && !(next.nodeValue || '').length) {
        next = next.nextSibling
      }
      return isMentionChip(next) ? next : null
    }
    return null
  }

  if (startContainer.nodeType === Node.ELEMENT_NODE) {
    const nodes = startContainer.childNodes
    if (direction === 'backward' && startOffset > 0) {
      let prev: Node | null = nodes[startOffset - 1]
      while (prev && prev.nodeType === Node.TEXT_NODE && !(prev.nodeValue || '').length) {
        prev = prev.previousSibling
      }
      return isMentionChip(prev) ? prev : null
    }
    if (direction === 'forward' && startOffset < nodes.length) {
      let next: Node | null = nodes[startOffset]
      while (next && next.nodeType === Node.TEXT_NODE && !(next.nodeValue || '').length) {
        next = next.nextSibling
      }
      return isMentionChip(next) ? next : null
    }
  }
  return null
}

function deleteNodeAndRestoreCaret(root: HTMLElement, chip: Node) {
  const parent = chip.parentNode
  if (!parent) return
  const index = Array.prototype.indexOf.call(parent.childNodes, chip)
  parent.removeChild(chip)
  const sel = window.getSelection()
  if (sel) {
    const range = document.createRange()
    const safeOffset = Math.max(0, Math.min(index, parent.childNodes.length))
    range.setStart(parent, safeOffset)
    range.collapse(true)
    sel.removeAllRanges()
    sel.addRange(range)
  }
  if (!serializeEditor(root)) {
    root.textContent = ''
  }
}

/**
 * Lightweight contenteditable composer input that renders confirmed @file mentions as atomic
 * pill chips (single-key Backspace/Delete, click-to-remove, clean copy/paste, IME-safe)
 * while preserving the plain-text string contract for `composerDraft`.
 */
export const ComposerMentionInput = forwardRef<ComposerMentionInputHandle, ComposerMentionInputProps>(
  function ComposerMentionInput(
    {
      id = 'composer-input',
      value,
      placeholder,
      ariaLabel = '输入消息',
      disabled = false,
      onChange,
      onCaretChange,
      onKeyDown,
      onPasteFiles,
    },
    ref,
  ) {
    const editorRef = useRef<HTMLDivElement>(null)
    const lastEmittedRef = useRef<string | null>(null)
    const composingRef = useRef(false)
    const knownTypesRef = useRef<Map<string, 'file' | 'directory'>>(new Map())

    function emitNow(root: HTMLElement) {
      const next = serializeEditor(root)
      if (!next && root.innerHTML !== '') {
        root.textContent = ''
      }
      lastEmittedRef.current = next
      onChange(next, getTextBeforeCaret(root))
      if (!next) {
        // Clear any phantom <br> left behind after execCommand('delete') settles so :empty placeholder returns.
        requestAnimationFrame(() => {
          if (editorRef.current === root && !serializeEditor(root) && root.innerHTML !== '') {
            root.textContent = ''
          }
        })
      }
    }

    useEffect(() => {
      const root = editorRef.current
      if (!root) return
      if (composingRef.current) return
      if (value === lastEmittedRef.current) return
      hydrateEditor(root, value, knownTypesRef.current)
      lastEmittedRef.current = value
    }, [value])

    useImperativeHandle(ref, () => ({
      focus() {
        const root = editorRef.current
        if (!root) return
        root.focus()
        const sel = window.getSelection()
        if (sel && (!sel.rangeCount || !root.contains(sel.anchorNode))) {
          placeCaretAtEnd(root)
        }
      },
      setTextAndCaretEnd(nextText: string) {
        const root = editorRef.current
        if (!root) return
        hydrateEditor(root, nextText, knownTypesRef.current)
        lastEmittedRef.current = nextText
        root.focus()
        placeCaretAtEnd(root)
      },
      insertSlashCommand(command: SlashCommandInfo) {
        const root = editorRef.current
        if (!root) return
        root.textContent = ''
        const chip = createSlashChip(command.name, command.description)
        const space = document.createTextNode(' ')
        root.appendChild(chip)
        root.appendChild(space)
        root.focus()
        placeCaretAfter(space)
        emitNow(root)
      },
      insertMention(entry: FileSearchEntry) {
        const root = editorRef.current
        if (!root) return
        const kind: 'file' | 'directory' = entry.type === 'directory' ? 'directory' : 'file'
        knownTypesRef.current.set(entry.relPath, kind)
        root.focus()

        const sel = window.getSelection()
        let replaced = false
        if (sel && sel.rangeCount > 0 && root.contains(sel.getRangeAt(0).endContainer)) {
          const range = sel.getRangeAt(0)
          const endNode = range.endContainer
          if (endNode.nodeType === Node.TEXT_NODE) {
            const text = endNode.nodeValue || ''
            const before = text.slice(0, range.endOffset)
            const m = /(?:^|\s)@([^\s]*)$/.exec(before)
            if (m) {
              const tokenLen = m[1].length + 1
              const startOffset = range.endOffset - tokenLen
              const replaceRange = document.createRange()
              replaceRange.setStart(endNode, startOffset)
              replaceRange.setEnd(endNode, range.endOffset)
              replaceRange.deleteContents()

              const chip = createMentionChip(entry.relPath, kind)
              const space = document.createTextNode(' ')
              replaceRange.insertNode(space)
              replaceRange.insertNode(chip)
              placeCaretAfter(space)
              replaced = true
            }
          }
        }

        if (!replaced) {
          const current = serializeEditor(root)
          const next = current.replace(/@([^\s]*)$/, '')
          hydrateEditor(root, next, knownTypesRef.current)
          if (next && !/\s$/.test(next)) root.appendChild(document.createTextNode(' '))
          const chip = createMentionChip(entry.relPath, kind)
          const space = document.createTextNode(' ')
          root.appendChild(chip)
          root.appendChild(space)
          placeCaretAfter(space)
        }

        emitNow(root)
      },
    }))

    function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      const root = editorRef.current
      if (!root) return
      if (!event.nativeEvent.isComposing && !composingRef.current) {
        if (event.key === 'Backspace') {
          const chip = getAdjacentChip(root, 'backward')
          if (chip) {
            event.preventDefault()
            deleteNodeAndRestoreCaret(root, chip)
            emitNow(root)
            return
          }
        }
        if (event.key === 'Delete') {
          const chip = getAdjacentChip(root, 'forward')
          if (chip) {
            event.preventDefault()
            deleteNodeAndRestoreCaret(root, chip)
            emitNow(root)
            return
          }
        }
      }
      onKeyDown(event)
    }

    function handlePaste(event: ClipboardEvent<HTMLDivElement>) {
      const items = Array.from(event.clipboardData?.items || [])
      const pastedFiles = items
        .filter((item) => item.kind === 'file')
        .map((item) => item.getAsFile())
        .filter((file): file is File => Boolean(file))
      if (pastedFiles.length > 0) {
        event.preventDefault()
        onPasteFiles(pastedFiles)
        return
      }
      event.preventDefault()
      const plain = event.clipboardData?.getData('text/plain') || ''
      if (plain) {
        document.execCommand('insertText', false, plain)
      }
    }

    function handleCopyOrCut(event: ClipboardEvent<HTMLDivElement>, isCut: boolean) {
      const root = editorRef.current
      const sel = window.getSelection()
      if (!root || !sel || sel.rangeCount === 0 || sel.isCollapsed) return
      const range = sel.getRangeAt(0)
      if (!root.contains(range.commonAncestorContainer)) return
      const serialized = serializeNodeList(range.cloneContents())
      event.preventDefault()
      event.clipboardData?.setData('text/plain', serialized)
      if (isCut) {
        range.deleteContents()
        emitNow(root)
      }
    }

    return (
      <div
        id={id}
        ref={editorRef}
        className="composer-editor"
        contentEditable={!disabled}
        role="textbox"
        aria-multiline="true"
        aria-label={ariaLabel}
        aria-disabled={disabled}
        data-placeholder={placeholder}
        spellCheck={false}
        tabIndex={0}
        onInput={(event) => emitNow(event.currentTarget)}
        onCompositionStart={() => {
          composingRef.current = true
        }}
        onCompositionEnd={(event) => {
          composingRef.current = false
          emitNow(event.currentTarget)
        }}
        onKeyDown={handleKeyDown}
        onKeyUp={(event) => {
          if (!composingRef.current) onCaretChange(getTextBeforeCaret(event.currentTarget))
        }}
        onClick={(event) => {
          const root = event.currentTarget
          const target = event.target as HTMLElement | null
          const removeBtn = target?.closest?.(`.${CHIP_REMOVE_CLASS}`) as HTMLElement | null
          if (removeBtn) {
            event.preventDefault()
            event.stopPropagation()
            const chip = removeBtn.closest(`.${CHIP_CLASS}`)
            if (chip) {
              deleteNodeAndRestoreCaret(root, chip)
              emitNow(root)
              root.focus()
            }
            return
          }
          onCaretChange(getTextBeforeCaret(root))
        }}
        onMouseDown={(event) => {
          const target = event.target as HTMLElement | null
          if (target?.closest?.(`.${CHIP_REMOVE_CLASS}`)) {
            event.preventDefault()
          }
        }}
        onPaste={handlePaste}
        onCopy={(event) => handleCopyOrCut(event, false)}
        onCut={(event) => handleCopyOrCut(event, true)}
      />
    )
  },
)
