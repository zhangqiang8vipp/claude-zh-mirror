import { useEffect, useState } from 'react'
import initSqlJs, { type SqlDatabase } from 'sql.js'
import sqlWasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url'
import { Database, LoaderCircle } from 'lucide-react'
import { rawPreviewUrlOf } from '../../lib/reply-files'
import { DataGridTable } from './CsvTableViewer'

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

function sqlValToString(val: unknown): string {
  if (val == null) return 'NULL'
  if (val instanceof Uint8Array) return `<BLOB ${val.byteLength}B>`
  return String(val)
}

export default function SqliteViewer({ path }: { path: string }) {
  const [db, setDb] = useState<SqlDatabase | null>(null)
  const [tables, setTables] = useState<Array<{ name: string; count: number }>>([])
  const [activeTable, setActiveTable] = useState<string>('')
  const [grid, setGrid] = useState<{ headers: string[]; rows: Array<Record<string, string>> }>({
    headers: [],
    rows: [],
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    let opened: SqlDatabase | null = null
    setLoading(true)
    setError(null)
    setTables([])
    setActiveTable('')
    setGrid({ headers: [], rows: [] })

    ;(async () => {
      try {
        const [SQL, res] = await Promise.all([
          initSqlJs({ locateFile: () => sqlWasmUrl }),
          fetch(rawPreviewUrlOf(path)),
        ])
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const bytes = new Uint8Array(await res.arrayBuffer())
        if (!active) return
        opened = new SQL.Database(bytes)
        const tableRes = opened.exec(
          "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        const names = (tableRes[0]?.values || []).map((r) => String(r[0] || '')).filter(Boolean)
        const summary = names.map((name) => {
          let count = 0
          try {
            const c = opened!.exec(`SELECT COUNT(*) FROM ${quoteIdent(name)}`)
            count = Number(c[0]?.values?.[0]?.[0] || 0)
          } catch {
            // view or restricted pragma
          }
          return { name, count }
        })
        setDb(opened)
        setTables(summary)
        if (summary[0]) setActiveTable(summary[0].name)
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'SQLite 读取失败')
      } finally {
        if (active) setLoading(false)
      }
    })()

    return () => {
      active = false
      try {
        opened?.close()
      } catch {
        // ignore
      }
    }
  }, [path])

  useEffect(() => {
    if (!db || !activeTable) return
    try {
      const res = db.exec(`SELECT * FROM ${quoteIdent(activeTable)} LIMIT 200`)
      if (!res.length) {
        setGrid({ headers: [], rows: [] })
        return
      }
      const headers = res[0].columns
      const rows = res[0].values.map((vals) => {
        const rec: Record<string, string> = {}
        headers.forEach((h, i) => {
          rec[h] = sqlValToString(vals[i])
        })
        return rec
      })
      setGrid({ headers, rows })
    } catch (err) {
      setError(err instanceof Error ? err.message : '查询表失败')
    }
  }, [db, activeTable])

  if (loading) {
    return (
      <div className="inspector-empty">
        <LoaderCircle size={14} className="animate-spin" /> 正在加载 SQLite 数据库…
      </div>
    )
  }
  if (error) return <div className="inspector-empty">SQLite 预览失败：{error}</div>
  if (!tables.length) return <div className="inspector-empty">数据库中没有用户表或视图。</div>

  return (
    <div className="xlsx-wrap">
      <div className="viewer-tabs">
        {tables.map((t) => (
          <button
            key={t.name}
            type="button"
            className={`viewer-tab ${t.name === activeTable ? 'is-active' : ''}`}
            onClick={() => setActiveTable(t.name)}
          >
            <Database size={10} /> {t.name} ({t.count})
          </button>
        ))}
      </div>
      {grid.headers.length ? (
        <DataGridTable headers={grid.headers} rows={grid.rows} subtitle="只读 · 前 200 行" />
      ) : (
        <div className="inspector-empty">表「{activeTable}」为空。</div>
      )}
    </div>
  )
}
