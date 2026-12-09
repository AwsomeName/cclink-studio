// Serve the same self-contained, hash-pinned frame offline in development and production.
// An inline bundle avoids module/CORS access from the sandbox's opaque origin.
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { build, type Plugin } from 'vite'

export function pptxFrame(): Plugin {
  const name = 'pptx-preview.html'
  const entry = resolve('src/renderer/src/components/workbench/pptx-frame.ts')
  async function document(): Promise<string> {
    const result = await build({
      configFile: false,
      publicDir: false,
      logLevel: 'error',
      build: {
        write: false,
        target: 'chrome142',
        lib: {
          entry,
          name: 'pptxFrame',
          formats: ['iife'],
        },
      },
    })
    const bundle = Array.isArray(result) ? result[0] : result
    if (!('output' in bundle)) throw new Error('Missing PPTX frame bundle')
    const script = bundle.output[0].code.replace(/<\/script/gi, '<\\/script')
    const hash = createHash('sha256').update(script).digest('base64')
    const policy = `default-src 'none'; connect-src 'none'; frame-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src blob: data:; font-src data: blob:; media-src blob: data:; base-uri 'none'; form-action 'none'`
    return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>html{background:#242529}body{margin:12px;color:#111}#slides{pointer-events:none}</style><main id="slides" inert></main><script>${script}</script>`
  }

  return {
    name: 'pptx-preview-frame',
    configureServer(server) {
      let cached: Promise<string> | undefined
      server.watcher.add(entry)
      server.watcher.on('change', (path) => {
        if (path === entry) cached = undefined
      })
      server.middlewares.use('/' + name, async (_req, res, next) => {
        try {
          cached ??= document()
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(await cached)
        } catch (error) {
          cached = undefined
          next(error)
        }
      })
    },
    buildStart() {
      this.addWatchFile(entry)
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: name, source: await document() })
    },
  }
}
