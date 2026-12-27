declare module 'pptx-preview' {
  export interface PptxPreviewOptions {
    width?: number
    height?: number
    mode?: 'slide' | 'list'
  }
  export interface PptxPreviewer {
    preview(data: ArrayBuffer): Promise<unknown>
    destroy(): void
  }
  export function init(container: HTMLElement, options?: PptxPreviewOptions): PptxPreviewer
}

declare module 'sql.js' {
  export interface SqlExecResult {
    columns: string[]
    values: Array<Array<string | number | Uint8Array | null>>
  }
  export interface SqlDatabase {
    exec(sql: string): SqlExecResult[]
    close(): void
  }
  export interface SqlJsStatic {
    Database: new (data?: ArrayLike<number> | Uint8Array) => SqlDatabase
  }
  export default function initSqlJs(config?: { locateFile?: (file: string) => string }): Promise<SqlJsStatic>
}
