import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, vi, onTestFinished } from 'vitest'
import { remoteWorkspaceRef } from '../../shared/workspace-ref'
import { promotionBindingKey, planPath, generationBase } from '../../shared/promotion-remote'
import { emptyTopicPlan } from '../../shared/promotion-topics'
import type { ChangeRequest, ChangeFile } from '../../shared/ipc/project-change'
import type { RemoteStatus } from '../../shared/remote-protocol'
import { FileService } from './file-service'
import { ProjectFiles } from './project-files'
import { fileHash } from './project-file-source'
import { ProjectChangeSet } from './project-change-set'
import { projectChangeIpcContracts } from './project-change-ipc'
vi.mock('electron', () => ({ app: { getPath: () => '' }, shell: {} }))

const ref = remoteWorkspaceRef({ endpointId: 'device', workspaceId: 'id', path: '/repo' })
const scope = 'promotion' as const
const marker = randomUUID()
const file = {
  path: '宣发稿件/知乎/示例/正文.md',
  original: fileHash('old'),
  hash: fileHash('new'),
}
const outline = { ...file, path: '宣发稿件/知乎/示例/大纲.md' }
const prepare = (files: ChangeFile[] = [file]): ChangeRequest => ({
  op: 'prepare',
  plan: { scope, marker, files },
})
const sent = {
  op: 'report',
  scope,
  marker,
  state: 'sent',
  session: 'thread',
  turn: 'turn',
} as const
const verify = { op: 'verify', scope, marker } as const
const pending = { op: 'pending', scope } as const
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'change-set-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const state = { account: 'A', generation: 1, canUseAgent: true }
  const content = new Map([
    [file.path, 'new'],
    [outline.path, 'old'],
  ])
  const read = vi.fn(async (path: string) => content.get(path))
  const provider = {
    getStatus: vi.fn(
      async () =>
        ({
          ref,
          state: 'online',
          capabilities: {
            file: { read: true, write: true, tree: true },
            agent: { session: true, stream: state.canUseAgent },
          },
        }) as RemoteStatus,
    ),
    listFileTree: vi.fn(async () => ({ success: false, truncated: true })),
    readFile: async ({ path }: { path: string }) => {
      const value = await read(path.slice(6))
      return {
        success: true,
        file: { path, content: value ?? '', complete: value !== undefined, totalLines: 1 },
      }
    },
  }
  const sources = new ProjectFiles(new FileService({ getActiveWorkspace: () => null }), {
    activation: () => ({ ref, generation: state.generation }),
    provider: () => provider,
    accountId: () => state.account,
  })
  const create = () => new ProjectChangeSet(root, sources, () => 'owner')
  let changes = create()
  const run = (request: ChangeRequest) =>
    changes.apply(...projectChangeIpcContracts.apply.parseArgs([{ workspaceRef: ref, request }]))
  return {
    root,
    run,
    read,
    state,
    provider,
    content,
    restart: () => {
      sources.reset()
      changes = create()
    },
  }
}
it('records each file and retains completed receipts until a coherent read matches', async () => {
  const { run, content, read } = await setup()
  await run(prepare([file, outline]))
  expect((await run(sent)).status?.state).toBe('sent')
  await run({ ...sent, state: 'completed' })
  expect((await run(verify)).status).toMatchObject({
    state: 'completed',
    checks: [{ result: 'verified' }, { result: 'unchanged' }],
  })
  content.set(outline.path, 'unexpected')
  expect((await run(verify)).status?.checks[1].result).toBe('mismatch')
  content.delete(outline.path)
  expect((await run(verify)).status?.checks.map((c) => c.result)).toEqual(['verified', 'unknown'])
  await expect(run(prepare())).rejects.toThrow('上一条')
  content.set(outline.path, 'new')
  read.mockClear()
  expect((await run(verify)).status?.state).toBe('verified')
  expect(read).toHaveBeenCalledTimes(4)
  expect(await run(pending)).toEqual({})
})
it.each(['prepared', 'sent', 'unknown'] as const)(
  'recovers %s as verification only, even if the device advertises direct writing',
  async (phase) => {
    const { root, run, restart, read, provider } = await setup()
    await run(prepare())
    if (phase !== 'prepared') await run(sent)
    if (phase === 'unknown') await run({ ...sent, state: 'unknown' })
    const dir = join(root, 'project-changes')
    expect(await readFile(join(dir, (await readdir(dir))[0]), 'utf8')).not.toContain('"new"')
    restart()
    expect((await run(pending)).status?.state).toBe('unknown')
    await expect(run(sent)).rejects.toThrow('过期')
    await expect(run(prepare())).rejects.toThrow('未重发')
    expect(provider.getStatus).toHaveBeenCalledOnce()
    read.mockRejectedValueOnce(Error('offline'))
    expect((await run(verify)).status).toMatchObject({
      state: 'unknown',
      checks: [{ result: 'unknown' }],
    })
    expect((await run(verify)).status?.state).toBe('verified')
  },
)
it.each(['generation', 'account'] as const)(
  'rejects late matching reads on %s change and keeps the original receipt',
  async (reason) => {
    const { run, state, read } = await setup()
    await run(prepare())
    await run(sent)
    read.mockImplementationOnce(async () => {
      if (reason === 'account') state.account = 'B'
      else state.generation += 2
      return 'new'
    })
    await expect(run(verify)).rejects.toThrow()
    if (reason === 'account') {
      expect(await run(pending)).toEqual({})
      state.account = 'A'
    }
    expect((await run(pending)).status).toMatchObject({
      state: 'unknown',
      session: 'thread',
      checks: [],
    })
  },
)
it('imports a matching legacy receipt idempotently without granting send authority', async () => {
  const { run, restart } = await setup()
  const raw = JSON.stringify({
    marker,
    session: 'thread',
    turn: 'turn',
    proofs: [{ path: file.path, hash: file.hash }],
  })
  const request = {
    op: 'migrate',
    key: promotionBindingKey(ref, 'pending', 'owner', 'A'),
    raw,
  } as const
  await expect(
    run({ ...request, key: promotionBindingKey(ref, 'pending', 'owner', 'B') }),
  ).rejects.toThrow('身份')
  await expect(run({ ...request, raw: '{' })).rejects.toThrow()
  expect(await run(pending)).toEqual({})
  const imported = await run(request)
  expect(imported.status).toMatchObject({ session: 'thread', state: 'unknown' })
  restart()
  expect(await run(request)).toEqual(imported)
  await expect(run({ ...request, raw: raw + ' ' })).rejects.toThrow('上一条')
  await expect(run(sent)).rejects.toThrow('过期')
  expect((await run(verify)).status?.state).toBe('verified')
})
it('rejects forged paths, extra authority and oversized plans before opening a project', () => {
  const parse = (request: unknown) =>
    projectChangeIpcContracts.apply.parseArgs([{ workspaceRef: ref, request }])
  for (const bad of [
    prepare([{ ...file, path: '../private' }]),
    prepare([{ ...file, path: 'secrets.txt' }]),
    prepare(Array(5).fill(file)),
    { ...sent, state: 'verified' },
    { ...verify, trust: true },
  ])
    expect(() => parse(bad)).toThrow()
})
it('never substitutes direct write or treats a failed listing as proof of removal', async () => {
  const { state, run } = await setup()
  state.canUseAgent = false
  await expect(run(prepare())).rejects.toThrow('不支持')
  state.canUseAgent = true
  await run(prepare([{ ...file, path: '宣发素材库/示例/视频.mp4', hash: null }]))
  expect((await run(verify)).status?.checks[0].result).toBe('unknown')
})
it('checks generated fields and hashes the untouched part of the scheduled plan', async () => {
  const { run, content } = await setup()
  const plan = emptyTopicPlan()
  const expected = fileHash(JSON.stringify(generationBase(plan)))
  await run(prepare([{ path: planPath, original: null, hash: expected, generation: {} }]))
  content.set(planPath, JSON.stringify(plan))
  expect((await run(verify)).status?.state).not.toBe('verified')
  plan.summary = '摘要'
  plan.candidates.push({
    id: randomUUID(),
    title: '题目',
    feature: null,
    angle: '角度',
    reason: '依据',
    platforms: ['知乎'],
  })
  content.set(planPath, JSON.stringify({ ...plan, generation: 99 }))
  expect((await run(verify)).status?.checks[0].result).toBe('mismatch')
  content.set(planPath, JSON.stringify(plan, null, 2))
  expect((await run(verify)).status?.state).toBe('verified')
})
