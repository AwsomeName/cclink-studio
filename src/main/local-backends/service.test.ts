import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { it, expect, vi } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { fixture } from './fixture.test-support'
import { LocalBackendService } from './service'
import type { LocalInput } from '../../shared/ipc/local-backends'
import { backendDraft } from '../../shared/local-backends'
import { ProcessGroupSupervisor } from './process-group-supervisor'
const test = it.skipIf(process.platform !== 'darwin')
async function setup() {
  const { root, scope, config, clean } = await fixture()
  let changed: (e: { opened: string[]; closed: string[] }) => void = () => {}
  const supervisor = new ProcessGroupSupervisor()
  const service = new LocalBackendService(
    root,
    {
      listOpenLocalProjects: () => [],
      hostingIdentity: async () => config.project.id,
      isLocalProjectOpen: () => true,
      onLocalProjectsChanged(fn) {
        changed = fn
        return () => {}
      },
    },
    () => true,
    () => null,
    vi.fn(),
    supervisor,
  )
  service.start()
  async function request(input: LocalInput) {
    const r = await service.workspace(scope, input, true)
    if (!r.ok) throw Error(r.code + ' ' + r.error)
    return r.value.items
  }
  const draft = backendDraft.strip().parse(config)
  return {
    root,
    service,
    request,
    draft,
    scope,
    supervisor,
    opened: () => changed({ opened: [root], closed: [] }),
    close: () => changed({ opened: [], closed: [root] }),
    async dispose() {
      await service.stop()
      await clean()
    },
  }
}
test('queues automatic startup, respects manual stops and rejects launches during quit', async () => {
  const f = await setup()
  try {
    await writeFile(f.root + '/server.js', 'setInterval(()=>{},1000)')
    const list = () => f.request({ action: 'list' })
    for (let n = 0; n < 3; n++)
      await f.request({ action: 'configure', draft: { ...f.draft, autoStart: true } })
    expect((await list()).every((i) => i.state === 'stopped')).toBe(true)
    f.opened()
    await vi.waitFor(async () =>
      expect((await list()).filter((i) => i.state === 'queued').length).toBeGreaterThan(0),
    )
    await vi.waitFor(
      async () => expect((await list()).filter((i) => i.state === 'running')).toHaveLength(3),
      { timeout: 6000 },
    )
    const [item] = await list()
    await f.request({ action: 'stop', id: item.id })
    f.opened()
    expect((await list())[0].state).toBe('stopped')
    f.close()
    await vi.waitFor(
      async () => expect((await list()).every((i) => i.state === 'stopped')).toBe(true),
      { timeout: 4000 },
    )
    const done = f.service.stop()
    await expect(f.request({ action: 'start', id: item.id })).rejects.toThrow('closing')
    await done
  } finally {
    await f.dispose()
  }
}, 15000)
test('stops after three crashes and leaves a clean exit stopped', async () => {
  const f = await setup()
  try {
    await writeFile(f.root + '/server.js', "console.error('token=test-secret');process.exitCode=1")
    const [{ id }] = await f.request({ action: 'configure', draft: f.draft })
    await f.request({ action: 'start', id })
    const status = async () => (await f.request({ action: 'list' }))[0]
    await vi.waitFor(
      async () => expect(await status()).toMatchObject({ state: 'failed', crashes: 3 }),
      { timeout: 9500 },
    )
    const logs = await f.service.workspace(f.scope, { action: 'logs', id }, true)
    expect(JSON.stringify(logs)).toContain('REDACTED')
    expect(JSON.stringify(logs)).not.toContain('test-secret')
    await writeFile(f.root + '/server.js', 'process.exitCode=0')
    await f.request({ action: 'start', id })
    await vi.waitFor(async () => expect((await status()).reason).toContain('自行退出'), {
      timeout: 3000,
    })
  } finally {
    await f.dispose()
  }
}, 15000)
test('blocks changed scripts until the new fingerprint is supplied', async () => {
  const f = await setup()
  try {
    const pkg = (cmd: string) =>
      writeFile(f.root + '/package.json', JSON.stringify({ scripts: { start: cmd } }))
    await pkg('node server.js')
    await writeFile(f.root + '/server.js', 'setInterval(()=>{},1000)')
    const [{ id }] = await f.request({
      action: 'configure',
      draft: { ...f.draft, start: { ...f.draft.start, script: { name: 'start', manager: 'npm' } } },
    })
    expect((await f.request({ action: 'start', id }))[0].pid).toBeTruthy()
    await f.request({ action: 'stop', id })
    await pkg('node server.js --new')
    const r = await f.service.workspace(f.scope, { action: 'start', id })
    expect(r).toMatchObject({ ok: false, code: 'COMMAND_CHANGED' })
    if (!r.ok)
      expect(
        (await f.request({ action: 'start', id, acceptFingerprint: r.fingerprint }))[0].pid,
      ).toBeTruthy()
  } finally {
    await f.dispose()
  }
})

test('a reopen during shutdown waits for the old group, while another blocked service stays isolated', async () => {
  const f = await setup()
  try {
    await writeFile(f.root + '/server.js', 'setInterval(()=>{},1000)')
    const [{ id }] = await f.request({
      action: 'configure',
      draft: { ...f.draft, autoStart: true },
    })
    await f.request({
      action: 'configure',
      draft: {
        ...f.draft,
        autoStart: true,
        start: { ...f.draft.start, executable: '/missing/node' },
      },
    })
    const list = () => f.request({ action: 'list' })
    f.opened()
    await vi.waitFor(
      async () => {
        expect(await list()).toMatchObject([
          { state: 'running', reason: expect.stringContaining('未配置端口') },
          { state: 'blocked', code: 'RUNTIME_MISSING' },
        ])
      },
      { timeout: 6000 },
    )
    const pid = (await list())[0].pid
    f.close()
    f.opened()
    await vi.waitFor(
      async () => {
        const [i] = await list()
        expect(i).toMatchObject({ id, state: 'running' })
        expect(i.pid).not.toBe(pid)
      },
      { timeout: 6000 },
    )
  } finally {
    await f.dispose()
  }
}, 16000)

test('reports three consecutive failed probes and recovers without replacing the process', async () => {
  const f = await setup()
  const server = createServer()
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = (server.address() as AddressInfo).port
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await writeFile(
      f.root + '/server.js',
      `
      const fs=require('node:fs')
      require('node:http').createServer((q,r)=>{
        const count=Number(fs.readFileSync('probes','utf8'))
        fs.writeFileSync('probes',String(count+1))
        r.writeHead(count>=1&&count<=3?503:200)
        r.end()
      }).listen(${port},'127.0.0.1')
    `,
    )
    await writeFile(f.root + '/probes', '0')
    const [{ id }] = await f.request({
      action: 'configure',
      draft: { ...f.draft, port, health: { path: '/health' } },
    })
    const [{ pid }] = await f.request({ action: 'start', id })
    const status = async () => (await f.request({ action: 'list' }))[0]
    const check = async (state: string, healthStatus: number, timeout: number) =>
      vi.waitFor(
        async () => {
          expect(await status()).toMatchObject({ state, pid, healthStatus })
        },
        { timeout, interval: 100 },
      )
    await check('running', 200, 5000)
    await check('running', 503, 6000)
    await check('unhealthy', 503, 11000)
    expect(await readFile(f.root + '/probes', 'utf8')).toBe('4')
    await check('running', 200, 6000)
  } finally {
    if (server.listening) server.close()
    await f.dispose()
  }
}, 32000)

test('a detached process keeping the port cannot wedge a finished service', async () => {
  const f = await setup()
  const probe = createServer().listen(0, '127.0.0.1')
  let squatter = 0
  try {
    await once(probe, 'listening')
    const port = (probe.address() as AddressInfo).port
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    await writeFile(
      f.root + '/server.js',
      `const c=require('node:child_process').spawn(process.execPath,['-e','require("node:net").createServer().listen(${port},"127.0.0.1")'],{detached:true,stdio:'ignore'})
      require('node:fs').writeFileSync('squatter',String(c.pid));c.unref();setTimeout(()=>process.exit(0),800)`,
    )
    const [{ id }] = await f.request({ action: 'configure', draft: { ...f.draft, port } })
    await f.request({ action: 'start', id })
    await vi.waitFor(
      async () =>
        expect((await f.request({ action: 'list' }))[0]).toMatchObject({
          state: 'stopped',
          reason: expect.stringContaining('自行退出'),
        }),
      { timeout: 6000 },
    )
    squatter = Number(await readFile(f.root + '/squatter', 'utf8'))
    await expect(f.request({ action: 'start', id })).rejects.toThrow('PORT_BUSY')
    process.kill(squatter, 0)
    expect(await f.request({ action: 'remove', id })).toEqual([])
  } finally {
    if (squatter) process.kill(squatter, 'SIGKILL')
    await f.dispose()
  }
}, 15000)
test('restart keeps the old process until the command is confirmed and survives switching away', async () => {
  const f = await setup()
  try {
    const pkg = (cmd: string) =>
      writeFile(f.root + '/package.json', JSON.stringify({ scripts: { start: cmd } }))
    await pkg('node server.js')
    await writeFile(
      f.root + '/server.js',
      "process.on('SIGTERM',()=>setTimeout(()=>process.exit(),500));setInterval(()=>{},1000)",
    )
    const [{ id }] = await f.request({
      action: 'configure',
      draft: { ...f.draft, start: { ...f.draft.start, script: { name: 'start', manager: 'npm' } } },
    })
    const [{ pid }] = await f.request({ action: 'start', id })
    await pkg('node server.js --new')
    const r = await f.service.workspace(f.scope, { action: 'restart', id })
    expect(r).toMatchObject({ ok: false, code: 'COMMAND_CHANGED' })
    expect((await f.request({ action: 'list' }))[0].pid).toBe(pid)
    if (r.ok) return
    let foreground = true
    const restarting = f.service.workspace(
      { ...f.scope, current: () => foreground },
      { action: 'restart', id, acceptFingerprint: r.fingerprint },
    )
    await vi.waitFor(async () =>
      expect((await f.request({ action: 'list' }))[0].state).toBe('stopping'),
    )
    foreground = false
    await restarting
    const [item] = await f.request({ action: 'list' })
    expect(item.pid).toBeTruthy()
    expect(item.pid).not.toBe(pid)
  } finally {
    await f.dispose()
  }
}, 15000)
test('rechecks an unverified leftover instead of blocking until Studio restarts', async () => {
  const f = await setup()
  try {
    await writeFile(f.root + '/server.js', 'setInterval(()=>{},1000)')
    const [{ id }] = await f.request({ action: 'configure', draft: f.draft })
    const [{ pid }] = await f.request({ action: 'start', id })
    const next = new LocalBackendService(
      f.root,
      {
        listOpenLocalProjects: () => [],
        hostingIdentity: async () => 'demo',
        isLocalProjectOpen: () => true,
        onLocalProjectsChanged: () => () => {},
      },
      () => true,
      () => null,
      vi.fn(),
      f.supervisor,
    )
    const check = vi.spyOn(f.supervisor, 'findLeftovers')
    check.mockImplementation(async (records) => ({ owned: [], unverified: records }))
    next.start()
    const start = () => next.workspace(f.scope, { action: 'start', id })
    expect(await start()).toMatchObject({ ok: false, code: 'LEFTOVER_UNVERIFIED' })
    process.kill(pid!, 0)
    await f.request({ action: 'stop', id })
    check.mockRestore()
    expect(await start()).toMatchObject({ ok: true })
    await next.stop()
  } finally {
    await f.dispose()
  }
}, 15000)
