import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readHubOverview } from './project-hub'
import { WorkspaceStateService } from './workspace-state-service'
const home = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => home.path } }))
vi.mock('./project-hub-cli', async () => {
  const { HubReadError } = await import('./project-hub-github')
  return {
    readGithubCliBoard: async () => {
      throw new HubReadError('GitHub CLI 未登录')
    },
  }
})
const projects = [
  { id: 'app', repo: 'demo/app', state: 'existing', scope: '客户端' },
  { id: 'cloud', repo: null, state: 'unlinked', scope: '服务端' },
]
let root: string
beforeEach(async () => {
  home.path = await realpath(await mkdtemp(join(tmpdir(), 'hub-test-')))
  root = join(home.path, 'hub')
  await mkdir(join(root, 'projects'), { recursive: true })
  await writeFile(join(root, 'projects', 'registry.json'), JSON.stringify({ projects }))
})
afterEach(async () => {
  await rm(home.path, { recursive: true, force: true, maxRetries: 3 })
})
it('remembers only a valid choice across restarts without activating or registering a writable workspace', async () => {
  const service = new WorkspaceStateService()
  await service.loadState()
  expect(await service.hubOverview()).toBeNull()
  const original = service.listLocalWorkspaces()
  expect((await service.hubOverview(root))?.projects).toEqual(projects)
  await expect(service.hubOverview(home.path)).rejects.toThrow('registry.json')
  await service.flush()
  const second = new WorkspaceStateService()
  await second.loadState()
  expect((await second.hubOverview())?.directory).toBe(root)
  expect(second.listLocalWorkspaces()).toEqual(original)
  expect(await readdir(root)).toEqual(['projects'])
  await second.flush()
})
it('keeps readable changes when a file is malformed, oversized or linked outside', async () => {
  const dir = join(root, 'changes')
  await mkdir(dir)
  const change = {
    id: 'CHG-20261201-001',
    status: 'agreed',
    goal: '支持时区',
    projects: ['cloud', 'app'],
    owner: 'cloud',
    evidence: { cloud: 'demo' },
    contracts: [],
    acceptance: '跨日导出',
    order: '先服务端',
    rollback: '保留旧版',
    result: '',
  }
  await writeFile(join(dir, change.id + '.json'), JSON.stringify(change))
  await writeFile(join(dir, 'CHG-20261201-002.json'), '{')
  await writeFile(join(dir, 'CHG-20261201-003.json'), ' '.repeat(524289))
  await writeFile(join(home.path, 'outside'), JSON.stringify({ ...change, id: 'CHG-20261201-004' }))
  await symlink(join(home.path, 'outside'), join(dir, 'CHG-20261201-004.json'))
  const data = await readHubOverview(root)
  expect(data.changes).toEqual([change])
  expect(data.issues).toHaveLength(3)
})
it('refuses links in the registry path and duplicate IDs', async () => {
  await writeFile(
    join(root, 'projects', 'registry.json'),
    JSON.stringify({ projects: [...projects, ...projects] }),
  )
  await expect(readHubOverview(root)).rejects.toThrow('重复')
  const other = join(home.path, 'other')
  await mkdir(other)
  await symlink(join(root, 'projects'), join(other, 'projects'), 'dir')
  await expect(readHubOverview(other)).rejects.toThrow('目录不可用')
})

it('keeps Hub documents but drops machine overrides and individual histories from v2 caches', async () => {
  const { readHubCache } = await import('./project-hub-cache')
  const repository = 'demo/hub'
  const history = { repo: 'demo/app', checkedAt: 1, branch: 'main', commits: [] }
  const legacy = {
    ...(await readHubOverview(root)),
    directory: '',
    repository,
    readerVersion: 2,
    revision: 'a'.repeat(40),
    documents: { 'projects/app/README.md': 'Hub description' },
    catalog: { repository, cards: [{ id: 'app', name: 'Local name' }] },
    histories: { app: history },
    hubHistory: history,
  }
  await writeFile(join(home.path, 'project-board-cache.json'), JSON.stringify(legacy))
  const cached = await readHubCache(home.path, repository)
  expect(cached?.documents).toEqual(legacy.documents)
  expect(cached?.catalog).toBeUndefined()
  expect(cached?.hubHistory).toBeUndefined()
  expect(cached).not.toHaveProperty('histories')
})

it('restores a scoped offline cache on restart and keeps the original binding after an invalid switch', async () => {
  const { writeHubCache } = await import('./project-hub-cache')
  const profile = { repository: 'demo/hub', cards: [] }
  await writeFile(join(home.path, 'project-board.json'), JSON.stringify(profile))
  const cached = {
    ...(await readHubOverview(root)),
    directory: '',
    repository: 'demo/hub',
    revision: 'a'.repeat(40),
  }
  await writeHubCache(home.path, cached)
  const service = new WorkspaceStateService()
  await service.loadState()
  expect(await service.requestHub('read')).toMatchObject({ offline: true, readAt: cached.readAt })
  const stale = await service.requestHub('sync')
  expect(stale?.issues[0]).toMatch(/GitHub CLI/)
  expect(stale?.readAt).toEqual(cached.readAt)
  expect(await service.requestHub('refresh')).toEqual(stale)
  await expect(service.requestHub({ connect: 'demo/other' })).rejects.toThrow('GitHub CLI')
  expect((await service.requestHub('read'))?.repository).toBe('demo/hub')
  await service.requestHub('choose', root)
  await expect(service.requestHub('sync')).rejects.toThrow('本机目录')
  expect((await service.requestHub('refresh'))?.directory).toBe(root)
  service.stopHubReads()
  await expect(service.requestHub('read')).rejects.toThrow('关闭')
  await service.flush()
})

it('refreshes only from the bound cache, without auth or a fallback network read', async () => {
  const { writeHubCache } = await import('./project-hub-cache')
  const repository = 'demo/hub'
  await writeFile(join(home.path, 'project-board.json'), JSON.stringify({ repository }))
  const token = vi.fn(() => null)
  const service = new WorkspaceStateService(token)
  await service.loadState()
  const cached = {
    ...(await readHubOverview(root)),
    directory: '',
    repository,
    revision: 'a'.repeat(40),
  }
  const refresh = () => service.requestHub('refresh')
  await expect(refresh()).rejects.toThrow('同步')
  await writeFile(join(home.path, 'project-board-cache.json'), '{')
  await expect(refresh()).rejects.toThrow('同步')
  await writeHubCache(home.path, { ...cached, repository: 'demo/other' })
  await expect(refresh()).rejects.toThrow('同步')
  await writeHubCache(home.path, cached)
  await service.requestHub('read')
  await writeHubCache(home.path, { ...cached, documents: { 'README.md': '本机快照' } })
  expect(await refresh()).toMatchObject({
    readAt: cached.readAt,
    revision: cached.revision,
    documents: { 'README.md': '本机快照' },
  })
  expect(token).not.toHaveBeenCalled()
  await writeHubCache(home.path, { ...cached, readAt: cached.readAt - 1 })
  await expect(refresh()).rejects.toThrow('版本不一致')
  await expect(service.requestHub('sync')).rejects.toThrow('GitHub CLI')
  await expect(service.requestHub('sync')).rejects.toThrow('GitHub CLI')
  await writeHubCache(home.path, cached)
  const restored = await refresh()
  expect(restored).toMatchObject({
    offline: true,
    readAt: cached.readAt,
    revision: cached.revision,
  })
  expect(restored?.issues.filter((issue) => issue.includes('GitHub CLI'))).toHaveLength(1)
  await service.flush()
})

it('loads a referenced report and profile before optional documents using the shared budget', async () => {
  const { loadHubText } = await import('./project-hub')
  const report = 'knowledge/a/evidence.md'
  const status = 'projects/app/status.json'
  const readme = 'projects/app/README.md'
  const files = [
    ...Array.from({ length: 501 }, (_, i) => 'reports/optional/' + i + '.md'),
    status,
    readme,
    report,
    'projects/registry.json',
  ].map((path) => ({ path, size: 200 }))
  const texts = new Map<string, string>(),
    issues: string[] = []
  await loadHubText(files, issues, texts, async (batch) => {
    for (const f of batch)
      texts.set(
        f.path,
        f.path === status
          ? JSON.stringify({ tests: [{ evidence: [report, '../../x.md'] }] })
          : 'text',
      )
  })
  expect([...texts.keys()].slice(0, 4)).toEqual(['projects/registry.json', status, readme, report])
  expect(texts.size).toBe(505)
  expect(issues).toEqual([])
})

it('rejects cached history from a different branch or revision before displaying it offline', async () => {
  const { readHubCache, writeHubCache } = await import('./project-hub-cache')
  const repository = 'demo/hub'
  const revision = 'b'.repeat(40)
  const board = { ...(await readHubOverview(root)), directory: '', repository, revision }
  async function cached(branch: string, sha: string) {
    await writeHubCache(home.path, {
      ...board,
      hubHistory: {
        repo: repository,
        branch,
        checkedAt: 1,
        commits: [{ sha, date: '2026-03-01T00:00:00Z', title: '更新档案' }],
      },
    })
    return readHubCache(home.path, repository)
  }
  expect(await cached('draft', revision)).toBeUndefined()
  expect(await cached('main', 'c'.repeat(40))).toBeUndefined()
  expect((await cached('main', revision))?.revision).toBe(revision)
})

it('only previews listed raster images from the selected source, refusing links and stale snapshots', async () => {
  const service = new WorkspaceStateService()
  await service.loadState()
  const dir = join(root, 'knowledge')
  await mkdir(dir)
  const path = 'knowledge/chart.png'
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  await writeFile(join(root, path), png)
  await writeFile(join(dir, 'fake.png'), '<svg/>')
  const full = Buffer.alloc(8 * 1024 * 1024)
  png.copy(full)
  await writeFile(join(dir, 'full.png'), full)
  await writeFile(join(dir, 'large.jpg'), Buffer.concat([full, Buffer.alloc(1)]))
  await symlink(join(root, path), join(dir, 'link.png'))
  const data = await service.requestHub('choose', root)
  const readAt = data!.readAt
  expect(await service.hubImage({ path, readAt })).toBe(
    'data:image/png;base64,' + png.toString('base64'),
  )
  expect((await service.hubImage({ path: 'knowledge/full.png', readAt }))?.length).toBe(
    'data:image/png;base64,'.length + full.toString('base64').length,
  )
  expect(await service.hubImage({ path, readAt: readAt - 1 })).toBeNull()
  await writeFile(join(dir, 'later.png'), png)
  for (const name of ['fake.png', 'large.jpg', 'link.png', 'later.png', '../chart.png']) {
    expect(await service.hubImage({ path: 'knowledge/' + name, readAt })).toBeNull()
  }
  service.stopHubReads()
  expect(await service.hubImage({ path, readAt })).toBeNull()
  await service.flush()
})

it('binds the evidence list to exact project bytes and identity', async () => {
  const { createHash } = await import('node:crypto')
  const dir = join(root, 'projects', 'app')
  await mkdir(dir)
  const body = '# Home\n'
  const receipt = {
    project: 'app',
    repo: 'demo/app',
    reportedAt: new Date().toISOString(),
    revision: null,
    sha256: createHash('sha256').update(body).digest('hex'),
    evidence: ['docs/guide.md'],
  }
  await writeFile(join(dir, 'STUDIO_HOME.md'), body)
  await writeFile(join(dir, 'STUDIO_HOME.receipt.json'), JSON.stringify(receipt))
  expect((await readHubOverview(root)).homeReceipts?.app).toEqual(receipt)
  await writeFile(join(dir, 'STUDIO_HOME.md'), body + 'changed')
  const invalid = await readHubOverview(root)
  expect(invalid.homeReceipts?.app).toBeUndefined()
  expect(invalid.issues.join(' ')).toContain('回执')
})

it('keeps core profiles alongside 100 days from ten projects and opens history on demand', async () => {
  const today = new Date()
  today.setHours(12)
  for (let i = 0; i < 10; i++) {
    const dir = join(root, 'reports', 'p' + i)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'latest.json'), '{}')
    for (let j = 0; j < 100; j++)
      await writeFile(
        join(dir, new Date(+today - j * 86400000).toLocaleDateString('sv-SE') + '.md'),
        'history',
      )
  }
  const service = new WorkspaceStateService()
  await service.loadState()
  const board = (await service.requestHub('choose', root))!
  expect(Object.keys(board.documents)).toHaveLength(81)
  expect(board.files).toHaveLength(1011)
  expect(board.documents['projects/registry.json']).toBeTruthy()
  const path = board.files.find((f) => !board.documents[f])!
  expect(await service.hubDocument({ path, readAt: board.readAt })).toBe('history')
  expect(await service.hubDocument({ path, readAt: 1 })).toBeNull()
  await service.flush()
})

it('reads a large historical image only from the blob pinned at the selected revision', async () => {
  const { readHubImage } = await import('./project-hub-image')
  const source = { readAt: 1, directory: '', repository: 'demo/hub', revision: 'a'.repeat(40) }
  const path = 'reports/app/assets/2026-12/chart.png'
  const png = Buffer.alloc(1024 * 1024 + 1)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(png)
  const sha = 'b'.repeat(40)
  const metadata = { type: 'file', path, sha, size: png.length, encoding: 'none', content: '' }
  const blob = { sha, size: png.length, encoding: 'base64', content: png.toString('base64') }
  const transport = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(Response.json(blob))
    .mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(Response.json({ ...blob, sha: 'c'.repeat(40) }))
    .mockRejectedValue(Error('unexpected request'))
  try {
    const read = () => readHubImage(source, path, 'fixture', new AbortController().signal)
    expect((await read())?.startsWith('data:image/png;base64,')).toBe(true)
    expect(transport.mock.calls.map(([url]) => url)).toEqual([
      'https://api.github.com/repos/demo/hub/contents/' + path + '?ref=' + source.revision,
      'https://api.github.com/repos/demo/hub/git/blobs/' + sha,
    ])
    expect(await read()).toBeNull()
  } finally {
    transport.mockRestore()
  }
})
