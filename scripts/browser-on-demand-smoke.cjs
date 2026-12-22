// macOS, offline. Runs only an isolated Electron fixture. No Studio profiles or external sites.
/* eslint-disable @typescript-eslint/no-require-imports -- The CommonJS Electron entry loads the fixture synchronously before app.ready. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const { once } = require('node:events')
const { spawn, spawnSync } = require('node:child_process')
const { randomUUID, createHash } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')

const stalePort = '1\n/offline-stale-target\n'

function inventory() {
  const read = (file) => fs.readFileSync(file, 'utf8')
  const tools = 'src/main/mcp/modules/browser/index.ts'
  const actions = 'src/main/playwright/playwright-actions.ts'
  const names = Array.from(read(tools).matchAll(/name: 'browser_(\w+)'/g), (m) => m[1]).sort()
  assert(names.length > 0 && new Set(names).size === names.length)
  const matrix = read('docs/testing/browser-on-demand-automation.md')
    .split('| 分组')[1]
    .split('旧动作')[0]
  assert.deepEqual(names, Array.from(matrix.matchAll(/\x60([a-z_]+)\x60/g), (m) => m[1]).sort())
  const cases = new Set(Array.from(read(actions).matchAll(/^    case '(\w+)':/gm), (m) => m[1]))
  for (const name of names)
    assert(cases.delete(name.replace(/_([a-z])/g, (_, c) => c.toUpperCase())), name)
  assert.deepEqual([...cases].sort(), ['getCookies', 'setCookie'])
  const files = (dir, pattern) =>
    fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter(
        (entry) =>
          entry.isFile() &&
          /\.(?:[cm]?js|ts|sh|ya?ml)$/.test(entry.name) &&
          !entry.name.endsWith('.test.ts'),
      )
      .map((entry) => path.join(entry.parentPath, entry.name))
      .filter((file) => path.resolve(file) !== __filename && pattern.test(read(file)))
      .sort()
  const drivers = files(
    'scripts',
    /connectOverCDP|DevToolsActivePort|CDP 端口|remote-debugging-port|remote-debugging-pipe|DevTools listening|_?electron\.launch/,
  )
  const driverGroups = { externalPortDriver: [] }
  for (const file of drivers) {
    const source = read(file)
    const group =
      {
        'browser-on-demand-workbench.cjs': 'candidateAndRollbackAssertions',
        'browser-cdp-recovery-smoke.cjs': 'legacyRecovery',
        'smoke-view-host.cjs': 'candidateAssertions',
        'smoke-view-driver.mjs': /\bconnectOverCDP\b/.test(source)
          ? 'externalPortDriver'
          : 'candidateInMemoryDriver',
        'package-boundary.test.mjs': 'candidateAssertions',
        'auth-window-smoke.cjs': 'isolatedPort',
        'detachable-tabs-p0.cjs': 'isolatedPort',
        'baidu-login.mjs': 'externalExcluded',
      }[path.basename(file)] ??
      (/connectOverCDP/.test(source)
        ? 'externalPortDriver'
        : /_?electron\.launch/.test(source)
          ? 'electronLaunchDriver'
          : 'reviewPortReferences')
    ;(driverGroups[group] ??= []).push(file)
  }
  const callers = files(
    'src/main',
    /\bPlaywrightBridge\b|\bplaywrightBridge\b|ensurePlaywrightPage\(|\.debugger\b|discoverCdpPort\(|resetVisualPageScale\(/,
  )
  const workflows = files('.github/workflows', /connectOverCDP|DevToolsActivePort|pnpm smoke:/)
  const packageScripts = JSON.parse(read('package.json')).scripts
  const portCommands = Object.entries(packageScripts).flatMap(([name, command]) =>
    (driverGroups.externalPortDriver ?? [])
      .filter((file) => command.includes(file))
      .map((file) => ({
        name,
        file,
        workflows: workflows.filter((workflow) => read(workflow).split(/\s+/).includes(name)),
      })),
  )
  const hash = (file) => createHash('sha256').update(read(file)).digest('hex')
  const sources = [
    ...new Set([
      'package.json',
      'pnpm-lock.yaml',
      tools,
      actions,
      'src/main/runtime/app-lifecycle.ts',
      'src/main/playwright/browser-automation-mode.ts',
      'scripts/smoke-view-driver.mjs',
      'scripts/smoke-view-host.cjs',
      'scripts/smoke-view-offline.cjs',
      'scripts/packaged-fixture-copy.mjs',
      'scripts/personalization-fixture.mjs',
      'scripts/signed-window.swift',
      'scripts/smoke-login-fixture.cjs',
      'scripts/smoke-background-fixture.cjs',
      'scripts/smoke-remote-queue-fixture.cjs',
      ...files(
        'scripts',
        /createDevelopmentSmoke\(import.meta.url|prepareFixtureCopy\(|signed-window\.swift/,
      ),
      'scripts/managed-runtime-fixture.mjs',
      'scripts/managed-runtime-packaged-smoke.mjs',
      'scripts/browser-on-demand-lifecycle.cjs',
      'scripts/browser-on-demand-tasks.cjs',
      'scripts/browser-on-demand-pages.cjs',
      'scripts/browser-on-demand-publishing.cjs',
      'scripts/browser-on-demand-workbench.cjs',
      'scripts/browser-on-demand-install.cjs',
      'scripts/browser-cdp-recovery-smoke.cjs',
      'scripts/browser-cookie-security-smoke.cjs',
      'scripts/vite/vitest-browser-on-demand.config.ts',
      'src/renderer/src/features/diagnostics/browser-automation-diagnostic.ts',
      ...workflows,
      'src/main/playwright/playwright-view-actions.ts',
      'src/main/playwright/electron-view-dialog.ts',
      'src/main/browser/browser-task-runtime.ts',
      'src/main/playwright/in-process-playwright.ts',
      ...callers,
      __filename,
    ]),
  ]
  console.log(
    'Inventory',
    names.length,
    'tools,',
    drivers.length,
    'driver candidates,',
    callers.length,
    'main process consumers',
    portCommands.length,
    'direct package script references to external port drivers',
  )
  if (process.argv.includes('--inventory')) {
    console.log(
      JSON.stringify(
        {
          names,
          drivers,
          driverGroups,
          portCommands,
          workflows,
          callers,
          hashes: Object.fromEntries(
            sources.map((file) => [path.relative(process.cwd(), file), hash(file)]),
          ),
        },
        null,
        2,
      ),
    )
  }
}
async function main(onTransaction) {
  inventory()
  if (process.argv.includes('--inventory')) return
  const electron = require('electron')
  const esbuild = createRequire(require.resolve('vite'))('esbuild')
  const root = fs.mkdtempSync('/private/tmp/studio-view-test-')
  console.log('Temporary root', root)
  const server = require('node:http').createServer()
  let secure
  let tlsOrigin = '',
    fingerprint = ''
  try {
    const app = path.join(root, 'app')
    fs.mkdirSync(app)
    fs.writeFileSync(
      path.join(app, 'package.json'),
      JSON.stringify({ name: 'studio-offline', version: '1.0.0', main: 'index.cjs' }),
    )
    fs.copyFileSync(
      path.join(__dirname, 'browser-on-demand-pages.cjs'),
      path.join(app, 'pages-test.cjs'),
    )
    fs.copyFileSync(
      path.join(__dirname, 'browser-on-demand-publishing.cjs'),
      path.join(app, 'publishing-test.cjs'),
    )
    fs.copyFileSync(__filename, path.join(app, 'index.cjs'))
    fs.copyFileSync(
      path.join(__dirname, 'browser-on-demand-lifecycle.cjs'),
      path.join(app, 'lifecycle-test.cjs'),
    )
    fs.copyFileSync(
      path.join(__dirname, 'browser-on-demand-tasks.cjs'),
      path.join(app, 'tasks-test.cjs'),
    )
    fs.writeFileSync(
      path.join(app, 'fixture-renderer.cjs'),
      "const {ipcRenderer}=require('electron');ipcRenderer.on('browser:requestOpenTab',(_,payload)=>ipcRenderer.send('fixture:tab', payload.newTabId, payload.profileId, payload.accountId))",
    )
    fs.cpSync(
      path.dirname(require.resolve('playwright-core/package.json')),
      path.join(app, 'node_modules/playwright-core'),
      { recursive: true },
    )
    const buildOptions = {
      stdin: {
        contents: [
          "export {initializeBrowserAutomationMode} from './src/main/playwright/browser-automation-mode'",
          "export {PlaywrightViewConnection} from './src/main/playwright/playwright-view-connection'",
          "export {startBrowserAutomation, stopBrowserAutomation} from './src/main/runtime/browser-automation'",
          "export {RuntimeCapabilityRegistry} from './src/main/runtime/capability-registry'",
          "export {executePlaywrightAction} from './src/main/playwright/playwright-actions'",
          "export {configureAppCommandLine} from './src/main/runtime/app-lifecycle'",
        ].join('\n'),
        resolveDir: process.cwd(),
      },
      platform: 'node',
      format: 'cjs',
      bundle: true,
      external: ['electron', 'playwright-core'],
      outfile: path.join(app, 'fixture.cjs'),
    }
    const compare = process.argv.includes('--compare')
    const packagedPagesOnly = process.argv.includes('--pages-asar')
    const publishingOnly =
      !!onTransaction ||
      process.argv.includes('--publishing-only') ||
      process.argv.includes('--reset-probe')
    const pagesOnly = process.argv.includes('--pages-only')
    const tasksOnly = process.argv.includes('--tasks-only')
    const lifecycleOnly = process.argv.includes('--lifecycle-only')
    if (!lifecycleOnly && !tasksOnly && !pagesOnly) await esbuild.build(buildOptions)
    await esbuild.build({
      ...buildOptions,
      stdin: {
        ...buildOptions.stdin,
        contents: [
          "export {configureAppCommandLine} from './src/main/runtime/app-lifecycle'",
          "export {startBrowserAutomation, stopBrowserAutomation} from './src/main/runtime/browser-automation'",
          "export {RuntimeCapabilityRegistry} from './src/main/runtime/capability-registry'",
          "export {WebAffairStore} from './src/main/web-affairs/web-affair-store'",
          "export {WebAffairService} from './src/main/web-affairs/web-affair-service'",
          "export {PublishingPageAccess} from './src/main/article-publishing/publishing-page-access'",
          "export {ArticlePublishingBrowserPolicy} from './src/main/article-publishing/article-publishing-browser-policy'",
          "export {WebResourceService} from './src/main/web-resources/web-resource-service'",
          "export {executePlaywrightAction} from './src/main/playwright/playwright-actions'",
          "export {BrowserManager} from './src/main/browser/browser-manager'",
          "export {BrowserRecoveryHostRegistry} from './src/main/workbench/browser-recovery-host-registry'",
          "export {BrowserTaskRuntime} from './src/main/browser/browser-task-runtime'",
          "export {BrowserToolModule} from './src/main/mcp/modules/browser'",
          "export {McpToolHost} from './src/main/mcp/tool-host'",
          "export {FileService} from './src/main/fs/file-service'",
          "export {BrowserDownloadStore} from './src/main/browser/browser-download-store'",
          "export {browserProfilePartition} from './src/shared/browser-profile'",
        ].join('\n'),
      },
      outfile: path.join(app, 'lifecycle.cjs'),
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + server.address().port
    if (!compare && !tasksOnly && !lifecycleOnly && !publishingOnly) {
      const key = path.join(root, 'key.pem'),
        cert = path.join(root, 'cert.pem')
      const created = spawnSync(
        '/usr/bin/openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-days',
          '1',
          '-subj',
          '/CN=localhost',
          '-keyout',
          key,
          '-out',
          cert,
        ],
        { cwd: root, env: { HOME: root } },
      )
      assert.equal(created.status, 0)
      const pem = fs.readFileSync(cert)
      fingerprint = new (require('node:crypto').X509Certificate)(pem).fingerprint256
      secure = require('node:https').createServer(
        { key: fs.readFileSync(key), cert: pem },
        (req, res) => {
          res.setHeader('Content-Type', 'text/html')
          res.end(
            '<title>Local frame</title><p id=inside>isolated frame</p><input id=edit><iframe srcdoc="<b>nested</b>"></iframe>',
          )
        },
      )
      secure.listen(0, '127.0.0.1')
      await once(secure, 'listening')
      tlsOrigin = 'https://localhost:' + secure.address().port
    }
    const test = async (
      mode,
      exe,
      packaged,
      profile = fs.mkdtempSync(path.join(root, 'profile-')),
    ) => {
      const written = [],
        logins = [],
        opened = [],
        submitted = []
      const tokens = new Map()
      const accepted = new Set()
      const queries = new Map()
      let held, peer
      const dispatchIds = new Map()
      const warmedSockets = new Map()
      let resumeTimer
      const handler = async (r, s) => {
        if (mode === 'lifecycle' && r.url === '/pause-child' && !resumeTimer) {
          // Only pause the disposable main process we spawned, never the workstation.
          if (!child.kill('SIGSTOP')) return s.destroy()
          resumeTimer = setTimeout(() => {
            if (!child.kill('SIGCONT')) return s.destroy()
            s.end('resumed')
          }, 450)
          return
        }
        if (mode === 'rollback') {
          submitted.push(r.method)
          return s.destroy()
        }
        s.setHeader('Cache-Control', 'no-store')
        s.setHeader('Content-Type', 'text/html; charset=utf-8')
        if (r.url === '/login' && r.method === 'POST') {
          let user = ''
          for await (const chunk of r) user += chunk
          const cookie = 'demo=' + randomUUID()
          tokens.set(cookie, user)
          logins.push(user)
          const lifetime = mode === 'lifecycle-publishing' ? '; Max-Age=3600' : ''
          s.setHeader('Set-Cookie', cookie + '; Path=/; HttpOnly; SameSite=Strict' + lifetime)
          return s.end('ok')
        }
        if (r.url === '/login') return s.end('<title>Offline sign in</title>')
        if (r.url === origin + '/proxy-test') return s.end('local-proxy')
        const user = tokens.get(r.headers.cookie?.split('; ').find((v) => v.startsWith('demo=')))
        if (r.url.startsWith('/echo')) return s.end(user || 'none')
        if (r.url.startsWith('/route')) return s.end(r.headers['x-test'] || 'original')
        if (r.url.startsWith('/status')) {
          s.writeHead(404)
          return s.end('offline')
        }
        if (r.url === '/basic') {
          if (
            r.headers.authorization !==
            'Basic ' + Buffer.from('local:synthetic').toString('base64')
          ) {
            s.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Offline"' })
            return s.end('Manual confirmation required')
          }
          return s.end('<title>Authenticated</title>')
        }
        if (r.url === '/dropped') return r.socket.destroy()
        if (r.url === '/post' && r.method === 'POST') {
          let body = ''
          for await (const chunk of r) body += chunk
          return s.end(
            user === 'A' && body === 'v=offline' && r.headers.referer === origin + '/work'
              ? '<title>Posted once</title>'
              : 'unexpected',
          )
        }
        if (r.url === '/upload' && r.method === 'POST') {
          const bytes = []
          for await (const chunk of r) bytes.push(chunk)
          return s.end(
            user === 'A' && Buffer.concat(bytes).equals(Buffer.from([0, 1, 2, 255]))
              ? 'checked'
              : 'failed',
          )
        }
        if (r.url === '/overflow')
          return s.end(
            '<!doctype html><title>Overflow</title><style>body{margin:0}</style><div style="width:2110px;height:800px">wide</div>',
          )
        if (mode === 'lifecycle-tasks' && r.url === '/site-login') {
          s.setHeader('Set-Cookie', 'fixture=active; Domain=example.com.cn; Path=/; HttpOnly')
          return s.end('<title>Registered</title>')
        }
        if (mode === 'lifecycle-tasks' && r.url === '/site-home') {
          const loggedIn = r.headers.cookie?.includes('fixture=active')
          return s.end(
            `<title>${loggedIn ? 'Signed in' : 'Guest'}</title><input id="edit"><button type="button" id="read" onclick="document.title=document.querySelector('#edit').value">Read</button>`,
          )
        }
        if (!user) {
          s.writeHead(401)
          return s.end('signed out')
        }
        if (mode === 'lifecycle-publishing' && r.url.startsWith('/publication/')) {
          const [, , scenario, operation] = r.url.split('/')
          if (operation === 'warm') {
            warmedSockets.set(scenario, r.socket)
            return s.end('ready')
          }
          if (operation === 'stream') {
            peer = s
            return s.write('in-')
          }
          if (operation === 'finish') {
            assert(peer && !peer.destroyed)
            assert(!submitted.some(([name]) => name === scenario))
            peer.end('flight')
            peer = undefined
            return s.end('done')
          }
          if (operation === 'submit' && r.method === 'POST') {
            let body = ''
            for await (const chunk of r) body += chunk
            const click = r.headers['x-local-click']
            assert(click)
            if (dispatchIds.has(scenario)) assert.equal(dispatchIds.get(scenario), click)
            else dispatchIds.set(scenario, click)
            submitted.push([scenario, user, body])
            if (['reset', 'concurrent', 'native'].includes(scenario)) {
              const reused = warmedSockets.get(scenario) === r.socket
              if (scenario === 'native' && submitted.length === 1) assert(reused)
              if (scenario !== 'native') assert(!reused)
              console.log('before headers reset', scenario, 'warm socket', reused)
              if (scenario === 'native') return s.destroy()
              accepted.add(scenario)
              return s.destroy()
            }
            if (scenario === 'reject') {
              s.writeHead(422)
              return s.end('rejected')
            }
            accepted.add(scenario)
            if (scenario === 'disconnect') {
              held = s
              return
            }
            if (scenario === 'lost') {
              s.writeHead(200, { 'Content-Length': '8' })
              return s.write('a', () => s.destroy())
            }
            return s.end(scenario === 'delayed' ? 'pending' : 'accepted')
          }
          if (operation === 'accepted') return s.end(held ? 'yes' : 'no')
          if (operation === 'release' && held) {
            held.end('accepted')
            held = undefined
            return s.end('released')
          }
          if (operation === 'read' && r.method === 'GET') {
            queries.set(scenario, (queries.get(scenario) ?? 0) + 1)
            if (scenario === 'delayed' && queries.get(scenario) === 1) return s.end('pending')
            return s.end(accepted.has(scenario) ? 'found' : 'absent')
          }
        }
        if (r.url === '/download') {
          s.setHeader('Content-Disposition', 'attachment; filename="offline.txt"')
          return s.end('offline-download')
        }
        if (r.url === '/other')
          return s.end('<title>Other page</title><p>Other document</p><input id=edit>')
        if (r.url === '/work') {
          opened.push(user)
          return s.end(`<!doctype html><title>Local form</title>
            <input id=draft><input id=edit><button id=record>Record</button><output></output>
            <button id=publish>Local test only</button>
            <div><select id=choice><option>one</option><option>two</option></select>
            <input id=box type=checkbox><input id=upload type=file><input id=secret type=password>
            <span id=from draggable=true>drag me</span><span id=to ondragover="event.preventDefault()" ondrop="this.textContent='dropped'"> to here </span></div>
            <iframe id=frame srcdoc="<p>inside</p>"></iframe>
            <div id=scroller style="height:28px;overflow:auto"><div style="height:400px">Scroll here</div></div>
            <script>
              window.stamp=crypto.randomUUID()
              document.querySelector("#record").onclick=async()=>{
                const res=await fetch("/record",{method:"POST",body:document.querySelector("#edit").value})
                document.querySelector("output").textContent=await res.text()
              }
              document.querySelector("#publish").onclick=async()=>{
                await fetch("/submit",{method:"POST",body:document.querySelector("#draft").value})
                document.querySelector("output").textContent=await (await fetch("/receipt")).text()
              }
            </script>`)
        }
        if (r.url === '/submit' && r.method === 'POST') {
          let data = ''
          for await (const chunk of r) data += chunk
          submitted.push([user, data])
          return s.end('received')
        }
        if (r.url === '/receipt')
          return s.end(submitted.find((row) => row[0] === user)?.join('/') ?? 'missing')
        if (r.url === '/record' && r.method === 'POST') {
          let data = ''
          for await (const chunk of r) data += chunk
          written.push([user, data])
          return s.end(user + '/' + data)
        }
        s.writeHead(204)
        s.end()
      }
      server.on('request', handler)
      const args = [
        '--user-data-dir=' + profile,
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--no-proxy-server',
        '--host-resolver-rules=MAP localhost 127.0.0.1, ' +
          (mode === 'lifecycle-tasks'
            ? 'MAP register.example.com.cn 127.0.0.1, MAP www.example.com.cn 127.0.0.1, '
            : '') +
          'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        ...(mode.startsWith('lifecycle-pages') ? ['--site-per-process'] : []),
      ]
      if (!packaged) args.push(app)
      const child = spawn(exe, args, {
        cwd: root,
        stdio: 'inherit',
        env: {
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          HOME: profile,
          TMPDIR: profile,
          LANG: 'en_US.UTF-8',
          PROFILE: profile,
          MODE: mode,
          PACKED: packaged ? '1' : '0',
          ORIGIN: origin,
          TLS_ORIGIN: tlsOrigin,
          TLS_FINGERPRINT: fingerprint,
          STARTED: String(Date.now()),
        },
      })
      console.log('Started', mode, 'pid', child.pid)
      const timer = setTimeout(() => child.kill('SIGKILL'), 90000)
      try {
        const [code, signal] = await once(child, 'close')
        assert.equal(code, 0, mode + ' exited ' + code + ' ' + signal)
        if (mode === 'rollback') {
          assert.deepEqual(submitted, [])
          console.log('PASS legacy restart, synthetic session, draft, unknown result, no requests')
          return
        }
        if (mode.startsWith('compare-')) {
          assert.deepEqual(opened, ['A'])
          assert.deepEqual(logins, ['A'])
          assert.deepEqual(
            written,
            ['first', 'next', 'background'].map((value) => ['A', value]),
          )
          assert.deepEqual(submitted, [])
          return JSON.parse(fs.readFileSync(path.join(profile, 'metrics.json'), 'utf8'))
        }
        if (mode === 'lifecycle-publishing') {
          assert.deepEqual(logins, ['A', 'B'])
          assert.deepEqual(opened, logins)
          const counts = Object.fromEntries(
            ['native', 'reset', 'concurrent'].map((name) => [
              name,
              submitted.filter(([k]) => k === name).length,
            ]),
          )
          console.log('POST counts', JSON.stringify(counts))
          assert.deepEqual(counts, { native: 2, reset: 1, concurrent: 1 })
          const cases = [
            'success',
            'reject',
            'lost',
            'reset',
            'concurrent',
            'delayed',
            'disconnect',
          ]
          assert.deepEqual(
            submitted,
            ['native', 'native', ...cases].map((name) => [name, 'A', 'Article']),
          )
          assert.deepEqual(
            [...accepted],
            cases.filter((name) => name !== 'reject'),
          )
          const reviews = [...cases.slice(0, 5), 'busy', ...cases.slice(5)]
          assert.deepEqual(
            [...queries],
            reviews.map((name) => [name, name === 'delayed' ? 2 : 1]),
          )
          console.log(
            'PASS local publishing',
            packaged ? 'asar' : 'dev',
            cases.length,
            'protected requests',
            accepted.size,
            'accepted',
          )
          return
        }
        if (mode === 'lifecycle-tasks') {
          assert.deepEqual(logins, ['A', 'B'])
          assert.deepEqual(opened.slice(0, 2), logins)
          assert(opened.slice(2).every((user) => user === 'A'))
          assert.deepEqual(written, [['A', 'offline']])
          assert.deepEqual(submitted, [])
          console.log('PASS tasks', packaged ? 'asar' : 'dev')
          return
        }
        if (mode.startsWith('lifecycle')) {
          assert.deepEqual(logins, ['A', 'B'])
          assert.deepEqual(
            opened,
            ['lifecycle', 'lifecycle-restart'].includes(mode) ? ['A', 'B', 'B'] : logins,
          )
          assert.deepEqual(written, [])
          assert.deepEqual(submitted, [])
          console.log('PASS', mode, packaged ? 'asar' : 'dev')
          return
        }
        assert.deepEqual(opened, ['A', 'B', 'C'])
        assert.deepEqual(logins, opened)
        assert.deepEqual(written, [
          ['A', 'first'],
          ['B', 'second'],
          ['B', 'survives'],
          ['A', 'again'],
        ])
        assert.deepEqual(submitted, [['A', 'draft']])
        console.log(
          'PASS',
          mode,
          packaged ? 'asar' : 'dev',
          'server receipts',
          JSON.stringify(written),
        )
      } finally {
        clearTimeout(resumeTimer)
        clearTimeout(timer)
        server.off('request', handler)
        if (child.pid && child.exitCode === null && !child.signalCode) {
          child.kill('SIGKILL')
          await once(child, 'close')
        }
      }
    }
    if (compare) {
      const samples = { legacy: [], candidate: [] }
      for (let i = 0; i < 30; i++) {
        for (const mode of Object.keys(samples)) {
          const sample = await test('compare-' + mode, electron, false)
          samples[mode].push(sample)
          console.log('Sample', mode, i + 1, JSON.stringify(sample))
        }
      }
      for (const [mode, rows] of Object.entries(samples)) {
        const stats = {}
        for (const key of Object.keys(rows[0])) {
          const v = rows.map((row) => row[key]).sort((a, b) => a - b)
          assert(v.every(Number.isFinite))
          stats[key] = [(v[14] + v[15]) / 2, v[28]]
        }
        console.log('Comparison', mode, JSON.stringify(stats))
      }
      return
    }
    if (!packagedPagesOnly) {
      if (!lifecycleOnly && !tasksOnly && !pagesOnly) {
        await esbuild.build({
          ...buildOptions,
          stdin: {
            ...buildOptions.stdin,
            contents: [
              "export {WebAffairStore} from './src/main/web-affairs/web-affair-store'",
              "export {WebAffairService} from './src/main/web-affairs/web-affair-service'",
              "export {browserProfilePartition} from './src/shared/browser-profile'",
            ].join('\n'),
          },
          outfile: path.join(app, 'recovery.cjs'),
        })
        const publishingProfile = fs.mkdtempSync(path.join(root, 'profile-'))
        await test('lifecycle-publishing', electron, false, publishingProfile)
        onTransaction?.(publishingProfile)
        await test('rollback', electron, false, publishingProfile)
      }
      if (publishingOnly) return
      if (!lifecycleOnly && !tasksOnly) {
        const temporary = fs.mkdtempSync(path.join(root, 'profile-'))
        await test('lifecycle-pages', electron, false, temporary)
        await test('lifecycle-pages-restart', electron, false, temporary)
      }
      if (pagesOnly) return
      if (!lifecycleOnly) await test('lifecycle-tasks', electron, false)
      if (tasksOnly) return
      const profile = fs.mkdtempSync(path.join(root, 'profile-'))
      await test('lifecycle', electron, false, profile)
      fs.writeFileSync(path.join(profile, 'DevToolsActivePort'), stalePort, { flag: 'wx' })
      await test('lifecycle-restart', electron, false, profile)
      if (lifecycleOnly) return
      await test('baseline', electron, false)
      await test('single', electron, false)
    }
    const dest = path.join(root, 'Offline.app')
    const source = path.resolve(path.dirname(electron), '../..')
    fs.cpSync(source, dest, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (p) => path.basename(p) !== 'default_app.asar',
    })
    const builder = createRequire(
      require.resolve('app-builder-lib', { paths: [require.resolve('electron-builder')] }),
    )
    await builder('@electron/asar').createPackage(
      app,
      path.join(dest, 'Contents/Resources/app.asar'),
    )
    const binary = path.join(dest, 'Contents/MacOS/Offline')
    fs.renameSync(path.join(dest, 'Contents/MacOS/Electron'), binary)
    const plist = path.join(dest, 'Contents/Info.plist')
    const edit = spawnSync('/usr/bin/plutil', [
      '-replace',
      'CFBundleExecutable',
      '-string',
      'Offline',
      plist,
    ])
    assert.equal(edit.status, 0)
    if (!packagedPagesOnly) {
      await test('single', binary, true)
      await test('lifecycle', binary, true)
      await test('lifecycle-tasks', binary, true)
      await test('lifecycle-publishing', binary, true)
    }
    await test('lifecycle-pages', binary, true)
  } finally {
    secure?.closeAllConnections()
    secure?.close()
    server.closeAllConnections()
    server.close()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 })
    assert(!fs.existsSync(root))
    console.log('Removed', root)
  }
}
async function childTest() {
  const { app, session, BrowserWindow, WebContentsView } = require('electron')
  const { MODE, PROFILE, ORIGIN, PACKED, STARTED } = process.env
  assert.match(ORIGIN, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.match(PROFILE, /^\/private\/tmp\/studio-view-test-\w+\/profile-\w+$/)
  const comparison = MODE.startsWith('compare-')
  const legacy = MODE === 'baseline' || MODE === 'compare-legacy' || MODE === 'rollback'
  for (const k of ['userData', 'sessionData', 'downloads', 'crashDumps']) app.setPath(k, PROFILE)
  app.setAppLogsPath(PROFILE)
  const lifecycle = MODE.startsWith('lifecycle')
  const fixture = lifecycle ? require('./lifecycle.cjs') : require('./fixture.cjs')
  const {
    startBrowserAutomation,
    stopBrowserAutomation,
    RuntimeCapabilityRegistry,
    PlaywrightViewConnection,
    executePlaywrightAction: act,
    configureAppCommandLine,
  } = fixture
  if (legacy) {
    fs.writeFileSync(
      path.join(PROFILE, 'settings.json'),
      JSON.stringify({ browserAutomationMode: 'legacy-cdp' }),
    )
    fixture.initializeBrowserAutomationMode(PROFILE)
  }
  if (legacy || lifecycle || comparison) configureAppCommandLine(app)
  await app.whenReady()
  assert.equal(app.isPackaged, PACKED === '1')
  const metrics = { mode: MODE, packaged: app.isPackaged, readyMs: Date.now() - Number(STARTED) }
  const host = new BrowserWindow({
    width: 980,
    height: 560,
    show: false,
    title: 'Offline task isolation',
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      ...(MODE === 'lifecycle-tasks'
        ? { preload: path.join(__dirname, 'fixture-renderer.cjs') }
        : {}),
    },
  })
  // A never-navigated window has an empty CDP target and stalls the legacy handshake.
  await host.loadURL('about:blank')
  host.showInactive()
  let foreign = 0
  function checkNoPort() {
    if (legacy) return
    assert(!app.commandLine.hasSwitch('remote-debugging-port'))
    assert(!app.commandLine.hasSwitch('remote-debugging-pipe'))
    const portFile = path.join(PROFILE, 'DevToolsActivePort')
    if (MODE === 'lifecycle-restart') assert.equal(fs.readFileSync(portFile, 'utf8'), stalePort)
    else assert(!fs.existsSync(portFile))
    const r = spawnSync(
      '/usr/sbin/lsof',
      ['-nP', '-a', '-p', String(process.pid), '-iTCP', '-sTCP:LISTEN'],
      { encoding: 'utf8' },
    )
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.equal(r.stdout + r.stderr, '')
  }
  checkNoPort()
  if (lifecycle) return require('./lifecycle-test.cjs')(fixture, host, checkNoPort, metrics)
  const runtime = { capabilities: new RuntimeCapabilityRegistry() }
  if (comparison)
    runtime.browserManager = {
      prepareBlankViewsForCdp() {},
      attachPlaywright() {},
      detachPlaywright() {},
    }
  if (legacy || comparison) await startBrowserAutomation(runtime)
  const bridge = runtime.playwrightBridge
  if (legacy) assert(bridge?.isConnected() && !bridge.onDemand)
  if (MODE === 'rollback') {
    const { WebAffairService, WebAffairStore, browserProfilePartition } = require('./recovery.cjs')
    const meta = JSON.parse(fs.readFileSync(path.join(PROFILE, 'recovery.json'), 'utf8'))
    const partition = session.fromPartition(browserProfilePartition(meta.profileId))
    assert(partition.storagePath.startsWith(PROFILE + '/'))
    const cookies = await partition.cookies.get({ url: ORIGIN, name: 'demo' })
    assert(cookies.length === 1 && cookies[0].httpOnly && !cookies[0].session)
    const draft = path.join(PROFILE, 'reset.md')
    assert.equal(fs.readFileSync(draft, 'utf8'), '# Article')
    const service = new WebAffairService(() => meta.resources, new WebAffairStore(draft + '.json'))
    await service.load()
    const restored = service.getProjectSnapshot(meta.workspaceId).data.affairs[0]
    assert.equal(restored.id, meta.args[0])
    const state = restored.articlePublishing
    assert.equal(state.sideEffects.at(-1).key, meta.key)
    assert.equal(state.sideEffects.at(-1).status, 'result-unknown')
    assert.equal(state.publication.status, 'result-unknown')
    const replay = await service.reserveArticlePublishingSideEffect(
      ...meta.args,
      'publish',
      'retry',
      meta.taskId,
      meta.workspaceId,
    )
    assert.equal(replay.success, false)
    await service.flush()
    await stopBrowserAutomation(runtime)
    host.destroy()
    return
  }
  async function login(user, x) {
    const s = session.fromPartition('persist:mock-' + user)
    assert(s.storagePath.startsWith(PROFILE + '/'))
    s.webRequest.onBeforeRequest((d, cb) => {
      const local = d.url.startsWith(ORIGIN + '/')
      if (!local) foreign++
      cb({ cancel: !local })
    })
    const view = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        session: s,
        backgroundThrottling: false,
        focusOnNavigation: false,
      },
    })
    host.contentView.addChildView(view)
    view.setBounds({ x, y: 0, width: 465, height: 480 })
    const wc = view.webContents
    await wc.loadURL(ORIGIN + '/login')
    assert(!wc.debugger.isAttached())
    await wc.executeJavaScript(
      'fetch("/login",{method:"POST",body:' + JSON.stringify(user) + '}).then(r=>r.text())',
    )
    await wc.loadURL(ORIGIN + '/work')
    const stamp = await wc.executeJavaScript(
      'document.querySelector("#draft").value="draft";window.stamp',
    )
    assert(stamp)
    return { view, wc, user, stamp, id: wc.id, target: wc.getOrCreateDevToolsTargetId(), s }
  }
  if (comparison) {
    assert.equal(bridge.onDemand, !legacy)
    const sample = { ready: Date.now() - Number(STARTED) }
    const a = await login('A', 0)
    const client = a.wc.debugger
    const listeners = () => client.listenerCount('message') + client.listenerCount('detach')
    sample.idleListeners = listeners()
    await delay(250)
    const cpu = process.cpuUsage(),
      idleStart = performance.now()
    await delay(500)
    const usage = process.cpuUsage(cpu)
    sample.idleCpu = Math.round((usage.user + usage.system) / (performance.now() - idleStart)) / 10
    sample.rssMiB = Math.round(process.memoryUsage().rss / 1048576)
    const controller = new AbortController()
    const acquire = () =>
      legacy
        ? bridge.claimPageForView('A', a.wc, a.wc.getURL())
        : bridge.acquireView('A', {
            contents: a.wc,
            signal: controller.signal,
            isCurrent: () => !a.wc.isDestroyed(),
          })
    let page
    for (const value of ['first', 'next', 'background']) {
      if (value === 'background') {
        host.contentView.removeChildView(a.view)
        a.view.setVisible(false)
      }
      const start = performance.now()
      if (!page) page = await acquire()
      await act(page, { type: 'fill', selector: '#edit', value }, bridge)
      await act(page, { type: 'click', selector: '#record' }, bridge)
      await page.getByText('A/' + value, { exact: true }).waitFor({ timeout: 5000 })
      sample[value] = Math.round(performance.now() - start)
    }
    const stop = performance.now()
    if (legacy) bridge.unregisterPage('A')
    else controller.abort()
    assert.equal(await a.wc.executeJavaScript('window.stamp'), a.stamp)
    sample.handoff = Math.round(performance.now() - stop)
    await stopBrowserAutomation(runtime)
    sample.remaining = listeners() - sample.idleListeners
    assert.equal(sample.remaining, 0)
    assert(!client.isAttached())
    assert.equal(foreign, 0)
    checkNoPort()
    fs.writeFileSync(path.join(PROFILE, 'metrics.json'), JSON.stringify(sample))
    host.destroy()
    return
  }
  const start = Date.now()
  const a = await login('A', 0),
    b = await login('B', 480),
    control = await login('C', 945)
  metrics.manualMs = Date.now() - start
  const verify = async (t) => {
    assert.equal(t.wc.id, t.id)
    assert.equal(t.wc.session, t.s)
    assert.equal(t.wc.getOrCreateDevToolsTargetId(), t.target)
    assert.equal(await t.wc.executeJavaScript('window.stamp'), t.stamp)
    assert.equal(await t.wc.executeJavaScript('document.querySelector("#draft").value'), 'draft')
  }
  const begin = async (t) => {
    if (bridge) return { page: await bridge.claimPageForView(t.user, t.wc, t.wc.getURL()) }
    const cancel = new AbortController()
    const link = new PlaywrightViewConnection({
      contents: t.wc,
      signal: cancel.signal,
      isCurrent: () => !t.wc.isDestroyed() && t.wc.session === t.s,
    })
    const pending = link.acquire()
    assert.equal(link.acquire(), pending)
    const page = await pending
    assert.equal(page.context().pages().length, 1)
    assert.equal(await page.evaluate('window.stamp'), t.stamp)
    return { page, cancel, link }
  }
  const record = async (page, user, value) => {
    page.setDefaultTimeout(3500)
    await act(page, { type: 'fill', selector: '#edit', value }, bridge)
    await act(page, { type: 'click', selector: '#record' }, bridge)
    await page.getByText(user + '/' + value, { exact: true }).waitFor()
  }
  const first = Date.now()
  const [one, two] = await Promise.all([begin(a), begin(b)])
  await assert.rejects(one.page.evaluate('prompt("offline")'), /prompt.*not supported/i)
  console.log('Electron prompt unavailable in', MODE)
  await record(one.page, 'A', 'first')
  metrics.firstMs = Date.now() - first
  if (!bridge) {
    // Neither target discovery nor browser-level data access belongs to a single-page task.
    await assert.rejects(one.page.context().cookies(), /Storage.getCookies/)
    await assert.rejects(one.page.context().newPage(), /Target.createTarget/)
    await assert.rejects(begin(a), /占用/)
    assert(a.wc.debugger.isAttached())
  }
  checkNoPort()
  b.view.setVisible(false)
  host.contentView.removeChildView(b.view)
  const bg = Date.now()
  await record(two.page, 'B', 'second')
  metrics.backgroundMs = Date.now() - bg
  if (!bridge) {
    const stale = one.page.locator('#absent').waitFor({ timeout: 5000 })
    const rejected = assert.rejects(stale, /closed|disconnect|cancel/i)
    await delay(40)
    one.cancel.abort()
    await one.link.release()
    await rejected
    assert(one.page.isClosed())
    assert(!a.wc.debugger.isAttached())
    assert(b.wc.debugger.isAttached())
    assert(!control.wc.debugger.isAttached())
    await assert.rejects(one.page.fill('#edit', 'late'))
  }
  await record(two.page, 'B', 'survives')
  await verify(b)
  await verify(a)
  await a.wc.executeJavaScript('document.querySelector("#edit").value="human"')
  const restart = Date.now()
  if (bridge) await bridge.ensureConnected('baseline_rebind', true)
  const again = await begin(a)
  assert.equal(await again.page.inputValue('#edit'), 'human')
  await record(again.page, 'A', 'again')
  metrics.rebindMs = Date.now() - restart
  const submit = Date.now()
  await act(again.page, { type: 'click', selector: '#publish' }, bridge)
  await again.page.getByText('A/draft', { exact: true }).waitFor()
  metrics.localSubmitAndVerifyMs = Date.now() - submit
  if (bridge) await stopBrowserAutomation(runtime)
  else {
    await Promise.all([again.link.release(), two.link.release()])
    const abort = new AbortController()
    const race = new PlaywrightViewConnection({
      contents: a.wc,
      isCurrent: () => true,
      signal: abort.signal,
    })
    const opening = race.acquire()
    abort.abort()
    await assert.rejects(opening)
    await race.release()
    const stale = new AbortController()
    let current = true
    const guarded = new PlaywrightViewConnection({
      contents: a.wc,
      isCurrent: () => current,
      signal: stale.signal,
    })
    const original = await guarded.acquire()
    current = false
    await assert.rejects(original.fill('#draft', 'not allowed'))
    await guarded.release()
    assert(!a.wc.debugger.isAttached())
  }
  for (const t of [a, b, control]) {
    await verify(t)
    assert(!t.wc.debugger.isAttached())
  }
  assert.equal(await control.wc.executeJavaScript('document.querySelector("#edit").value'), '')
  assert.equal(foreign, 0)
  checkNoPort()
  console.log('RESULT', JSON.stringify(metrics))
  b.wc.close()
  host.destroy()
}
if (process.versions.electron) {
  const { app } = require('electron')
  // Keep an isolated fixture failure observable instead of blocking on Electron's error dialog.
  process.on('uncaughtException', (error) => {
    console.error('Uncaught fixture error', error)
    app.exit(1)
  })
  childTest().then(
    () => app.exit(0),
    (err) => {
      console.error(err)
      app.exit(1)
    },
  )
} else if (require.main !== module) module.exports = main
else
  main().catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
