import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

// The launcher detaches both a web supervisor and the host. Only reap this profile.
export async function endSmokeProcesses(root) {
  const processes = () =>
    spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
      .stdout.split('\n')
      .filter(
        (line) =>
          line
            .trim()
            .split(/\s+/)
            .includes(root + '/host') && line.includes('@codexhost/cli'),
      )
      .map((line) => parseInt(line.trim(), 10))
      .filter((pid) => pid > 1 && pid !== process.pid)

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
