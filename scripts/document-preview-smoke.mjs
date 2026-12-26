// Exercises the production native view and asset collector, with deterministic providers.
import { join, resolve } from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import electronRuntime from 'electron'

async function run() {
  const dir = fs.mkdtempSync(join(tmpdir(), 'studio-document-smoke-'))
  console.log('Isolated document smoke:', dir)
  try {
    process.env.NODE_ENV = 'production'
    const { build, runnerImport } = await import('vite')
    const {
      module: { previewFrame },
    } = await runnerImport(resolve('scripts/vite/preview-frame.ts'))
    await build({
      configFile: false,
      logLevel: 'error',
      build: {
        outDir: dir,
        emptyOutDir: false,
        lib: {
          entry: {
            views: 'src/main/browser/document-views.ts',
            provider: 'src/main/remote/remote-provider-ipc.ts',
            guard: 'src/main/ipc/trusted-renderer-guard.ts',
          },
          formats: ['cjs'],
          fileName: (_, name) => name + '.cjs',
        },
        rollupOptions: {
          external: [/^node:/, 'electron'],
          output: { chunkFileNames: '[name].cjs' },
        },
      },
    })
    await build({
      configFile: false,
      logLevel: 'error',
      plugins: [previewFrame('mermaid')],
      resolve: { alias: { '@shared': resolve('src/shared') } },
      esbuild: { jsx: 'automatic', jsxDev: false },
      define: { 'process.env.NODE_ENV': '"production"' },
      build: {
        outDir: dir,
        emptyOutDir: false,
        lib: {
          entry: 'scripts/document-preview-fixture.jsx',
          formats: ['iife'],
          name: 'fixture',
          fileName: () => 'fixture.js',
          cssFileName: 'fixture',
        },
      },
    })
    fs.writeFileSync(
      join(dir, 'fixture.html'),
      '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><main class="remote-file-viewer" style="height:460px;margin-top:80px"></main><script src="fixture.js"></script>',
    )
    fs.writeFileSync(
      join(dir, 'bridge.cjs'),
      `const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('cclinkStudio',{remote:{preview:input=>ipcRenderer.invoke('remote:preview',input),documentPreview:input=>ipcRenderer.invoke('remote:documentPreview',input)}})`,
    )
    await new Promise((resolve, reject) => {
      const child = spawn(
        electronRuntime,
        [fileURLToPath(import.meta.url), dir, '--user-data-dir=' + join(dir, 'profile')],
        { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '' } },
      )
      const timer = setTimeout(() => child.kill('SIGKILL'), 90000)
      child.on('error', reject)
      child.once('close', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else reject(Error('Electron smoke exited ' + code))
      })
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    assert(!fs.existsSync(dir))
  }
}
async function electron() {
  const { app, protocol, BrowserWindow } = electronRuntime
  const dir = process.argv[2]
  fs.mkdirSync(join(dir, 'profile'), { recursive: true })
  app.setPath('userData', join(dir, 'profile'))
  protocol.registerSchemesAsPrivileged([
    { scheme: 'studio-document', privileges: { standard: true, secure: true, corsEnabled: true } },
  ])
  await app.whenReady()
  const bundle = async (name) =>
    (await import(pathToFileURL(join(dir, name + '.cjs')).href)).default
  const { DocumentViews } = await bundle('views')
  const views = new DocumentViews()
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: join(dir, 'bridge.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  const url = pathToFileURL(join(dir, 'fixture.html')).href
  const guard = (await bundle('guard')).createTrustedRendererGuard(win, url)
  let current
  const { registerRemoteProviderIpc } = await bundle('provider')
  registerRemoteProviderIpc(
    () => current,
    guard,
    () => views,
  )
  async function mounted(expected) {
    const started = Date.now()
    // Opening includes the document service's 30s dependency and navigation deadline.
    const limit = expected ? 32000 : 4000
    while (win.contentView.children.length !== expected && Date.now() - started < limit)
      await new Promise((resolve) => setTimeout(resolve, 30))
    if (expected) console.log('HTML mount (ms)', Date.now() - started)
    assert.equal(
      win.contentView.children.length,
      expected,
      await win.webContents.executeJavaScript('document.body.innerText'),
    )
  }
  try {
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error' && !event.message.includes('offline.invalid'))
        console.error(
          'Fixture error:',
          event.sourceId,
          event.lineNumber,
          event.message.slice(0, 500),
        )
    })
    await win.loadURL(url)
    const owner = win.webContents
    await owner.executeJavaScript(`new Promise(resolve => {
      const frame = document.createElement('iframe')
      frame.setAttribute('sandbox', 'allow-scripts')
      frame.src = 'mermaid-preview.html'
      frame.onload = () => resolve(true)
      document.body.append(frame)
    })`)
    const sandbox = owner.mainFrame.frames[0]
    assert.deepEqual(
      await sandbox.executeJavaScript('[self.origin, typeof require, typeof window.cclinkStudio]'),
      ['null', 'undefined', 'undefined'],
    )
    let requested = false
    owner.session.webRequest.onBeforeRequest({ urls: ['https://offline.invalid/*'] }, (_, done) => {
      requested = true
      done({ cancel: true })
    })
    const blocked = await sandbox.executeJavaScript(`new Promise(resolve => {
      document.addEventListener('securitypolicyviolation', event => resolve(event.effectiveDirective), { once: true })
      const image = new Image()
      image.src = 'https://offline.invalid/ignored.png'
      setTimeout(() => resolve('timeout'), 2000)
    })`)
    owner.session.webRequest.onBeforeRequest(null)
    assert.equal(requested, false)
    assert.equal(blocked, 'img-src')
    await owner.executeJavaScript("document.querySelector('iframe').remove()")
    const markdown = [
      '~~~mermaid',
      'graph TD',
      '开始-->结束',
      '~~~',
      '',
      '~~~mermaid',
      'bad-diagram',
      '~~~',
      '',
      '~~~Mermaid',
      'sequenceDiagram',
      'A->>B: Hello',
      '~~~',
    ].join('\n')
    console.log('Mermaid sandbox: opaque origin, no preload, external image blocked')
    // Reopen both documents concurrently. With only a URL fragment separating
    // them, removing the first finished frame could strand its sibling.
    for (let round = 0; round < 5; round++) {
      const checked = await owner.executeJavaScript(
        '(async () => { try { return await window.checkDiagrams(' +
          JSON.stringify(markdown) +
          ') } catch(e) { return String(e.stack || e) } })()',
      )
      if (!Array.isArray(checked)) throw Error(checked)
      const [local, remote] = checked
      if (round === 0) console.log('Mermaid results', local, remote)
      assert.deepEqual(local.dimensions, remote.dimensions)
      assert(local.dimensions.flat().every((n) => n > 0))
      for (const view of [local, remote]) assert(view.chinese && view.fallback && !view.inlineSVG)
      assert(local.editing && !remote.editing && remote.copy)
      assert.equal(await owner.executeJavaScript("document.querySelectorAll('iframe').length"), 0)
    }
    console.log(
      'Electron: five concurrent document pairs passed Mermaid flowchart and sequence, fallback, edit permissions and frame cleanup',
    )
    const kicad = ['alias.kicad_sch', 'tee.kicad_pcb'].map((name) =>
      fs.readFileSync(
        new URL('./fixtures/kicad-editing-regressions/' + name, import.meta.url),
        'utf8',
      ),
    )
    assert.equal(
      await owner.executeJavaScript('window.checkReadOnly(...' + JSON.stringify(kicad) + ')'),
      'ok',
    )
    console.log('Electron: read-only Markdown syntax, KiCad sheet, board and layer redraw passed')
    const files = {
      '/demo/doc/app.css': '@import "../base style.css";',
      '/demo/base style.css': 'body{color:rgb(12, 34, 56)}',
      '/demo/doc/app+main.js': 'document.body.dataset.script="loaded"',
      '/demo/pic.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="41" height="32"/>',
    }
    for (const transport of ['codexhost', 'cclink']) {
      let online = true
      const ref = {
        kind: 'remote',
        transport,
        endpointId: 'test',
        workspaceId: '/demo',
        path: '/demo',
      }
      const id = randomUUID()
      const text =
        '<!DOCTYPE html><meta charset="utf-8"><link rel="stylesheet" href="app.css"><body><button onclick="this.textContent=42">交互</button><script src="./app+main.js"></script><img src="../pic.svg"><script>document.body.dataset.inline="ok"</script>'
      const path = '/demo/doc/index.html'
      files[path] = text
      const asset = (path) => {
        if (files[path] instanceof Error) throw files[path]
        return files[path]
      }
      const provider = {
        getStatus: async () => ({
          state: online ? 'online' : 'offline',
          capabilities: { file: { read: true } },
        }),
        readFile: async ({ path }) =>
          asset(path) === null
            ? { success: false, remoteError: { code: 'REMOTE_FILE_NOT_FOUND' } }
            : { success: true, file: { content: files[path], complete: true } },
        readDocumentAsset:
          transport === 'codexhost'
            ? async (_ref, path) => (asset(path) === null ? null : Buffer.from(files[path]))
            : undefined,
      }
      if (transport === 'codexhost')
        provider.preview = async () => ({ kind: 'text', text, complete: true })
      current = provider
      if (!provider.preview) {
        const read = (path) =>
          owner.executeJavaScript(
            'window.cclinkStudio.remote.preview(' + JSON.stringify({ ref, path }) + ')',
          )
        const svg = await read('/demo/pic.svg')
        assert.equal(svg.value.rendered.kind, 'image')
        assert.equal(svg.value.text, files['/demo/pic.svg'])
        files['/demo/board.gtl'] = '%FSLAX24Y24*%%MOMM*%X000000Y000000D02*X010000Y020000D01*M02*'
        assert.equal((await read('/demo/board.gtl')).value.rendered.geometry.segments.length, 1)
      }
      const response = await owner.executeJavaScript(
        'window.cclinkStudio.remote.preview(' + JSON.stringify({ ref, path }) + ')',
      )
      assert(response.success)
      assert.equal(response.value.text, text)
      assert.equal(response.value.complete, true)
      await owner.executeJavaScript(
        'window.mount(' + JSON.stringify({ workspace: ref, path, text }) + ')',
      )
      await mounted(1)
      const native = win.contentView.children.at(-1)
      assert(native.getBounds().height > 300)
      assert.equal(
        await native.webContents.executeJavaScript('document.querySelector("button").textContent'),
        '交互',
      )
      await native.webContents.executeJavaScript('document.querySelector("button").click()')
      const checkRecovery = () =>
        owner.executeJavaScript('window.checkRecovery(' + JSON.stringify(text) + ')')
      for (let i = 0; i < 3; i++) assert.equal(await checkRecovery(), false)
      const css = files['/demo/base style.css']
      files['/demo/base style.css'] = Error('simulated connection reset')
      await assert.rejects(checkRecovery(), /网页引用文件核对失败/)
      files['/demo/base style.css'] = null
      assert.equal(await checkRecovery(), true)
      files['/demo/base style.css'] = css.replace('12', '13')
      assert.equal(await checkRecovery(), true)
      files['/demo/base style.css'] = css
      assert.equal(await checkRecovery(), false)
      assert.equal(win.contentView.children.at(-1), native)
      assert.equal(
        await native.webContents.executeJavaScript('document.querySelector("button").textContent'),
        '42',
      )
      console.log(
        transport,
        'Electron: recovery kept the clicked button and distinguished CSS read failure, removal and change',
      )
      await owner.executeJavaScript(`{
        const menu = document.createElement('div')
        menu.className = 'floating-surface'
        menu.id = 'edge-menu'
        const box = document.querySelector('.document-preview-slot').getBoundingClientRect()
        menu.style.cssText = 'position:fixed;right:4px;width:80px;height:22px;top:' + box.top + 'px'
        document.body.append(menu)
      }`)
      await mounted(0)
      await owner.executeJavaScript('document.getElementById("edge-menu").remove()')
      await mounted(1)
      assert.equal(win.contentView.children.at(-1), native)
      assert.equal(
        await native.webContents.executeJavaScript('document.querySelector("button").textContent'),
        '42',
      )
      await owner.executeJavaScript('window.mount(null)')
      await mounted(0)
      const control = (action, fields = {}) =>
        views.control(owner, { action, id, ...fields }, () => provider)
      const result = await control('open', { ref, path, text })
      assert.deepEqual(result, {
        ok: true,
        missing: [],
      })
      assert((await control('bounds', { rect: { x: 30, y: 100, width: 380, height: 360 } })).ok)
      const guest = win.contentView.children.at(-1).webContents
      const inspected = await guest.executeJavaScript(
        'document.querySelector("button").click(); [document.body.dataset.inline,document.body.dataset.script,document.querySelector("button").textContent,getComputedStyle(document.body).color,document.images[0].naturalWidth,typeof require,typeof window.cclinkStudio,typeof RTCPeerConnection]',
      )
      assert.deepEqual(inspected, [
        'ok',
        'loaded',
        '42',
        'rgb(12, 34, 56)',
        41,
        'undefined',
        'undefined',
        'undefined',
      ])
      assert.equal(
        await guest.executeJavaScript('fetch("https://example.invalid").then(()=>true,()=>false)'),
        false,
      )
      assert.equal(
        await guest.executeJavaScript('window.open("about:blank")===undefined').catch(() => true),
        true,
      )
      assert((await control('check')).ok)
      online = false
      assert(!(await control('check')).ok)
      assert.equal(win.contentView.children.length, 0)
      online = true
      assert.deepEqual(await control('open', { ref, path, text: text + 'stale' }), {
        ok: false,
        message: '文件已变化，重新读取后再预览',
      })
      console.log(
        transport,
        'Electron: React slot, trusted IPC, interaction, JS, CSS, attachments, isolation, disconnect and source drift passed',
      )
    }
  } finally {
    guard.ipcRegistrations.dispose()
    views.dispose()
    win.destroy()
  }
}
if (process.versions.electron)
  electron().then(
    () => electronRuntime.app.exit(0),
    (e) => {
      console.error(e)
      electronRuntime.app.exit(1)
    },
  )
else
  run().catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
