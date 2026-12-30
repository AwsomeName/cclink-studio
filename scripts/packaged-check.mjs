import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, cp, mkdtemp, open, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// No parent -> app messages. The installed binary chooses its own fixed check by platform.
export async function checkPackage(executable, evidence, model) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-package-')))
  const profile = join(root, 'profile')
  const home = join(root, 'home')
  console.log('Temporary packaged check:', root)
  let child, log, timer
  try {
    if (model) await cp(model, join(root, 'model'), { recursive: true })
    log = await open(join(root, 'application.log'), 'wx', 0o600)
    const offline = process.argv.includes('--offline') || process.env.npm_config_offline === 'true'
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) =>
        /^(PATH|LANG|LC_ALL|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|TEMP|TMP|TMPDIR|PROCESSOR_ARCHITECTURE)$/i.test(
          key,
        ),
      ),
    )
    child = spawn(
      executable,
      offline
        ? [
            '--disable-background-networking',
            '--no-proxy-server',
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
          ]
        : [],
      {
        cwd: root,
        stdio: ['ignore', log.fd, log.fd],
        env: {
          ...env,
          HOME: home,
          USERPROFILE: home,
          CFFIXED_USER_HOME: home,
          CODEX_HOME: join(home, 'codex'),
          CLAUDE_CONFIG_DIR: join(home, 'claude'),
          CCLINK_STUDIO_PACKAGED_SMOKE: '1',
          CCLINK_STUDIO_PACKAGE_SELF_CHECK: '1',
          CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
          npm_config_offline: String(offline),
        },
      },
    )
    console.log('Packaged check pid:', child.pid)
    timer = setTimeout(() => child.kill('SIGKILL'), process.platform === 'win32' ? 180000 : 800000)
    const [code, signal] = await once(child, 'close')
    assert.equal(code, 0, 'Packaged check did not exit cleanly: ' + (signal ?? code))
    const result = JSON.parse(await readFile(join(root, 'result.json'), 'utf8'))
    assert.equal(result.platform, process.platform)
    assert.equal(result.arch, process.arch)
    assert.equal(result.renderer, 'file://')
    if (process.platform === 'darwin') {
      assert.equal(result.phase, 'ended')
      assert.equal(result.modelHealth, 'healthy')
      const wav = await readFile(join(root, 'speech.wav'))
      assert.equal(wav.length, result.firstClipBytes)
      assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
      assert(result.firstClipDuration > 0 && wav.subarray(44).some((byte) => byte !== 0))
    } else {
      assert.equal(result.checks.length, 5)
      assert.equal(
        (await readFile(join(home, 'workspace', 'pty-result.txt'), 'utf8')).trim(),
        'cclink-windows-pty',
      )
      assert.match(
        await readFile(join(home, 'workspace', 'windows-smoke.md'), 'utf8'),
        /File round trip/,
      )
    }
    for (const name of process.platform === 'darwin'
      ? ['speech.wav', 'playing.png', 'result.json']
      : ['workbench.png', 'browser.png']) {
      await copyFile(join(root, name), join(evidence, name))
    }
    if (process.platform === 'win32')
      await copyFile(join(root, 'window.png'), join(evidence, 'window.png')).catch(() => {})
    return result
  } finally {
    clearTimeout(timer)
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'close')
      child.kill('SIGKILL')
      await stopped
    }
    await log?.close()
    for (const name of ['application.log', 'failed.png']) {
      await copyFile(join(root, name), join(evidence, name)).catch(() => {})
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}
