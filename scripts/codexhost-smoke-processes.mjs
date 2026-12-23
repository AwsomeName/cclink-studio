import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readFile, realpath } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export async function startSmokeHost(root, { env = process.env, cwd } = {}) {
  const data = join(root, 'host')
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = String(socket.address().port)
  await new Promise((resolve) => socket.close(resolve))
  const origin = 'http://127.0.0.1:' + port
  // Plain "web" also starts a detached macOS menu bar app for each new profile.
  const launcher = spawn(
    'codexhost',
    ['web', '--background', '--data', data, '--host', '127.0.0.1', '--port', port],
    { cwd, env: { ...env, CODEXHOST_DATA_DIR: data }, stdio: 'ignore', timeout: 30000 },
  )
  const [code, signal] = await once(launcher, 'close')
  assert.equal(code, 0, 'CodexHost launch failed: ' + (signal ?? code))
  for (let i = 0; i < 100; i++) {
    try {
      const { token } = JSON.parse(await readFile(join(data, 'web/auth.json'), 'utf8'))
      if (token) {
        await fetch(origin, { signal: AbortSignal.timeout(500) })
        return { origin, token }
      }
    } catch {
      // Wait for the isolated service to publish its endpoint.
    }
    await sleep(200)
  }
  throw Error('Isolated CodexHost not ready')
}

// Tray argv has no data directory. Only its open lock proves ownership, even
// when the temporary directory is under the macOS /var -> /private/var alias.
function ownedTrays(candidates, data) {
  if (!candidates.length) return []
  const result = spawnSync('lsof', ['-nP', '-p', candidates.join(','), '-Fn'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status === 1 && !result.stderr && !result.stdout) return [] // Already exited.
  assert.equal(result.status, 0, 'Could not verify CodexHost tray locks: ' + result.stderr)
  const pids = []
  let pid
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    if (line === 'n' + join(data, 'desktop-shell-instance.lock') && candidates.includes(pid))
      pids.push(pid)
  }
  return pids
}

// The launcher detaches both a web supervisor and the host. Only reap this profile.
export async function endSmokeProcesses(root) {
  const data = join(root, 'host')
  const canonical = join(await realpath(root), 'host')
  const processes = () => {
    const rows = execFileSync('ps', ['-axo', 'pid=,command='], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
    const trays = []
    const services = []
    for (const row of rows.split('\n')) {
      const pid = parseInt(row.trim(), 10)
      if (!(pid > 1) || pid === process.pid) continue
      if (
        process.platform === 'darwin' &&
        row.endsWith('/CodexHost.app/Contents/MacOS/CodexHost --tray')
      )
        trays.push(pid)
      else if (
        row.includes('@codexhost/cli') &&
        [data, canonical].some((path) =>
          ['--data', '--ch-data'].some((flag) =>
            (row + ' ').includes(' ' + flag + ' ' + path + ' '),
          ),
        )
      )
        services.push(pid)
    }
    return [...ownedTrays(trays, canonical), ...services]
  }

  for (let i = 0; i < 30; i++) {
    const live = processes()
    if (!live.length) return
    if (i % 5 === 0)
      for (const pid of live) {
        try {
          process.kill(pid, i >= 20 ? 'SIGKILL' : 'SIGTERM')
        } catch (e) {
          if (e.code !== 'ESRCH') throw e
        }
      }
    await sleep(250)
  }
  assert.deepEqual(processes(), [])
}
