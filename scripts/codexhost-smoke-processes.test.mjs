// Run on a Mac with the CodexHost CLI installed. No model calls or personal profiles.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { endSmokeProcesses, startSmokeHost } from './codexhost-smoke-processes.mjs'

test(
  'background smoke hosts have no tray and stop independently',
  {
    skip: process.platform !== 'darwin',
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'studio-host-lifecycle-'))
    console.log('Isolated smoke:', root)
    const profiles = []
    t.after(async () => {
      const results = await Promise.allSettled(profiles.map(endSmokeProcesses))
      for (const result of results) if (result.status === 'rejected') throw result.reason
      await rm(root, { recursive: true, force: true })
      await assert.rejects(stat(root), { code: 'ENOENT' })
    })

    async function launch(name) {
      const home = join(root, name)
      await mkdir(join(home, 'host'), { recursive: true })
      profiles.push(home)
      const env = {
        HOME: home,
        CODEX_HOME: join(home, '.codex'),
        PATH: [dirname(process.execPath), process.env.PATH].join(':'),
        TMPDIR: root,
      }
      return (await startSmokeHost(home, { env, cwd: home })).origin
    }

    const a = await launch('first')
    const b = await launch('second')
    for (const home of profiles) {
      await assert.rejects(stat(join(home, 'host/desktop-shell-instance.json')), { code: 'ENOENT' })
      await assert.rejects(stat(join(home, 'host/desktop-shell-ready.json')), { code: 'ENOENT' })
    }
    const connect = (origin) => fetch(origin, { signal: AbortSignal.timeout(2000) })
    const refused = (error) => error.cause?.code === 'ECONNREFUSED'
    await endSmokeProcesses(profiles[0])
    await assert.rejects(connect(a), refused)
    await connect(b)
    await endSmokeProcesses(profiles[1])
    await assert.rejects(connect(b), refused)
  },
)
