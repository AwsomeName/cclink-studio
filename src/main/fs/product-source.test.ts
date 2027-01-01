import { ProjectFileError } from '../../shared/project-file-error'
import {
  productIterateSnapshotSchema,
  productCasesSnapshotSchema,
} from '../../shared/app-development'
import { expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, localWorkspaceRef } from '../../shared/workspace-ref'
import type { RemoteStatus } from '../../shared/remote-protocol'
import { ProjectFiles } from './project-files'
import type { ProjectProvider } from './remote-project-files'
import { ProductMockupProtocol } from './product-mockup-protocol'
import { readProductProject } from './product-source'
import { FileService } from './file-service'
import { mockupDigest } from './product-digest'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
vi.mock('electron', () => ({ app: { getPath: () => '' }, shell: {} }))

const signal = new AbortController().signal
const html = '<main>首页</main>'
const review = '/p/product/f/runs/1-define/review.json'
const tree: Record<string, string> = {
  '/p/product/product.yaml': 'id: product',
  '/p/product/f/node.yaml': 'kind: feature\nid: f',
  '/p/product/f/screens/a.yaml': 'id: a\ntitle: 首页',
  '/p/product/f/mockups/a.html': html,
  [review]: JSON.stringify({ screens: { a: { digest: mockupDigest(html), confirmation: 'c' } } }),
  '/p/product/f/mockups/asset.png': 'image',
  '/p/product/f/mockups/unused.html': 'not referenced',
}
function remote(binary = false, files = tree) {
  const ref = remoteWorkspaceRef(
    { path: '/p', endpointId: 'device', workspaceId: 'ws' },
    binary ? 'codexhost' : 'cclink',
  )
  const state = { account: 'one', generation: 1, online: true }
  const read = vi.fn(async (path: string) => files[path])
  const provider: ProjectProvider = {
    getStatus: async () =>
      ({
        ref,
        state: state.online ? 'online' : 'offline',
        capabilities: { file: { tree: true, read: true }, agent: {} },
      }) as RemoteStatus,
    listFileTree: vi.fn(async ({ path = '/p' }) => {
      const prefix = path + '/'
      const names = new Set(
        Object.keys(files)
          .filter((name) => name.startsWith(prefix))
          .map((name) => name.slice(prefix.length).split('/')[0]),
      )
      const entry = (name: string, path: string) => ({
        id: path,
        name,
        path,
        type: path in files ? ('file' as const) : ('directory' as const),
        modifiedByAgent: false,
      })
      return {
        success: true,
        tree: {
          ...entry('dir', path),
          children: [...names].map((name) => entry(name, prefix + name)),
        },
      }
    }),
    readFile: async ({ path }) => ({
      success: true,
      file: { path, content: await read(path), complete: true, totalLines: 1 },
    }),
    ...(binary && {
      stat: async (_ref, path) => ({ version: '1', size: Buffer.byteLength(files[path]) }),
      readDocumentAsset: async (_ref, path) => Buffer.from(await read(path)),
    }),
  }
  const projects = new ProjectFiles(new FileService({ getActiveWorkspace: () => null }), {
    activation: () => ({ ref, generation: state.generation }),
    accountId: () => state.account,
    provider: () => provider,
  })
  const source = projects.open(ref)
  return { source, read, provider, state, scan: () => readProductProject(source, signal) }
}
it.each([false, true])(
  'projects verified status and scopes mockup grants (binary %s)',
  async (binary) => {
    const { source, read, provider, state, scan } = remote(binary)
    const result = await scan()
    expect(result.snapshot.nodes[1].screenWorkflow?.confirmed).toBe(true)
    expect(result.details.get('product/f')?.cases.designDone).toBe(true)
    expect(result.details.get('product/f')?.iteration.featureId).toBe('f')
    expect(provider.listFileTree).toHaveBeenCalledTimes(14)
    expect(read).toHaveBeenCalledTimes(binary ? 5 : 10)
    expect(read).not.toHaveBeenCalledWith('/p/product/f/mockups/unused.html')
    expect(result.canReadBinary).toBe(binary)
    const protocol = new ProductMockupProtocol()
    const origin = protocol.grant(1, source, undefined, result.canReadBinary, result.html)
    const request = (name: string) =>
      protocol.respond(new Request(origin + '/product/f/mockups/' + name))
    const response = await request('a.html')
    expect(response.headers.get('Content-Security-Policy')).toContain("connect-src 'none'")
    expect(await response.text()).toBe(html)
    expect((await request('asset.png')).status).toBe(binary ? 200 : 415)
    if (binary) state.generation++
    else state.account = 'two'
    expect((await request('a.html')).status).toBe(404)
  },
)
it.each(['disconnect', 'account', 'generation', 'changed', 'partial', 'corrupt'])(
  'rejects an entire scan on %s at review.json',
  async (failure) => {
    const { scan, state, provider, source } = remote()
    let count = 0
    provider.readFile = async ({ path }) => {
      const target = path === review
      if (target) {
        count++
        if (failure === 'disconnect') source.refresh(true)
        if (failure === 'account') state.account = 'other'
        if (failure === 'generation') state.generation++
      }
      const change = target && failure === 'changed' && count === 2
      const content = target && failure === 'corrupt' ? '{' : change ? '{}' : tree[path]
      return {
        success: true,
        file: { path, content, totalLines: 1, complete: !(target && failure === 'partial') },
      }
    }
    await expect(scan()).rejects.toThrow()
  },
)
it('refuses 500 entries without a truncation flag, or a changed second directory pass', async () => {
  const { provider, scan } = remote()
  const list = provider.listFileTree
  provider.listFileTree = async (request) => {
    const reply = await list(request)
    reply.tree!.children = Array(500).fill(reply.tree!.children![0])
    return reply
  }
  await expect(scan()).rejects.toThrow('500')
  let seen = false
  provider.listFileTree = async (request) => {
    const reply = await list(request)
    if (request.path === '/p/product/f/runs/1-define') {
      if (seen) reply.tree!.children = []
      seen = true
    }
    return reply
  }
  await expect(scan()).rejects.toMatchObject({ code: 'conflict' })
})
it('keeps the same local projection and refuses a linked confirmation', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'product-source-')))
  const projects = new ProjectFiles(new FileService({ getActiveWorkspace: () => root }))
  try {
    for (const [name, content] of Object.entries(tree)) {
      const path = join(root, name.slice(3))
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, content)
    }
    const source = projects.open(localWorkspaceRef(root))
    const result = await readProductProject(source, signal)
    expect(result.snapshot.nodes[1].screenWorkflow?.confirmed).toBe(true)
    const localCase = join(root, 'product/f/cases/c1')
    await mkdir(join(localCase, 'results/latest'), { recursive: true })
    await writeFile(
      join(localCase, 'case.yaml'),
      JSON.stringify({ id: 'c1', screen: 'a', type: '正常进入', name: '进入' }),
    )
    await writeFile(join(localCase, 'results/latest/result.json'), '{')
    await writeFile(join(localCase, 'sign.json'), '{')
    const archive = join(root, 'product/f/runs/4-iterate/signoffs')
    await mkdir(archive, { recursive: true })
    await writeFile(join(archive, 'broken.json'), '{')
    const damaged = await readProductProject(source, signal)
    expect(damaged.details.get('product/f')!.iteration.issues.join()).toContain('broken.json')
    expect(damaged.snapshot.nodes[1].screenWorkflow?.confirmed).toBe(true)
    expect(damaged.details.get('product/f')!.iteration.issues.join()).toContain('result.json')
    const path = join(root, review.slice(3))
    await rm(path)
    await symlink(join(root, 'product/product.yaml'), path)
    await expect(readProductProject(source, signal)).rejects.toThrow('链接')
  } finally {
    projects.reset()
    await rm(root, { recursive: true, force: true })
  }
})

it('loads case, walkthrough, latest test and issue from the verified group only', async () => {
  const dir = '/p/product/f/cases/c1/'
  const files = {
    ...tree,
    [dir + 'case.yaml']: JSON.stringify({ id: 'c1', screen: 'a', type: '正常进入', name: '进入' }),
    [dir + 'sign.json']: JSON.stringify({ verdict: 'PASSED', binding: 'old', at: '2026-01-01' }),
    [dir + 'results/latest/result.json']: JSON.stringify({ state: 'FAILED', note: 'new' }),
    [dir + 'results/old/result.json']: JSON.stringify({ state: 'PASSED' }),
    [dir + 'issues/ISSUE-0001.md']:
      '```json\n{"id":"ISSUE-0001","state":"CLOSED","caseId":"c1"}\n```',
    [dir + 'materials/large.png']: 'image',
  }
  const { read, scan } = remote(false, files)
  const result = await scan()
  const detail = result.details.get('product/f')!
  const cases = productCasesSnapshotSchema.parse(detail.cases)
  const iteration = productIterateSnapshotSchema.parse(detail.iteration)
  expect(cases.cases[0].id).toBe('c1')
  expect(iteration.cases[0].latestResult).toMatchObject({ state: 'FAILED', note: 'new' })
  expect(iteration.cases[0].walkSign?.verdict).toBe('PASSED')
  expect(iteration.issuesList[0]).toMatchObject({ id: 'ISSUE-0001', state: 'CLOSED' })
  expect(read).not.toHaveBeenCalledWith(dir + 'results/old/result.json')
  expect(read).not.toHaveBeenCalledWith(dir + 'materials/large.png')
})

it('does not publish a mixed version of a referenced mockup', async () => {
  const { scan, read } = remote()
  let seen = false
  read.mockImplementation(async (path) => {
    if (path.endsWith('a.html')) {
      if (seen) return 'changed'
      seen = true
    }
    return tree[path]
  })
  await expect(scan()).rejects.toMatchObject({ code: 'conflict' })
})

it('explains offline and missing file capabilities before enumerating', async () => {
  const { provider, state, scan } = remote()
  state.online = false
  await expect(scan()).rejects.toThrow('离线')
  state.online = true
  const status = await provider.getStatus(
    remoteWorkspaceRef({ path: '/p', endpointId: 'device', workspaceId: 'ws' }),
  )
  status.capabilities.file.tree = false
  provider.getStatus = async () => status
  await expect(scan()).rejects.toThrow('不支持列目录')
  expect(provider.listFileTree).not.toHaveBeenCalled()
})

it('rejects an incomplete remote projection before replacing any previous result', async () => {
  const { scan } = remote(false, { ...tree, '/p/product/product.yaml': 'invalid: [' })
  await expect(scan()).rejects.toMatchObject({ code: 'invalid' })
})
it('fails the group when a walkthrough sign cannot be decoded', async () => {
  const dir = '/p/product/f/cases/c1/'
  const { scan } = remote(true, {
    ...tree,
    [dir + 'case.yaml']: JSON.stringify({ id: 'c1', screen: 'a', type: '正常进入', name: '进入' }),
    [dir + 'sign.json']: '\0',
  })
  await expect(scan()).rejects.toThrow('sign.json')
})

it.each([false, true])(
  'pins both mockup variants and first-use assets to one grant (binary %s)',
  async (binary) => {
    const dir = '/p/product/f/mockups/'
    const files: Record<string, string> = {
      ...tree,
      [dir + 'b/a.html']: 'B1',
      [dir + 'style.css']: 'old',
    }
    const { source, scan, read } = remote(binary, files)
    const result = await scan()
    const protocol = new ProductMockupProtocol()
    const origin = protocol.grant(1, source, undefined, binary, result.html)
    const request = (path: string) => protocol.respond(new Request(origin + dir.slice(2) + path))
    files[dir + 'a.html'] = 'A2'
    files[dir + 'b/a.html'] = 'B2'
    expect(await (await request('a.html')).text()).toBe(html)
    expect(await (await request('b/a.html')).text()).toBe('B1')
    expect(read.mock.calls.filter(([path]) => path === dir + 'b/a.html')).toHaveLength(
      binary ? 1 : 2,
    )
    expect(await (await request('style.css')).text()).toBe('old')
    files[dir + 'style.css'] = 'new'
    expect(await (await request('style.css')).text()).toBe('old')
    const other = protocol.grant(1, source, undefined, binary, new Map())
    expect((await protocol.respond(new Request(other + dir.slice(2) + 'a.html'))).status).toBe(404)
  },
)
it('rejects drift of a B-only mockup between passes', async () => {
  const path = '/p/product/f/mockups/b/a.html'
  const files: Record<string, string> = { ...tree, [path]: 'old' }
  delete files['/p/product/f/mockups/a.html']
  const { scan, read } = remote(false, files)
  let seen = false
  read.mockImplementation(async (name) => {
    if (name === path) {
      if (seen) return 'new'
      seen = true
    }
    return files[name]
  })
  await expect(scan()).rejects.toMatchObject({ code: 'conflict' })
})
it('never substitutes a live HTML file absent from a grant and pins shared resources', async () => {
  const css = '/p/product/_shared/style.css'
  const files = { ...tree, [css]: 'old' }
  const { source, read } = remote(false, files)
  const protocol = new ProductMockupProtocol()
  const origin = protocol.grant(1, source, undefined, false, new Map())
  const response = async (path: string) => protocol.respond(new Request(origin + path.slice(2)))
  expect.soft((await response('/p/product/f/mockups/a.html')).status).toBe(404)
  expect.soft(read).not.toHaveBeenCalledWith('/p/product/f/mockups/a.html')
  expect(await (await response(css)).text()).toBe('old')
  files[css] = 'new'
  expect(await (await response(css)).text()).toBe('old')
})

const caseDir = '/p/product/f/cases/c1/'
const withCase = {
  ...tree,
  [caseDir + 'case.yaml']: JSON.stringify({
    id: 'c1',
    screen: 'a',
    type: '正常进入',
    name: '进入',
  }),
}
it.each([
  ['results/latest/result.json', '{"state":'],
  ['sign.json', '{"verdict":'],
  ['results/latest/result.json', '{"state":"unknown"}'],
  ['sign.json', '{"verdict":"PASSED"}'],
])(
  'rejects corrupt remote evidence %s %s instead of publishing an untested case',
  async (file, content) => {
    const { scan } = remote(false, { ...withCase, [caseDir + file]: content })
    await expect(scan()).rejects.toThrow(file)
  },
)
it.each([undefined, '{"state":"NOT_RUN"}'])(
  'permits absent evidence and explicit NOT_RUN (%s)',
  async (content) => {
    const { scan } = remote(
      false,
      content ? { ...withCase, [caseDir + 'results/latest/result.json']: content } : withCase,
    )
    const result = await scan()
    const record = result.details.get('product/f')!.iteration.cases[0]
    expect(record.latestResult.state).toBe('NOT_RUN')
    expect(record.walkSign).toBeUndefined()
  },
)

const archivePath = '/p/product/f/runs/4-iterate/signoffs/ok.json'
const record = {
  schemaVersion: 1,
  featureId: 'f',
  scope: { kind: 'feature' },
  productRound: 'R1',
  revision: 'rev',
  testedBuild: 'v1',
  signedAt: '2027-01-01T00:00:00.000Z',
  signer: 'user',
  signoffId: 'ok',
  screens: [
    {
      screenId: 'a',
      productRound: 'R1',
      digestVersion: 1,
      designDigest: 'd',
      devRevision: 'v',
      casesDigest: 'c',
      revision: 'rev',
    },
  ],
}
it.each([
  '{',
  '{}',
  JSON.stringify({ ...record, featureId: 'other' }),
  JSON.stringify({ ...record, signoffId: 'other' }),
])('refuses a broken or foreign signoff archive %#', async (bad) => {
  const files = { ...tree, [archivePath]: JSON.stringify(record) }
  const { scan } = remote(false, files)
  const prior = await scan()
  expect(prior.details.get('product/f')?.iteration.signoffs).toHaveLength(1)
  files[archivePath] = bad
  await expect(scan()).rejects.toThrow('ok.json')
})
it.each([
  ['cases/index.yaml', '['],
  ['cases/c1/case.yaml', '['],
  ['cases/c1/issues/ISSUE-0001.md', 'broken'],
  ['runs/4-iterate/issues/ISSUE-0002.md', 'broken'],
  ['screens/a.b.yaml', '['],
  ['rounds/r.yaml', '['],
  ['rounds/r.yaml', 'id: r\nfeatureId: []'],
  ['runs/4-iterate/screens.json', '{"productRound":"wrong"}'],
  ['runs/4-iterate/screens.json', '{"screenRounds":{"a":"wrong"}}'],
  ['runs/4-iterate/screens.json', '{"screenSignoffs":{"a":{"screenId":"a"}}}'],
])('does not publish incomplete remote projection for %s %#', async (path, bad) => {
  const { scan } = remote(false, { ...withCase, ['/p/product/f/' + path]: bad })
  await expect(scan()).rejects.toThrow()
})

it.each([
  [
    'cases/c1/issues/ISSUE-0001.md',
    '\n```json\n{"id":"ISSUE-0001","state":"CLOSED"}\n```\n## 数据\n```json\n{',
  ],
  ['runs/4-iterate/screens.json', '{"screenSignoffs":{"a":{"signoffId":"lost","screenId":"a"}}}'],
  [
    'runs/4-iterate/signoffs/ok.json',
    JSON.stringify({ ...record, scope: { kind: 'screen', screenId: 'wrong' } }),
  ],
  ['rounds/r.yaml', 'id: r\nfeatureId: f\npreviousRoundId: unknown'],
])('fails closed instead of recovering unrelated records for %s', async (path, bad) => {
  const { scan } = remote(true, { ...withCase, ['/p/product/f/' + path]: bad })
  await expect(scan()).rejects.toThrow()
})

it.each([false, true])(
  'ignores a copied round without losing the local chain (binary %s)',
  async (binary) => {
    const { scan } = remote(binary, {
      ...tree,
      '/p/product/f/rounds/first.yaml': 'id: first\nfeatureId: f',
      '/p/product/f/rounds/last.yaml': 'id: last\nfeatureId: f\npreviousRoundId: first',
      '/p/product/f/rounds/old.yaml': 'id: old\nfeatureId: other',
    })
    const { snapshot } = await scan()
    expect(snapshot.complete).toBe(true)
    expect(snapshot.nodes.find((n) => n.id === 'f')).toMatchObject({
      roundId: 'last',
      issues: expect.arrayContaining([expect.stringContaining('属于其他功能')]),
    })
  },
)

it('distinguishes transient capability probe errors from actual revocation', async () => {
  const { provider, source } = remote()
  const status = await provider.getStatus(
    source.project.ref as Parameters<typeof provider.getStatus>[0],
  )
  status.capabilities.file.tree = false
  status.capabilities.file.read = false
  status.remoteError = {
    layer: 'remote-agent',
    code: 'REMOTE_CAPABILITY_PROBE_FAILED',
    message: 'timeout',
    retryable: true,
    context: { operation: 'capability.probe' },
  }
  provider.getStatus = async () => status
  const access = vi.fn()
  await expect(readProductProject(source, signal, undefined, access)).rejects.toMatchObject({
    code: 'unavailable',
  })
  expect(access).not.toHaveBeenCalled()
  delete status.remoteError
  await expect(readProductProject(source, signal, undefined, access)).rejects.toThrow(
    '不支持列目录',
  )
  expect(access).toHaveBeenCalledWith(
    expect.objectContaining({ canList: false, canReadText: false }),
  )
  expect(provider.listFileTree).not.toHaveBeenCalled()
})

it.each([false, true])(
  'recovers failed dependencies and isolates oversized assets from scans (binary %s)',
  async (binary) => {
    const { source, scan } = remote(binary)
    const { html } = await scan()
    const protocol = new ProductMockupProtocol()
    const origin = protocol.grant(1, source, undefined, binary, html)
    const same = () => protocol.unchanged(1, origin, source, binary, html, signal)
    const load = () => protocol.respond(new Request(origin + '/product/f/mockups/style.css'))
    const read = vi.spyOn(source, 'readBytes')
    read.mockRejectedValueOnce(new ProjectFileError('unavailable'))
    expect((await load()).ok).toBe(false)
    expect.soft(await same()).toBe(false)
    const next = protocol.grant(1, source, undefined, binary, html)
    read.mockResolvedValueOnce(Buffer.from('ok'))
    expect(
      await (await protocol.respond(new Request(next + '/product/f/mockups/style.css'))).text(),
    ).toBe('ok')
    read.mockRejectedValueOnce(new ProjectFileError('too-large'))
    expect(await protocol.unchanged(1, next, source, binary, html, signal)).toBe(false)
    const large = protocol.grant(1, source, undefined, binary, html)
    const request = () => protocol.respond(new Request(large + '/product/f/mockups/style.css'))
    read.mockRejectedValueOnce(new ProjectFileError('too-large'))
    expect((await request()).status).toBe(413)
    read.mockRejectedValueOnce(new ProjectFileError('too-large'))
    expect(await protocol.unchanged(1, large, source, binary, html, signal)).toBe(true)
    read.mockResolvedValueOnce(Buffer.from('back'))
    expect(await protocol.unchanged(1, large, source, binary, html, signal)).toBe(false)
    read.mockRejectedValueOnce(new ProjectFileError('denied'))
    await expect(protocol.unchanged(1, large, source, binary, html, signal)).rejects.toMatchObject({
      code: 'denied',
    })
    expect((await request()).status).toBe(404)
  },
)
