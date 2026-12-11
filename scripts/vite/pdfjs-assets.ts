// Ship pdf.js runtime data (CJK CMaps, standard fonts, image decoders, ICC profiles) with the
// renderer. Without them pdf.js cannot draw non-embedded CJK text or JPX/JBIG2 scanned images.
// Development serves the files from node_modules; production emits them next to index.html.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import type { Plugin } from 'vite'

export const PDFJS_ASSET_BASE = 'pdfjs'
const ASSET_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'] as const
const CONTENT_TYPES: Record<string, string> = {
  '.wasm': 'application/wasm',
  '.js': 'text/javascript; charset=utf-8',
  '.icc': 'application/vnd.iccprofile',
}

function pdfjsRoot(): string {
  return resolve('node_modules/pdfjs-dist')
}

function assetFiles(dir: string): string[] {
  return readdirSync(join(pdfjsRoot(), dir)).filter((name) =>
    statSync(join(pdfjsRoot(), dir, name)).isFile(),
  )
}

export function pdfjsAssets(): Plugin {
  return {
    name: 'pdfjs-assets',
    configureServer(server) {
      server.middlewares.use(`/${PDFJS_ASSET_BASE}/`, (req, res, next) => {
        const [dir, name, ...rest] = decodeURIComponent((req.url ?? '').split('?')[0])
          .replace(/^\/+/, '')
          .split('/')
        if (
          rest.length > 0 ||
          !(ASSET_DIRS as readonly string[]).includes(dir) ||
          !name ||
          !assetFiles(dir).includes(name)
        ) {
          next()
          return
        }
        res.setHeader(
          'Content-Type',
          CONTENT_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream',
        )
        res.end(readFileSync(join(pdfjsRoot(), dir, name)))
      })
    },
    generateBundle() {
      for (const dir of ASSET_DIRS) {
        for (const name of assetFiles(dir)) {
          this.emitFile({
            type: 'asset',
            fileName: `${PDFJS_ASSET_BASE}/${dir}/${name}`,
            source: readFileSync(join(pdfjsRoot(), dir, name)),
          })
        }
      }
    },
  }
}
