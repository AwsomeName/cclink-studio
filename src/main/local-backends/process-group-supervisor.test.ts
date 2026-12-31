import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { ProcessGroupSupervisor } from './process-group-supervisor'
import { fixture } from './fixture.test-support'
it.skipIf(process.platform !== 'darwin').each([false, true])(
  'verifies identity and kills ignoring descendants npm=%s',
  async (npm) => {
    const { root, config, clean } = await fixture()
    const supervisor = new ProcessGroupSupervisor()
    const executable = config.start.executable
    const args = npm ? [join(dirname(executable), 'npm'), 'run', 'start'] : ['server.js']
    try {
      await writeFile(
        root + '/package.json',
        JSON.stringify({ scripts: { start: 'node server.js' } }),
      )
      await writeFile(
        root + '/server.js',
        "process.on('SIGTERM',()=>{});require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},500)']);setInterval(()=>{},500)",
      )
      const ref = await supervisor.start({
        id: config.id,
        runId: randomUUID(),
        cwd: root,
        executable,
        args,
        env: { HOME: root, PATH: dirname(executable) + ':/usr/bin:/bin' },
        stdoutPath: root + '/out',
        stderrPath: root + '/err',
      })
      try {
        await vi.waitFor(
          async () =>
            expect((await supervisor.inspect(ref)).pids.length).toBeGreaterThan(npm ? 2 : 1),
          { timeout: 4000 },
        )
        expect((await supervisor.findLeftovers([ref])).owned).toHaveLength(1)
        expect(
          (await supervisor.findLeftovers([{ ...ref, started: 'stale' }])).unverified,
        ).toHaveLength(1)
        // PID reused by a later process: neither ours to stop nor a leftover to report.
        const reused = { ...ref, started: 'Thu Jan  1 00:00:00 2026' }
        expect(await supervisor.findLeftovers([reused])).toEqual({ owned: [], unverified: [] })
        await supervisor.stop(reused, 200)
        expect((await supervisor.inspect(ref)).alive).toBe(true)
      } finally {
        await supervisor.stop(ref, 200)
      }
      expect((await supervisor.inspect(ref)).alive).toBe(false)
    } finally {
      await clean()
    }
  },
  10000,
)
