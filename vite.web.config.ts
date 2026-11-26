// Web build of the upstream renderer, adapted by ShotCrew in 2026.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [
    react(),
    {
      name: 'blockout-web-entry',
      generateBundle() {
        for (const fileName of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'MODIFICATIONS.md']) {
          this.emitFile({ type: 'asset', fileName, source: readFileSync(fileName, 'utf8') })
        }
      },
      transformIndexHtml: { order: 'pre', handler: (html) => html.replace('./main.tsx', './web-entry.ts') }
    }
  ],
  define: { __BLOCKOUT_MAINTAINER_CREDIT__: JSON.stringify('Local browser adaptation by ShotCrew') },
  resolve: { alias: { '@engine': resolve('src/engine'), '@renderer': resolve('src/renderer') } },
  build: { target: 'es2022', outDir: resolve('out/web'), emptyOutDir: true }
})
