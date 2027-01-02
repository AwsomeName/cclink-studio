import { EventEmitter } from 'node:events'
import { registerProductDesignIpc } from './product-design-ipc'
import { cadIpcContracts } from '../../../shared/ipc/workbench-contract'
import { it, expect, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { remoteWorkspaceRef } from '../../../shared/workspace-ref'
import { modelUnsupported, remoteViewOnly } from '../../../shared/project-view'
import { designAction, type DesignAction } from '../../../shared/cad/speaker-fit'
import type { RemoteStatus } from '../../../shared/remote-protocol'
import type { ProjectProvider } from '../../fs/remote-project-files'
import { ProjectFiles } from '../../fs/project-files'
import { fileHash } from '../../fs/project-file-source'
import { FileService } from '../../fs/file-service'
import { ProductDesignService } from './product-design-service'
import { StepProjections } from '../remote-step-conversion'
import { designStep } from './step-design'
import { cadProjectSource } from '../cad-ipc'
import { runCadScript } from '../cad-script/runner'
import type { CadScriptExecutor } from '../cad-script/service'
const handle = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ ipcMain: { handle }, app: { getPath: () => '' }, shell: {} }))

const dir = '/p/产品设计/镜腿/'
const path = dir + 'design.json'
const request = { kind: 'readDesign' as const, path, view: {} }
function fixture(binary = true) {
  const ref = remoteWorkspaceRef(
    { endpointId: 'host', workspaceId: randomUUID(), path: '/p' },
    binary ? 'codexhost' : 'cclink',
  )
  const state = { generation: 1, account: 'a' }
  const part = (name: string, role: string) => ({
    role,
    path: name + '.step',
    hash: fileHash(name),
    solid: 0,
    offset: [0, 0, 0],
    rotation: [0, 0, 0],
  })
  const data = {
    format: 'cclink-design/1',
    title: '镜腿',
    source: { path: 'a.step', hash: fileHash('a') },
    notes: ['设计说明'],
    trials: [],
    versions: [{ file: 'V1.step', hash: fileHash('history'), revision: randomUUID() }],
    assembly: [part('a', 'target'), part('b', 'reference')],
  }
  const disk = new Map([
    [path, JSON.stringify(data)],
    [dir + 'model.step', 'current'],
    [dir + 'V1.step', 'history'],
    ['/p/a.step', 'a'],
    ['/p/b.step', 'b'],
    [dir + '说明.md', 'text'],
  ])
  const provider: ProjectProvider = {
    getStatus: async () =>
      ({
        ref,
        state: 'online',
        capabilities: { file: { read: true, tree: true }, agent: {} },
      }) as RemoteStatus,
    listFileTree: async ({ path: root }) => {
      const children = [
        ...new Set(
          [...disk.keys()]
            .filter((p) => p.startsWith(root + '/'))
            .map((p) => p.slice(root!.length + 1).split('/')[0]),
        ),
      ].map((name) => {
        const path = root + '/' + name
        return {
          id: path,
          name,
          path,
          modifiedByAgent: false,
          type: disk.has(path) ? ('file' as const) : ('directory' as const),
        }
      })
      return {
        success: true,
        tree: {
          name: 'root',
          id: 'root',
          path: root!,
          type: 'directory',
          modifiedByAgent: false,
          children,
        },
      }
    },
    readFile: async ({ path }) => ({
      success: true,
      file: { path, content: disk.get(path)!, complete: true, totalLines: 1 },
    }),
    ...(binary
      ? {
          stat: async (_ref, p) => ({
            size: Buffer.byteLength(disk.get(p)!),
            version: fileHash(disk.get(p)!),
          }),
          readDocumentAsset: async (_ref, p) => Buffer.from(disk.get(p)!),
        }
      : {}),
  }
  const local = new FileService({ getActiveWorkspace: () => null })
  const projects = new ProjectFiles(local, {
    activation: () => ({ ref, generation: state.generation }),
    accountId: () => state.account,
    provider: () => provider,
  })
  const source = projects.open(ref)
  const seen: string[] = []
  const worker: CadScriptExecutor = async (job) => {
    seen.push(job.basePath!)
    await writeFile(join(job.jobDir, '0.stl'), await readFile(job.basePath!))
    return { ok: true, assemblySizes: [[1, 2, 3]] } as Awaited<ReturnType<CadScriptExecutor>>
  }
  const run = (
    action: DesignAction = request,
    execute = worker,
    signal = new AbortController().signal,
  ) =>
    designStep(
      local,
      new ProductDesignService(local),
      ref.path,
      designAction.parse(action),
      signal,
      execute,
      source,
    )
  return { run, provider, seen, disk, state, projects, ref, worker, local }
}
it('reads a complete existing version and assembly and cleans temporary inputs, even on cache hits', async () => {
  const { run, seen } = fixture()
  expect(await run({ kind: 'listDesigns' })).toMatchObject({ items: [{ title: '镜腿' }] })
  const action = { ...request, view: { version: 'V1.step' } }
  const result = await run(action)
  expect(result).toMatchObject({
    geometry: { hash: fileHash('history'), instances: [{ stl: 'YQ==' }, { stl: 'Yg==' }] },
  })
  expect(await run(action)).toEqual(result)
  expect(seen).toHaveLength(3)
  for (const p of seen) await expect(stat(p)).rejects.toMatchObject({ code: 'ENOENT' })
})
it('exposes text and manifests on text-only connections without requesting a STEP', async () => {
  const { run, provider } = fixture(false)
  const read = vi.spyOn(provider, 'readFile')
  expect(await run({ kind: 'listDesigns' })).toMatchObject({
    canReadBinary: false,
    files: expect.arrayContaining([{ path: '产品设计/镜腿/说明.md', type: 'text' }]),
  })
  expect(await run()).toMatchObject({
    modelError: modelUnsupported,
    document: { notes: ['设计说明'] },
  })
  await expect(run({ kind: 'inspectAssembly', path: '/p/a.step' })).rejects.toThrow(
    modelUnsupported,
  )
  expect(read.mock.calls.every(([r]) => r.path === path)).toBe(true)
})
it.each(['partial', 'drift', 'changed set'])(
  'rejects a %s assembly without partial meshes',
  async (reason) => {
    const { run, disk, worker, provider } = fixture()
    const read = provider.readDocumentAsset!
    provider.readDocumentAsset = async (ref, p, n) => {
      if (p === '/p/b.step' && reason === 'partial') throw Error('network')
      return read(ref, p, n)
    }
    const result = await run(request, async (job, signal) => {
      const result = await worker(job, signal)
      if (reason === 'drift') disk.set(dir + 'model.step', 'changed')
      if (reason === 'changed set' && (await readFile(job.basePath!, 'utf8')) === 'b')
        disk.set('/p/a.step', 'z')
      return result
    })
    expect(result).toMatchObject({
      modelError: expect.stringMatching(reason === 'partial' ? /network/ : /变化/),
    })
    expect(result).not.toHaveProperty('geometry')
  },
)
it.each(['generation', 'offline'])('drops a worker completing after %s', async (reason) => {
  const { run, state, projects, worker } = fixture()
  await expect(
    run(request, async (job, signal) => {
      const result = await worker(job, signal)
      if (reason === 'offline') projects.notify(() => true, true)
      else state.generation++
      return result
    }),
  ).rejects.toThrow(/取消|失效/)
})
it('rejects a rebound project, old generation, writes and oversize models before download', async () => {
  const { projects, ref, provider, run } = fixture()
  const scope = { id: randomUUID(), ref, generation: 1, action: request }
  expect(() => cadProjectSource(projects, { ...scope, generation: 0 })).toThrow(/当前项目/)
  expect(() => cadProjectSource(projects, { ...scope, ref: { ...ref, path: '/other' } })).toThrow(
    /当前项目/,
  )
  await expect(
    run({
      kind: 'openBambu',
      path,
      version: { file: 'V1.step', revision: randomUUID(), hash: fileHash('history') },
    }),
  ).rejects.toThrow(remoteViewOnly)
  await expect(run({ kind: 'import', path: '/p/a.step' })).rejects.toThrow(remoteViewOnly)
  await expect(run({ kind: 'relink', path, expectedHash: fileHash('a') })).rejects.toThrow(
    remoteViewOnly,
  )
  provider.stat = async () => ({ size: 64 * 1024 * 1024 + 1, version: 'x' })
  const read = vi.spyOn(provider, 'readDocumentAsset')
  await expect(run({ kind: 'inspectAssembly', path: '/p/a.step' })).rejects.toThrow(/64 MiB/)
  expect(read).not.toHaveBeenCalled()
})
it('inspects and measures original STEP bytes with the CAD runner and rejects an old pick', async () => {
  const { run, disk } = fixture()
  const path = '/p/a.step'
  const raw = await readFile('scripts/fixtures/part-edit/底座/model.step', 'utf8')
  disk.set(path, raw)
  const expectedHash = fileHash(raw)
  const execute: CadScriptExecutor = (job) => runCadScript(job)
  expect(await run({ kind: 'inspectAssembly', path }, execute)).toMatchObject({
    hash: expectedHash,
    parts: [{ size: expect.any(Array) }],
  })
  const action: DesignAction = { kind: 'measure', path, expectedHash, point: [0, 0, 0], axis: '+Z' }
  expect(await run(action, execute)).toMatchObject({
    kind: 'measure',
    input: expectedHash,
    sections: expect.any(Array),
  })
  disk.set(path, 'different')
  await expect(run(action, execute)).rejects.toThrow(/重新测量/)
}, 30000)

it('checks project, generation and read-only boundary at the trusted CAD endpoint and aborts an outstanding download', async () => {
  const { local, projects, ref, provider } = fixture()
  const workspace = vi.fn()
  registerProductDesignIpc(
    { assert: vi.fn() } as never,
    local,
    new ProductDesignService(local),
    workspace,
    projects,
  )
  const invoke = handle.mock.calls.at(-1)![1]
  const sender = Object.assign(new EventEmitter(), { id: 5 })
  const scope = { ref, generation: 1, id: randomUUID() }
  const send = (action: unknown) => invoke({ sender }, { ...scope, action })
  const write = { kind: 'import', path: '/p/a.step' }
  expect(await send(write)).toEqual({ success: false, error: remoteViewOnly })
  expect(await invoke({ sender }, write)).toEqual({ success: false, error: remoteViewOnly })
  expect(await invoke({ sender }, { ...scope, generation: 0, action: request })).toMatchObject({
    success: false,
    error: expect.stringContaining('当前项目'),
  })
  expect(workspace).not.toHaveBeenCalled()
  expect(() => cadIpcContracts.convertModel.parseArgs([{ inputPath: '/p/a.step' }, ref])).toThrow()
  expect(() => cadIpcContracts.createPart.parseArgs(['a', ref])).toThrow()
  expect(() =>
    cadIpcContracts.setPartCurrentVersion.parseArgs(['/p/a', randomUUID(), ref]),
  ).toThrow()
  expect(await send({ kind: 'readDesign', path })).toMatchObject({
    success: true,
    data: { document: { properties: { resources: [{ access: 'read' }, { access: 'read' }] } } },
  })
  let started: AbortSignal | undefined
  provider.readDocumentAsset = async (_ref, _path, _limit, signal) =>
    new Promise((_, reject) => {
      started = signal
      signal!.addEventListener('abort', () => reject(Error('download cancelled')), { once: true })
    })
  const pending = send({ kind: 'inspectAssembly', path: '/p/a.step' })
  await vi.waitFor(() => expect(started).toBeDefined())
  await send({ kind: 'cancel' })
  expect(started!.aborted).toBe(true)
  expect(await pending).toMatchObject({ success: false, error: expect.stringContaining('取消') })
  expect(sender.listenerCount('destroyed')).toBe(0)
})

it.each([false, true])(
  'shares six inspections and cancels the worker only when all leave (cancel all: %s)',
  async (cancelAll) => {
    const { run, worker } = fixture()
    const action = { kind: 'inspectAssembly', path: '/p/a.step' } as const
    const callers = Array.from({ length: 6 }, () => new AbortController())
    const convert = vi.spyOn(StepProjections.prototype, 'convert')
    let resume!: () => void
    const gate = new Promise<void>((resolve) => {
      resume = resolve
    })
    const signals: AbortSignal[] = []
    const inputs: string[] = []
    const execute: CadScriptExecutor = async (job, signal) => {
      signals.push(signal)
      inputs.push(job.basePath!)
      await Promise.race([
        gate,
        new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true })
        }),
      ])
      signal.throwIfAborted()
      return worker(job, signal)
    }
    const inspect = (caller: AbortController) => run(action, execute, caller.signal)
    const first = Promise.allSettled([inspect(callers[0])])
    try {
      await vi.waitFor(() => expect(signals).toHaveLength(1))
      const rest = Promise.allSettled(callers.slice(1).map(inspect))
      await vi.waitFor(() => expect(convert).toHaveBeenCalledTimes(6))
      callers[0].abort()
      expect(await first).toMatchObject([{ status: 'rejected' }])
      const abortedEarly = signals[0].aborted
      if (cancelAll) callers.slice(1).forEach((caller) => caller.abort())
      else resume()
      const results = await rest
      expect(signals).toHaveLength(1)
      expect(abortedEarly).toBe(false)
      expect(signals[0].aborted).toBe(cancelAll)
      for (const result of results)
        expect(result).toMatchObject(
          cancelAll
            ? { status: 'rejected' }
            : {
                status: 'fulfilled',
                value: { parts: [{ stl: 'YQ==' }] },
              },
        )
      await vi.waitFor(async () => {
        await expect(stat(inputs[0])).rejects.toMatchObject({ code: 'ENOENT' })
      })
      resume()
      await run(action, execute)
      expect(signals).toHaveLength(cancelAll ? 2 : 1)
    } finally {
      resume()
      convert.mockRestore()
    }
  },
)

it('bounds six distinct STEP measurements and releases the slot on worker failure', async () => {
  const { run, worker } = fixture()
  let active = 0
  let peak = 0
  const picks: number[] = []
  const execute: CadScriptExecutor = async (job, signal) => {
    const { design } = job
    if (design?.kind !== 'measure') throw Error('unexpected job')
    picks.push(design.point[0])
    peak = Math.max(peak, ++active)
    await new Promise((resolve) => setTimeout(resolve, 30))
    active--
    if (design.point[0] === 2) throw Error('measurement failed')
    return worker(job, signal)
  }
  const results = await Promise.allSettled(
    Array.from({ length: 6 }, (_, i) =>
      run(
        {
          kind: 'measure',
          path: '/p/a.step',
          expectedHash: fileHash('a'),
          point: [i, 0, 0],
          axis: '+Z',
        },
        execute,
      ),
    ),
  )
  expect(picks.sort()).toEqual([0, 1, 2, 3, 4, 5])
  expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1)
  expect(results[2]).toMatchObject({ status: 'rejected', reason: Error('measurement failed') })
  expect(peak).toBe(1)
})

it('removes a cancelled measurement from the queue before it can start a worker', async () => {
  const { run, provider, worker } = fixture()
  const access = vi.spyOn(provider, 'getStatus')
  const action: DesignAction = {
    kind: 'measure',
    path: '/p/a.step',
    expectedHash: fileHash('a'),
    point: [0, 0, 0],
    axis: '+Z',
  }
  let resume!: () => void
  const gate = new Promise<void>((resolve) => {
    resume = resolve
  })
  const execute = vi.fn<CadScriptExecutor>(async (job, signal) => {
    await gate
    return worker(job, signal)
  })
  const first = run(action, execute)
  try {
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    access.mockClear()
    const caller = new AbortController()
    const queued = Promise.allSettled([run(action, execute, caller.signal)])
    await vi.waitFor(() => expect(access).toHaveBeenCalled())
    caller.abort()
    expect(execute).toHaveBeenCalledOnce()
    expect(await queued).toMatchObject([{ status: 'rejected' }])
  } finally {
    resume()
    await first
  }
  expect(execute).toHaveBeenCalledOnce()
})
