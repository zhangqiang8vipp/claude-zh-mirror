import { useMemo, useState } from 'react'
import Papa from 'papaparse'
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table'
import { ArrowUpDown, Search } from 'lucide-react'

export interface TableDataViewerProps {
  headers: string[]
  rows: Array<Record<string, string>>
  subtitle?: string
}

export function DataGridTable({ headers, rows, subtitle }: TableDataViewerProps) {
  const [sorting, setSorting] = useState<SortingState>([])
  const [globalFilter, setGlobalFilter] = useState('')

  const columns = useMemo<Array<ColumnDef<Record<string, string>>>>(
    () =>
      headers.map((header) => ({
        accessorKey: header,
        header: () => (
          <span className="inline-flex items-center gap-1 whitespace-nowrap">
            {header}
            <ArrowUpDown size={10} className="opacity-50" />
          </span>
        ),
        cell: (info) => String(info.getValue() ?? ''),
      })),
    [headers],
  )

  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting, globalFilter },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
  })

  return (
    <div className="data-grid-wrap">
      <div className="data-grid-bar">
        <div className="data-grid-search">
          <Search size={12} />
          <input
            type="text"
            value={globalFilter}
            onChange={(e) => setGlobalFilter(e.target.value)}
            placeholder="筛选表格内容…"
          />
        </div>
        <span className="reply-file-chip-meta">
          {table.getFilteredRowModel().rows.length} / {rows.length} 行{subtitle ? ` · ${subtitle}` : ''}
        </span>
      </div>
      <div className="data-grid-scroll">
        <table className="data-grid-table">
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((header) => (
                  <th key={header.id} onClick={header.column.getToggleSortingHandler()}>
                    {flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.slice(0, 500).map((row) => (
              <tr key={row.id}>
                {row.getVisibleCells().map((cell) => (
                  <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {table.getRowModel().rows.length > 500 && (
          <div className="viewer-inline-note">仅展示前 500 行，可使用搜索框缩小范围。</div>
        )}
      </div>
    </div>
  )
}

export default function CsvTableViewer({ text, path }: { text: string; path: string }) {
  const delimiter = path.toLowerCase().endsWith('.tsv') ? '\t' : undefined
  const parsed = useMemo(() => {
    const res = Papa.parse<string[]>(text, {
      delimiter,
      skipEmptyLines: true,
    })
    const matrix = (res.data || []).slice(0, 2001)
    if (!matrix.length) return { headers: [] as string[], rows: [] as Array<Record<string, string>> }
    const rawHeaders = matrix[0]
    const seen = new Map<string, number>()
    const headers = rawHeaders.map((h, i) => {
      const base = (String(h || '').trim()) || `列${i + 1}`
      const count = (seen.get(base) || 0) + 1
      seen.set(base, count)
      return count > 1 ? `${base}_${count}` : base
    })
    const rows = matrix.slice(1).map((line) => {
      const rec: Record<string, string> = {}
      headers.forEach((h, i) => {
        rec[h] = String(line[i] ?? '')
      })
      return rec
    })
    return { headers, rows }
  }, [text, delimiter])

  if (!parsed.headers.length) return <div className="inspector-empty">表格为空或无法解析。</div>
  return <DataGridTable headers={parsed.headers} rows={parsed.rows} subtitle={delimiter === '\t' ? 'TSV' : 'CSV'} />
}
