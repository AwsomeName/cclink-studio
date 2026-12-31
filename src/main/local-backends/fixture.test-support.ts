import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { LocalBackendConfig } from '../../shared/local-backends'
export async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-backend-')))
  const config: LocalBackendConfig = {
    id: randomUUID(),
    name: 'demo',
    project: { id: 'demo', path: root },
    environment: 'staging',
    runtime: 'node',
    revision: 1,
    runMode: 'project',
    autoStart: false,
    start: { executable: await realpath(process.execPath), cwd: '.', args: ['server.js'], env: {} },
    envFiles: [],
    dataDirs: [],
    open: { mode: 'isolated', path: '/' },
  }
  const scope = {
    root,
    directory: root,
    generation: 1,
    current: () => true,
    checkOrigin: async () => {},
  }
  return { root, scope, config, clean: () => rm(root, { recursive: true, force: true }) }
}
