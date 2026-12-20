import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  rm,
  mkdir,
  readFile,
  writeFile,
  realpath,
  rename,
  chmod,
  appendFile,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Explicit isolated fixture root only; never touch an installed user application.
const root = await realpath(process.argv[2] ?? '')
assert.match(root, /^\/private\/tmp\/cclink-update-signed-smoke-[a-zA-Z0-9_-]+$/)
const helper = resolve('out/update-helper/cclink-update-helper')
const env = {
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  ELECTRON_RUN_AS_NODE: '',
  CCLINK_STUDIO_PACKAGED_SMOKE: '1',
}
const children = new Set()
const mounted = []
const fixturePaths = []
const experimentId = randomUUID().slice(0, 8)
// Range-download artifacts may be provided by the caller; only rename inside this isolated root.
for (const name of ['old', 'new']) {
  try {
    await rename(join(root, `${name}.parallel.dmg`), join(root, `${name}.dmg`))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

async function waitFor(get, timeout = 60000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await get()
    if (value) return value
    await new Promise((done) => setTimeout(done, 200))
  }
  throw new Error('Signed helper smoke timed out')
}

async function record(path) {
  return JSON.parse(await readFile(path, 'utf8').catch(() => 'null'))
}

// The historic signed builds cannot load a new fixture. Check the real,
// versioned status-bar label of the exact launched process via macOS Accessibility.
const observer = join(root, 'observer-' + experimentId)
execFileSync('/usr/bin/xcrun', [
  'swiftc',
  fileURLToPath(new URL('./signed-window.swift', import.meta.url)),
  '-o',
  observer,
])
async function observe(pid, target, version) {
  assert(Number.isSafeInteger(pid) && pid > 1)
  const check = (action) =>
    execFileSync(observer, [String(pid), target, version, action], {
      timeout: 70000,
      stdio: 'inherit',
    })
  check('verify')
  return { verify: () => check('verify'), close: () => check('close') }
}

try {
  const apps = []
  for (const name of ['old', 'new']) {
    const mount = join(root, `${name}-volume`)
    await mkdir(mount, { recursive: true })
    execFileSync(
      '/usr/bin/hdiutil',
      [
        'attach',
        '-readonly',
        '-nobrowse',
        '-noautoopen',
        '-mountpoint',
        mount,
        join(root, `${name}.dmg`),
      ],
      { stdio: 'ignore' },
    )
    mounted.push(mount)
    const app = join(mount, 'CCLink Studio 开源版.app')
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', app])
    apps.push(app)
  }
  for (const mode of [
    'success',
    'signature-tamper',
    'cancel',
    'permission-denied',
    'worker-crash',
    'startup-timeout',
  ]) {
    const testRoot = join(root, `${mode}-${experimentId}`)
    await mkdir(testRoot, { mode: 0o700 })
    const targetPath = join(testRoot, 'Studio.app')
    fixturePaths.push(targetPath)
    const stage = join(testRoot, '.cclink-update-fixture')
    const transactionRoot = join(testRoot, 'transaction')
    const candidatePath = join(stage, 'candidate.app')
    await mkdir(stage, { mode: 0o700 })
    await mkdir(transactionRoot, { mode: 0o700 })
    execFileSync('/usr/bin/ditto', [apps[0], targetPath])
    execFileSync('/usr/bin/ditto', [apps[1], candidatePath])
    const { spawnSync } = await import('node:child_process')
    const teamId = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', targetPath], {
      encoding: 'utf8',
    }).stderr.match(/TeamIdentifier=(\w+)/)[1]
    const home = join(testRoot, 'home')
    await mkdir(home, { mode: 0o700 })
    const testEnv = {
      ...env,
      HOME: home,
      USERPROFILE: home,
      CFFIXED_USER_HOME: home,
      TMPDIR: home,
      CODEX_HOME: join(home, 'codex'),
      CLAUDE_CONFIG_DIR: join(home, 'claude'),
      CCLINK_STUDIO_TEST_USER_DATA_PATH: join(testRoot, 'user-data'),
    }
    const old = spawn(join(targetPath, 'Contents/MacOS/CCLink Studio 开源版'), [], {
      env: testEnv,
      stdio: 'ignore',
    })
    children.add(old)
    const oldUi = await observe(old.pid, targetPath, '0.1.103')
    const nonce = randomUUID()
    await writeFile(
      join(transactionRoot, 'transaction.json'),
      JSON.stringify({
        targetPath,
        candidatePath,
        currentVersion: '0.1.103',
        targetVersion: '0.1.104',
        teamId,
        nonce,
        parentPid: old.pid,
      }),
      { mode: 0o600 },
    )
    if (mode === 'signature-tamper') {
      await appendFile(join(candidatePath, 'Contents/Info.plist'), '\n')
    }
    if (mode === 'permission-denied') await chmod(testRoot, 0o555)
    const install = spawn(helper, [transactionRoot], { env: testEnv, stdio: 'inherit' })
    children.add(install)
    if (mode === 'signature-tamper') {
      await waitFor(() => install.exitCode !== null)
      assert.equal(install.exitCode, 3)
      oldUi.verify()
      oldUi.close()
      console.log('PASS damaged candidate is rejected without closing or replacing the old App')
      continue
    }
    await waitFor(async () => {
      if (install.exitCode !== null)
        throw new Error(
          `Helper exited before readiness: ${install.exitCode}; diagnostic=${JSON.stringify(await record(join(transactionRoot, 'verification-error.json')))}`,
        )
      return record(join(transactionRoot, 'ready.json'))
    })
    if (mode === 'cancel') {
      await writeFile(join(transactionRoot, 'cancel.json'), JSON.stringify({ nonce }), {
        mode: 0o600,
      })
      await waitFor(() => install.exitCode !== null)
      assert.equal(install.exitCode, 5)
      oldUi.verify()
      oldUi.close()
      console.log(
        'PASS parent stays running until explicit normal shutdown; cancellation leaves it intact',
      )
      continue
    }
    await writeFile(join(transactionRoot, 'commit.json'), JSON.stringify({ nonce }), {
      mode: 0o600,
    })
    oldUi.close()
    const launched =
      mode === 'permission-denied'
        ? null
        : await waitFor(() => record(join(transactionRoot, 'launched.json')))
    if (mode === 'success') {
      const newUi = await observe(launched.pid, targetPath, '0.1.104')
      // Published baseline predates built-in startup receipts. This observer verifies the actual UI.
      await writeFile(
        join(transactionRoot, 'started.json'),
        JSON.stringify({ nonce, version: '0.1.104', pid: launched.pid }),
        { mode: 0o600 },
      )
      assert.equal(
        (await waitFor(() => record(join(transactionRoot, 'result.json')))).status,
        'succeeded',
      )
      newUi.close()
      console.log('PASS signed 0.1.103 → 0.1.104 atomic swap and real UI startup')
    } else {
      if (mode === 'worker-crash') {
        const worker = await record(join(transactionRoot, 'worker.json'))
        process.kill(worker.pid, 'SIGTERM')
      }
      assert.equal(
        (await waitFor(() => record(join(transactionRoot, 'result.json')), 180000)).status,
        mode === 'permission-denied' ? 'failed' : 'rolled_back',
      )
      if (mode === 'permission-denied') await chmod(testRoot, 0o700)
      const version = execFileSync(
        '/usr/bin/plutil',
        [
          '-extract',
          'CFBundleShortVersionString',
          'raw',
          '-o',
          '-',
          join(targetPath, 'Contents/Info.plist'),
        ],
        { encoding: 'utf8' },
      ).trim()
      assert.equal(version, '0.1.103')
      const restored = await waitFor(() => record(join(transactionRoot, 'restored.json')))
      const oldRestoredUi = await observe(restored.pid, targetPath, '0.1.103')
      oldRestoredUi.close()
      console.log(`PASS ${mode}: old signed App restored and actual old UI reopened`)
    }
  }
} finally {
  await rm(observer, { force: true })
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM')
  const { spawnSync } = await import('node:child_process')
  const processes = spawnSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout
  for (const line of processes.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(.*)$/)
    if (match && fixturePaths.some((path) => match[2].startsWith(`${path}/Contents/MacOS/`))) {
      try {
        process.kill(Number(match[1]), 'SIGTERM')
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
  }
  for (const mount of mounted.reverse())
    execFileSync('/usr/bin/hdiutil', ['detach', mount], { stdio: 'ignore' })
}
