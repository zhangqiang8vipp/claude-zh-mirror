import { useMemo } from 'react'
import ReactDiffViewer, { type ReactDiffViewerStylesOverride } from 'react-diff-viewer-continued'
import { useWorkbench } from '../store/useWorkbench'

export interface DiffViewProps {
  oldValue: string
  newValue: string
  fileName?: string
  splitView?: boolean
}

export function diffLanguageForFile(fileName?: string): string | undefined {
  if (!fileName) return undefined
  const ext = fileName.split('.').pop()?.toLowerCase() || ''
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    mjs: 'javascript',
    cjs: 'javascript',
    json: 'json',
    css: 'css',
    scss: 'scss',
    html: 'markup',
    xml: 'markup',
    svg: 'markup',
    md: 'markdown',
    mdx: 'markdown',
    py: 'python',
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
    sh: 'bash',
    bash: 'bash',
    zsh: 'bash',
    ps1: 'powershell',
    sql: 'sql',
    yml: 'yaml',
    yaml: 'yaml',
    toml: 'toml',
    ini: 'ini',
    lua: 'lua',
    swift: 'swift',
  }
  return map[ext]
}

export function DiffView({ oldValue, newValue, fileName, splitView = false }: DiffViewProps) {
  const dark = useWorkbench((state) => state.settings?.theme === 'dark')
  const language = diffLanguageForFile(fileName)

  const styles = useMemo<ReactDiffViewerStylesOverride>(
    () => ({
      variables: {
        light: {
          diffViewerBackground: 'transparent',
          diffViewerColor: 'var(--text-soft)',
          addedBackground: 'rgba(61, 138, 90, 0.09)',
          addedColor: 'var(--text)',
          removedBackground: 'rgba(188, 74, 66, 0.08)',
          removedColor: 'var(--text)',
          wordAddedBackground: 'rgba(61, 138, 90, 0.22)',
          wordRemovedBackground: 'rgba(188, 74, 66, 0.2)',
          addedGutterBackground: 'rgba(61, 138, 90, 0.12)',
          removedGutterBackground: 'rgba(188, 74, 66, 0.1)',
          gutterBackground: 'var(--surface-2)',
          gutterBackgroundDark: 'var(--surface-2)',
          highlightBackground: 'rgba(189, 93, 59, 0.08)',
          highlightGutterBackground: 'rgba(189, 93, 59, 0.12)',
          codeFoldGutterBackground: 'var(--surface-2)',
          codeFoldBackground: 'var(--surface)',
          emptyLineBackground: 'transparent',
          gutterColor: 'var(--text-muted)',
          addedGutterColor: 'var(--green)',
          removedGutterColor: 'var(--danger)',
          codeFoldContentColor: 'var(--text-muted)',
          diffViewerTitleBackground: 'var(--surface-2)',
          diffViewerTitleColor: 'var(--text-soft)',
          diffViewerTitleBorderColor: 'var(--border)',
        },
        dark: {
          diffViewerBackground: 'transparent',
          diffViewerColor: 'var(--text-soft)',
          addedBackground: 'rgba(103, 182, 133, 0.1)',
          addedColor: 'var(--text)',
          removedBackground: 'rgba(226, 119, 111, 0.09)',
          removedColor: 'var(--text)',
          wordAddedBackground: 'rgba(103, 182, 133, 0.24)',
          wordRemovedBackground: 'rgba(226, 119, 111, 0.22)',
          addedGutterBackground: 'rgba(103, 182, 133, 0.13)',
          removedGutterBackground: 'rgba(226, 119, 111, 0.11)',
          gutterBackground: 'var(--surface-2)',
          gutterBackgroundDark: 'var(--surface-2)',
          highlightBackground: 'rgba(222, 121, 83, 0.09)',
          highlightGutterBackground: 'rgba(222, 121, 83, 0.14)',
          codeFoldGutterBackground: 'var(--surface-2)',
          codeFoldBackground: 'var(--surface)',
          emptyLineBackground: 'transparent',
          gutterColor: 'var(--text-muted)',
          addedGutterColor: 'var(--green)',
          removedGutterColor: 'var(--danger)',
          codeFoldContentColor: 'var(--text-muted)',
          diffViewerTitleBackground: 'var(--surface-2)',
          diffViewerTitleColor: 'var(--text-soft)',
          diffViewerTitleBorderColor: 'var(--border)',
        },
      },
      diffContainer: { width: '100%', minWidth: 0, fontSize: '11px' },
      contentText: {
        fontFamily: 'var(--font-mono)',
        fontSize: '11px',
        lineHeight: '1.55',
      },
      lineNumber: {
        fontFamily: 'var(--font-mono)',
        fontSize: '10px',
        minWidth: '28px',
      },
      marker: { padding: '0 5px', fontSize: '11px' },
      codeFold: { fontSize: '10px' },
    }),
    [],
  )

  return (
    <div className="diff-view">
      <ReactDiffViewer
        oldValue={oldValue}
        newValue={newValue}
        splitView={splitView}
        useDarkTheme={dark}
        styles={styles}
        hideSummary
        hideLineNumbers={false}
        showDiffOnly
        extraLinesSurroundingDiff={3}
        disableWorker
        highlightLanguage={language}
      />
    </div>
  )
}