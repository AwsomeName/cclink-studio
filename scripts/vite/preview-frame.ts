// Serve the same self-contained, hash-pinned frame offline in development and production.
// An inline bundle avoids module/CORS access from the sandbox's opaque origin.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { build, type Plugin } from 'vite'

export function previewFrame(kind: 'pptx' | 'mermaid'): Plugin {
  const name = kind + '-preview.html'
  const entry = resolve(
    'src/renderer/src',
    kind === 'pptx' ? 'components/workbench/pptx-frame.ts' : 'features/markdown/mermaid-frame.ts',
  )
  const layout =
    kind === 'pptx'
      ? '<style>html{background:#242529}body{margin:12px;color:#111}#slides{pointer-events:none}</style><main id="slides" inert></main>'
      : '<body>'
  async function document(): Promise<string> {
    const result = await build({
      configFile: false,
      publicDir: false,
      logLevel: 'error',
      build: {
        write: false,
        target: 'chrome142',
        // Use the installed offline bundle. Compiling every diagram type on the first
        // dev request can exceed the frame's startup timeout.
        rollupOptions:
          kind === 'mermaid'
            ? {
                external: ['mermaid'],
                output: { globals: { mermaid: 'mermaid' } },
              }
            : undefined,
        lib: {
          entry,
          name: kind + 'Frame',
          formats: ['iife'],
        },
      },
    })
    const bundle = Array.isArray(result) ? result[0] : result
    if (!('output' in bundle)) throw new Error('Missing ' + kind + ' frame bundle')
    const vendor =
      kind === 'mermaid'
        ? await readFile(
            createRequire(resolve('package.json')).resolve('mermaid/dist/mermaid.min.js'),
            'utf8',
          )
        : ''
    const script = (vendor + '\n' + bundle.output[0].code).replace(/<\/script/gi, '<\\/script')
    const hash = createHash('sha256').update(script).digest('base64')
    const policy = `default-src 'none'; connect-src 'none'; frame-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src blob: data:; font-src data: blob:; media-src blob: data:; base-uri 'none'; form-action 'none'`
    return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">${layout}<script>${script}</script>`
  }

  return {
    name: kind + '-preview-frame',
    configureServer(server) {
      let cached: Promise<string> | undefined
      const inputs = [entry]
      if (kind === 'mermaid')
        inputs.push(resolve('src/renderer/src/features/markdown/mermaid-render.ts'))
      server.watcher.add(inputs)
      server.watcher.on('change', (path) => {
        if (inputs.includes(path)) cached = undefined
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
