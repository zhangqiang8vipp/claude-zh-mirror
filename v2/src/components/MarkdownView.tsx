import { memo } from 'react'
import { Streamdown } from 'streamdown'
import { code as codePlugin } from '@streamdown/code'
import { mermaid as mermaidPlugin } from '@streamdown/mermaid'
import { math as mathPlugin } from '@streamdown/math'
import { cjk as cjkPlugin } from '@streamdown/cjk'
import 'streamdown/styles.css'
import 'katex/dist/katex.min.css'
import { cn } from '../lib/utils'

const plugins = {
  code: codePlugin,
  mermaid: mermaidPlugin,
  math: mathPlugin,
  cjk: cjkPlugin,
}

interface MarkdownViewProps {
  text: string
  streaming?: boolean
  className?: string
}

export const MarkdownView = memo(function MarkdownView({ text, streaming = false, className }: MarkdownViewProps) {
  if (!text) return null
  return (
    <div className={cn('markdown-body', streaming && 'is-streaming', className)}>
      <Streamdown
        mode={streaming ? 'streaming' : 'static'}
        parseIncompleteMarkdown
        isAnimating={streaming}
        plugins={plugins}
        controls={{ code: true, table: true, mermaid: true }}
        codeBlockMaxHeight={520}
        tableMaxHeight={420}
        linkSafety={{ enabled: true }}
      >
        {text}
      </Streamdown>
    </div>
  )
})