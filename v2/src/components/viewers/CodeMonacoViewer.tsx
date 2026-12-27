import { useMemo } from 'react'
import Editor, { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor'

// Bundle local Monaco so the workbench stays 100% offline with zero CDN fetches.
loader.config({ monaco })

const EXT_TO_LANG: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  json: 'json',
  jsonc: 'json',
  md: 'markdown',
  mdx: 'markdown',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  svg: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  conf: 'ini',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  ps1: 'powershell',
  bat: 'bat',
  sql: 'sql',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  lua: 'lua',
  r: 'r',
  graphql: 'graphql',
}

function detectLanguage(posixPath: string): string {
  const base = posixPath.slice(posixPath.lastIndexOf('/') + 1).toLowerCase()
  if (base === 'dockerfile') return 'dockerfile'
  const dot = base.lastIndexOf('.')
  if (dot < 0) return 'plaintext'
  return EXT_TO_LANG[base.slice(dot + 1)] || 'plaintext'
}

interface CodeMonacoViewerProps {
  path: string
  text: string
}

export default function CodeMonacoViewer({ path, text }: CodeMonacoViewerProps) {
  const language = useMemo(() => detectLanguage(path), [path])
  const isDark = typeof document !== 'undefined' && document.documentElement.classList.contains('dark')

  return (
    <div className="monaco-viewer-wrap">
      <Editor
        value={text}
        language={language}
        theme={isDark ? 'vs-dark' : 'vs'}
        loading={<div className="inspector-empty">正在加载代码编辑器…</div>}
        options={{
          readOnly: true,
          domReadOnly: true,
          minimap: { enabled: false },
          fontSize: 12.5,
          lineNumbersMinChars: 3,
          scrollBeyondLastLine: false,
          wordWrap: 'off',
          automaticLayout: true,
          renderLineHighlight: 'line',
          padding: { top: 8, bottom: 8 },
        }}
      />
    </div>
  )
}
