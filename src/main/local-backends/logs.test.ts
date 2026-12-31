import { it, expect } from 'vitest'
import {
  appendFile,
  writeFile,
  stat,
  rm,
  mkdir,
  readdir,
  readFile,
  chmod,
  symlink,
} from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { BackendLogs } from './logs'
import { fixture } from './fixture.test-support'
it('redacts synthetic fixture values, rotates files and limits agent output', async () => {
  const { root, config, clean } = await fixture()
  try {
    const logs = new BackendLogs(root)
    config.envFiles = ['test.env.example', 'other.env.example']
    await writeFile(root + '/other.env.example', 'X=another-fixture')
    await writeFile(root + '/test.env.example', 'X=test-only-value')
    for (let i = 0; i < 6; i++) {
      const { stdoutPath, stderrPath } = await logs.create(config, randomUUID())
      await writeFile(
        stdoutPath,
        'password=pass-test token=test-token test-only-value another-fixture\n'.repeat(700),
      )
      await writeFile(stderrPath, i === 5 ? 'x'.repeat(21 * 1024 * 1024) + '\nerr\n' : '')
      await logs.collect(config.id)
      expect((await stat(stderrPath)).size).toBeLessThan(6 * 1024 * 1024)
    }
    const page = await logs.read(config, {})
    expect(page.runs).toHaveLength(5)
    const files = await readdir(root + '/local-backend-logs/' + config.id)
    expect(files.filter((f) => f.endsWith('.redacted.json'))).toHaveLength(5)
    expect(files).toHaveLength(15)
    expect(page.logs).toHaveLength(500)
    expect(JSON.stringify(page)).not.toMatch(/pass-test|test-token|test-only-value|another-fixture/)
    expect((await logs.read(config, {}, true)).logs.length).toBeLessThanOrEqual(200)
  } finally {
    await clean()
  }
})

it('keeps split characters, shows the final partial line and never repeats rotated lines', async () => {
  const { root, config, clean } = await fixture()
  try {
    const logs = new BackendLogs(root)
    config.envFiles = ['.env.example']
    await writeFile(root + '/.env.example', 'A="quoted-fixture" # note')
    const { stdoutPath, stderrPath } = await logs.create(config, randomUUID())
    await writeFile(stderrPath, '')
    const text = Buffer.from('订单完成 quoted-fixture\n')
    await writeFile(stdoutPath, text.subarray(0, 4))
    await logs.collect(config.id)
    await appendFile(stdoutPath, text.subarray(4))
    await logs.collect(config.id)
    const lines = async () => (await logs.read(config, {})).logs.map((l) => l.text)
    expect(await lines()).toEqual(['订单完成 [REDACTED]'])
    await writeFile(stdoutPath, ('y'.repeat(1023) + '\n').repeat(20 * 1024) + 'quoted-fixture\n')
    await logs.collect(config.id)
    await appendFile(stdoutPath, 'after\n')
    await logs.collect(config.id)
    await appendFile(stdoutPath, 'fatal quoted-fixture')
    await logs.collect(config.id, true)
    const all = await lines()
    expect(all.slice(-3)).toEqual(['[REDACTED]', 'after', 'fatal [REDACTED]'])
    expect(all.filter((l) => l.startsWith('y')).length).toBeLessThanOrEqual(256)
  } finally {
    await clean()
  }
})

it('replays only the original redacted lines across runs and environment changes', async () => {
  const { root, config, clean } = await fixture()
  try {
    const logs = new BackendLogs(root)
    const runId = randomUUID()
    config.envFiles = ['fixture.env']
    const env = root + '/fixture.env'
    await writeFile(env, 'X=markerA-demo')
    const { stdoutPath, stderrPath } = await logs.create(config, runId)
    await writeFile(stdoutPath, 'sample markerA-demo\n')
    await writeFile(stderrPath, 'error markerA-demo\n')
    await logs.collect(config.id)
    const live = await logs.read(config, { runId })
    expect(live.logs.map((l) => l.text)).toEqual(['sample [REDACTED]', 'error [REDACTED]'])
    await writeFile(env, 'X=markerB-demo')
    await logs.collect(config.id, true)
    await logs.create(config, randomUUID())
    expect((await logs.read(config, { runId })).logs).toEqual(live.logs)
    await rm(env)
    expect((await new BackendLogs(root).read(config, { runId }, true)).logs).toEqual(live.logs)
    await mkdir(env)
    expect((await new BackendLogs(root).read(config, { runId })).logs).toEqual(live.logs)
    const dir = root + '/local-backend-logs/' + config.id
    for (const name of await readdir(dir)) {
      const path = dir + '/' + name
      if (path === stdoutPath || path === stderrPath) continue
      expect((await stat(path)).mode & 0o777).toBe(0o600)
      expect(await readFile(path, 'utf8')).not.toContain('markerA-demo')
    }
  } finally {
    await clean()
  }
})

it.each(['.env.example', '.env'])(
  'keeps logging when detected %s was deleted before launch',
  async (missing) => {
    const { root, config, clean } = await fixture()
    try {
      config.envFiles = ['.env', '.env.example']
      for (const name of config.envFiles) await writeFile(root + '/' + name, 'X=markerA-demo')
      await rm(root + '/' + missing)
      const logs = new BackendLogs(root)
      const paths = await logs.create(config, randomUUID())
      await writeFile(paths.stdoutPath, 'sample markerA-demo\n')
      await writeFile(paths.stderrPath, 'ordinary output\n')
      await logs.collect(config.id)
      for (const reader of [logs, new BackendLogs(root)]) {
        const page = await reader.read(config, {})
        expect(page.logs.map((l) => l.text)).toEqual(['sample [REDACTED]', 'ordinary output'])
      }
    } finally {
      await clean()
    }
  },
)

it.each(['server/.env', 'server/config/.env'])(
  'identifies a dangling link in %s without disclosing its target',
  async (path) => {
    const { root, config, clean } = await fixture()
    try {
      config.envFiles = ['.env.example', path]
      await mkdir(root + '/server')
      await symlink(
        root + '/missing-target',
        root + '/' + (path === 'server/.env' ? path : 'server/config'),
      )
      const logs = new BackendLogs(root)
      const paths = await logs.create(config, randomUUID())
      await writeFile(paths.stdoutPath, 'sample markerA-demo\n')
      await writeFile(paths.stderrPath, '')
      await logs.collect(config.id)
      for (const reader of [logs, new BackendLogs(root)]) {
        const page = await reader.read(config, {}, true)
        expect(page.logs).toHaveLength(1)
        expect(page.logs[0].text).toContain(path)
        expect(page.logs[0].text).toContain('不可安全展示')
        expect(page.logs[0].text).not.toContain(root)
        expect(page.logs[0].text).not.toMatch(/missing-target|markerA-demo/)
      }
    } finally {
      await clean()
    }
  },
)

it('rejects oversized files and missing targets beyond the project boundary', async () => {
  const { root, config, clean } = await fixture()
  try {
    const project = root + '/project'
    config.project.path = project
    await mkdir(project)
    await symlink(root, project + '/outside')
    await writeFile(project + '/large.env', 'X='.padEnd(262145, 'x'))
    const logs = new BackendLogs(root)
    for (const path of ['large.env', 'outside/.env', 'node_modules/.env']) {
      config.envFiles = [path]
      const runId = randomUUID()
      const paths = await logs.create(config, runId)
      await writeFile(paths.stdoutPath, 'markerA-demo\n')
      await writeFile(paths.stderrPath, '')
      await logs.collect(config.id, true)
      const page = await logs.read(config, { runId })
      expect(page.logs.map((l) => l.text)).toEqual([expect.stringContaining('不可安全展示')])
      expect(page.logs[0].text).toContain(path)
      expect(page.logs[0].text).not.toContain(root)
    }
  } finally {
    await clean()
  }
})

it('withholds both streams when one configured environment file cannot be read at launch', async () => {
  const { root, config, clean } = await fixture()
  try {
    config.envFiles = ['good.env', 'bad.env']
    await writeFile(root + '/good.env', 'X=markerB-demo')
    await mkdir(root + '/bad.env')
    const logs = new BackendLogs(root)
    const { stdoutPath, stderrPath } = await logs.create(config, randomUUID())
    await writeFile(stdoutPath, 'sample markerA-demo\n')
    await writeFile(stderrPath, 'error markerA-demo\n')
    await logs.collect(config.id)
    for (const reader of [logs, new BackendLogs(root)]) {
      for (const stream of ['out', 'err']) {
        const page = await reader.read(config, { stream })
        expect(JSON.stringify(page)).not.toContain('markerA-demo')
        expect(JSON.stringify(page.logs)).toContain('不可安全展示')
        expect(page.logs[0].text).toContain('bad.env')
      }
    }
  } finally {
    await clean()
  }
})

it.skipIf(!process.getuid?.())(
  'distinguishes EACCES from a readable empty environment',
  async () => {
    const { root, config, clean } = await fixture()
    try {
      const logs = new BackendLogs(root)
      config.envFiles = ['fixture.env']
      const env = root + '/fixture.env'
      await writeFile(env, 'X=markerA-demo')
      const runId = randomUUID()
      const first = await logs.create(config, runId)
      await writeFile(first.stdoutPath, 'original markerA-demo\n')
      await writeFile(first.stderrPath, '')
      await logs.collect(config.id, true)
      await chmod(env, 0)
      await expect(readFile(env)).rejects.toMatchObject({ code: 'EACCES' })
      const history = await new BackendLogs(root).read(config, { runId })
      expect(history.logs.map((l) => l.text)).toEqual(['original [REDACTED]'])
      const nextId = randomUUID()
      const next = await logs.create(config, nextId)
      await writeFile(next.stdoutPath, 'new markerA-demo\n')
      await writeFile(next.stderrPath, '')
      await chmod(env, 0o600)
      await writeFile(env, '')
      await logs.collect(config.id)
      const page = await logs.read(config, { runId: nextId })
      expect(page.logs.map((l) => l.text)).toEqual([expect.stringContaining('不可安全展示')])
      expect(page.logs[0].text).toContain('fixture.env')
      expect(page.logs[0].text).not.toContain(root)
      expect(page.logs[0].text).not.toContain('markerA-demo')
      await logs.collect(config.id, true)
      const replay = await new BackendLogs(root).read(config, { runId: nextId }, true)
      expect(replay.logs).toEqual(page.logs)
      const emptyId = randomUUID()
      const empty = await logs.create(config, emptyId)
      await writeFile(empty.stdoutPath, 'ordinary output\n')
      await writeFile(empty.stderrPath, '')
      await logs.collect(config.id, true)
      const readable = await logs.read(config, { runId: emptyId })
      expect(readable.logs.map((l) => l.text)).toEqual(['ordinary output'])
    } finally {
      await clean()
    }
  },
)

it('never replays legacy raw files or an uncollected crash tail, even under a query', async () => {
  const { root, config, clean } = await fixture()
  try {
    const logs = new BackendLogs(root)
    const { stdoutPath, stderrPath } = await logs.create(config, randomUUID())
    const restarted = new BackendLogs(root)
    await writeFile(stdoutPath, 'marker-legacy\n')
    await writeFile(stderrPath, '')
    const legacy = await restarted.read(config, {})
    expect(JSON.stringify(legacy.logs)).not.toContain('marker-legacy')
    expect(JSON.stringify(legacy.logs)).toContain('不可安全展示')
    await writeFile(stdoutPath, 'processed\n')
    await logs.collect(config.id)
    await appendFile(stderrPath, 'marker-tail\npartial')
    const page = await restarted.read(config, {})
    expect(page.logs[0].text).toBe('processed')
    expect(JSON.stringify(page.logs)).not.toContain('marker-tail')
    expect(JSON.stringify(page.logs)).toContain('不可安全展示')
    const filtered = await restarted.read(
      config,
      { stream: 'err', query: 'marker-tail', lines: 1 },
      true,
    )
    expect(JSON.stringify(filtered.logs)).toContain('不可安全展示')
    expect((await restarted.read(config, { stream: 'out' })).logs).toHaveLength(1)
  } finally {
    await clean()
  }
})

it('keeps the last committed snapshot on write failure and rejects damaged or mismatched copies', async () => {
  const { root, config, clean } = await fixture()
  try {
    const logs = new BackendLogs(root)
    const { stdoutPath, stderrPath } = await logs.create(config, randomUUID())
    const path = stdoutPath.replace(/\.out\.log$/, '.redacted.json')
    await writeFile(stdoutPath, 'first\n')
    await writeFile(stderrPath, '')
    await logs.collect(config.id)
    await mkdir(path + '.tmp')
    await appendFile(stdoutPath, 'next\n')
    await logs.collect(config.id)
    const restarted = new BackendLogs(root)
    const history = async () => (await restarted.read(config, {})).logs.map((l) => l.text)
    expect(await history()).toEqual(['first', expect.stringContaining('不可安全展示')])
    await rm(path + '.tmp', { recursive: true })
    await logs.collect(config.id)
    expect(await history()).toEqual(['first', 'next'])
    const saved = await readFile(path, 'utf8')
    for (const invalid of [
      saved.slice(0, -1),
      JSON.stringify({ ...JSON.parse(saved), run: randomUUID() }),
    ]) {
      await writeFile(path, invalid)
      expect(await history()).toEqual([expect.stringContaining('不可安全展示')])
    }
  } finally {
    await clean()
  }
})

it('drops an oversized line split across collections and warns on a truncated raw file', async () => {
  const { root, config, clean } = await fixture()
  try {
    const logs = new BackendLogs(root)
    config.envFiles = ['fixture.env']
    await writeFile(root + '/fixture.env', 'X=markerA-demo')
    const { stdoutPath, stderrPath } = await logs.create(config, randomUUID())
    await writeFile(stdoutPath, 'x'.repeat(262144 - 7) + 'markerA')
    await writeFile(stderrPath, '')
    await logs.collect(config.id)
    expect((await logs.read(config, {})).logs).toEqual([])
    await appendFile(stdoutPath, '-demo\nsafe markerA-demo\n')
    await logs.collect(config.id)
    await writeFile(stdoutPath, 'markerA-demo')
    const restarted = new BackendLogs(root)
    expect((await restarted.read(config, {})).logs.map((l) => l.text)).toEqual([
      'safe [REDACTED]',
      expect.stringContaining('不可安全展示'),
    ])
    await logs.collect(config.id, true)
    expect((await restarted.read(config, {})).logs.map((l) => l.text)).toEqual([
      'safe [REDACTED]',
      '[REDACTED]',
    ])
  } finally {
    await clean()
  }
})
