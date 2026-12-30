import { spaceComponents } from './scripts/vite/space-components'
import { previewFrame } from './scripts/vite/preview-frame'
import { pdfjsAssets } from './scripts/vite/pdfjs-assets'
import { dirname, resolve, sep } from 'path'
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

// electron-vite 5 isolatedEntries writes progress through TTY-only methods even in CI.
// Provide no-op fallbacks so the required sandbox-safe single-file preload build is deterministic.
process.stdout.clearLine ??= (() => true) as typeof process.stdout.clearLine
process.stdout.cursorTo ??= (() => true) as typeof process.stdout.cursorTo
process.stdout.moveCursor ??= (() => true) as typeof process.stdout.moveCursor

const rendererStoreDir = `${resolve(__dirname, 'src/renderer/src/stores')}${sep}`
const configuredRendererPort = Number(process.env.CCLINK_STUDIO_RENDERER_PORT)
const rendererServer =
  Number.isInteger(configuredRendererPort) &&
  configuredRendererPort >= 1024 &&
  configuredRendererPort <= 65_535
    ? { port: configuredRendererPort, strictPort: true }
    : undefined

function reloadRendererOnStoreUpdate(): Plugin {
  return {
    name: 'reload-renderer-on-store-update',
    apply: 'serve',
    handleHotUpdate(context) {
      if (!context.file.startsWith(rendererStoreDir)) return
      context.server.ws.send({ type: 'full-reload', path: '*' })
      return []
    },
  }
}

export default defineConfig({
  main: {
    plugins: [
      {
        name: 'mac-quit',
        buildStart() {
          if (process.platform !== 'darwin') return
          const source = resolve(__dirname, 'src/main/runtime/native/mac-quit.c')
          this.addWatchFile(source)
          const dir = mkdtempSync(resolve(tmpdir(), 'studio-mac-quit-'))
          const binary = resolve(dir, 'mac-quit.node')
          try {
            execFileSync('/usr/bin/clang', [
              '-arch',
              process.arch === 'x64' ? 'x86_64' : 'arm64',
              '-mmacosx-version-min=13.0',
              '-I',
              resolve(dirname(process.execPath), '../include/node'),
              '-Wall',
              '-Wextra',
              '-Werror',
              '-O2',
              '-fblocks',
              '-bundle',
              '-undefined',
              'dynamic_lookup',
              source,
              '-o',
              binary,
            ])
            this.emitFile({
              type: 'asset',
              fileName: 'mac-quit.node',
              source: readFileSync(binary),
            })
          } catch (error) {
            if (process.env.CI) throw error
            this.warn(
              '无法编译 macOS 退出调度模块，将沿用标准退出流程。请检查 Xcode 命令行工具和 Node 头文件。',
            )
          } finally {
            rmSync(dir, { recursive: true, force: true })
          }
        },
      },
      externalizeDepsPlugin({
        exclude: [
          // juice 是纯 ESM 包，不可 require()，需由 rollup 内联打包
          'juice',
          // Keep parse5 with entities 6. In the packaged ASAR, entities 4 can
          // otherwise shadow it and fail main-process startup on entities/decode.
          'parse5',
          // Altium parser is ESM-only; bundle it into the bounded preview worker.
          'altiumts',
        ],
      }),
      {
        name: 'verify-bundled-html-parser',
        generateBundle(_, bundle) {
          for (const chunk of Object.values(bundle)) {
            if (chunk.type !== 'chunk') continue
            const external = [...chunk.imports, ...chunk.dynamicImports].find(
              (id) => id === 'parse5' || id === 'entities/decode',
            )
            if (external) this.error(`Main bundle must not require external ${external}`)
          }
        },
      },
      {
        // 复制静态资源到构建输出（test-page.html 等）
        name: 'copy-static-assets',
        writeBundle(options) {
          // A drifted template would switch freshly enabled spaces to the isolated UI.
          execFileSync(process.execPath, [
            resolve(__dirname, 'scripts/vendor-space.mjs'),
            '--check',
          ])
          const outDir = options.dir ?? resolve(__dirname, 'out/main')
          // Package a fixed, offline compiler and React runtime. No dependency installation at launch.
          const bundle = resolve(outDir, 'personal-app')
          const tools = createRequire(resolve(__dirname, 'package.json'))
          cpSync(resolve(__dirname, 'resources/personal-app'), bundle, { recursive: true })
          copyFileSync(tools.resolve('typescript'), resolve(bundle, 'typescript.cjs'))
          copyFileSync(
            tools.resolve('typescript/LICENSE.txt'),
            resolve(bundle, 'typescript-LICENSE.txt'),
          )
          cpSync(
            resolve(__dirname, 'src/renderer/src/features/space-views'),
            resolve(bundle, 'template/space-views'),
            { recursive: true },
          )
          // Same cascade order as the workbench. The project's own style.css wins last.
          copyFileSync(
            resolve(__dirname, 'src/renderer/src/features/workspace-open/fixed-spaces.css'),
            resolve(bundle, 'base.css'),
          )
          writeFileSync(
            resolve(bundle, 'space.css'),
            [
              'src/renderer/src/assets/main.css',
              'src/renderer/src/components/workbench/markdown-editor.css',
              'resources/personal-app/space.css',
            ]
              .map((path) => readFileSync(resolve(__dirname, path), 'utf8'))
              .join('\n'),
          )
          const esbuild = createRequire(tools.resolve('vite'))('esbuild')
          esbuild.buildSync({
            entryPoints: ['vendor.js', 'markdown.js'].map((name) =>
              resolve(__dirname, 'resources/personal-app', name),
            ),
            outdir: bundle,
            allowOverwrite: true,
            external: ['/space-views/*'],
            alias: { '@shared': resolve(__dirname, 'src/shared') },
            platform: 'browser',
            bundle: true,
            minify: true,
            format: 'esm',
            define: { 'process.env.NODE_ENV': '"production"' },
          })
          copyFileSync(
            resolve(__dirname, 'src/main/playwright/test-page.html'),
            resolve(outDir, 'test-page.html'),
          )
          copyFileSync(
            resolve(__dirname, 'src/main/local-tts/tts-worker.cjs'),
            resolve(outDir, 'tts-worker.cjs'),
          )
          copyFileSync(
            resolve(__dirname, 'src/main/agent-host/agent-host-shim.cjs'),
            resolve(outDir, 'agent-host-shim.cjs'),
          )
          for (const file of ['asr-worker.cjs', 'asr-segmenter.cjs'])
            copyFileSync(resolve(__dirname, 'src/main/voice-input', file), resolve(outDir, file))
        },
      },
    ],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'pdf-reader-worker': resolve(__dirname, 'src/main/pdf/pdf-reader-worker.ts'),
          'model-usage-worker': resolve(__dirname, 'src/main/usage/model-usage-worker.ts'),
          'altium-preview-worker': resolve(__dirname, 'src/main/altium/altium-preview-worker.ts'),
          'cad-script-worker': resolve(__dirname, 'src/main/cad/cad-script/cad-script-worker.ts'),
          'claude-sdk-worker': resolve(
            __dirname,
            'src/main/agent-core/runtime/claude-sdk-worker.ts',
          ),
          'cclink-tim-worker': resolve(__dirname, 'src/main/cclink-remote/tim-worker.ts'),
        },
        external: [
          'playwright-core',
          'playwright',
          'chromium-bidi',
          // node-pty 是 native 模块，必须保持 external，由 Electron runtime 加载 .node
          'node-pty',
          // @yume-chan 系列包：ESM-only，含 Node.js 依赖，需 externalize
          '@yume-chan/adb',
          '@yume-chan/adb-scrcpy',
          '@yume-chan/scrcpy',
          '@yume-chan/stream-extra',
          '@yume-chan/event',
          '@yume-chan/async',
          '@yume-chan/struct',
          // agent-device：ESM-only，daemon/helper 需外部解析，参考 @yume-chan 模式
          'agent-device',
          'yaml',
        ],
      },
    },
  },
  preload: {
    build: {
      // Sandboxed preload cannot require shared local chunks. Keep main and auxiliary
      // entries fully bundled and isolated even though they share typed IPC contracts.
      isolatedEntries: true,
      externalizeDeps: false,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          auxiliary: resolve(__dirname, 'src/preload/auxiliary.ts'),
          browserHttpAuth: resolve(__dirname, 'src/preload/browser-http-auth.ts'),
          voiceBar: resolve(__dirname, 'src/preload/voice-bar.ts'),
          capabilityView: resolve(__dirname, 'src/preload/capability-view.ts'),
        },
      },
    },
  },
  renderer: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          voiceBar: resolve(__dirname, 'src/renderer/voice-bar.html'),
        },
      },
    },
    // Match electron-vite's Chromium build baseline; noVNC requires top-level await.
    optimizeDeps: { esbuildOptions: { target: 'chrome142' } },
    server: rendererServer,
    resolve: {
      alias: [
        { find: '@', replacement: resolve('src/renderer/src') },
        { find: '@shared', replacement: resolve('src/shared') },
      ],
    },
    plugins: [
      previewFrame('pptx'),
      previewFrame('mermaid'),
      pdfjsAssets(),
      reloadRendererOnStoreUpdate(),
      spaceComponents(),
      react(),
    ],
  },
})
