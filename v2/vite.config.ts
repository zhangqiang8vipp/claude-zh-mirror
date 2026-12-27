import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  assetsInclude: ['**/*.wasm'],
  optimizeDeps: {
    exclude: ['@docmentis/udoc-viewer', 'sql.js'],
  },
  server: {
    host: '127.0.0.1',
    port: 18781,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:18780',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/')
          // Keep Vite's tiny preload helper out of lazy chunks (otherwise Rollup hoists it into vendor-markdown).
          if (normalized.includes('vite/preload-helper')) return 'vite-preload'
          if (!normalized.includes('/node_modules/')) return undefined
          if (normalized.includes('/mermaid/') || normalized.includes('@streamdown/mermaid')) return 'vendor-mermaid'
          if (normalized.includes('/katex/') || normalized.includes('@streamdown/math')) return 'vendor-math'
          if (normalized.includes('react-diff-viewer') || normalized.includes('/diff/') || normalized.includes('/diff-sequences/')) return 'vendor-diff'
          if (normalized.includes('/@xterm/')) return 'vendor-terminal'
          if (normalized.includes('/streamdown/') || normalized.includes('/@streamdown/') || normalized.includes('/shiki/') || normalized.includes('/hast/') || normalized.includes('/mdast/')) {
            return 'vendor-markdown'
          }
          if (normalized.includes('/@tanstack/')) return 'vendor-tanstack'
          if (normalized.includes('/tailwind-merge/') || normalized.includes('/clsx/')) return 'vendor-ui'
          if (normalized.includes('/lucide-react/') || normalized.includes('/@lobehub/')) return 'vendor-icons'
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(normalized)) return 'vendor-react'
          return undefined
        },
      },
    },
  },
})