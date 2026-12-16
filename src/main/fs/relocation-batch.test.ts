import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FileService } from './file-service'
import type { BatchHooks } from './relocation-batch'
import type { FsFileRelocationMove } from '../../shared/ipc/fs'
import { EditorToolModule } from '../mcp/modules/editor'
import { editorIpcEvents } from '../../shared/ipc/editor'
import type { BrowserWindow } from 'electron'
import { AgentToolAuthorizationBroker } from '../agent-core/tools/agent-tool-authorization-broker'

vi.mock('electron', () => ({ app: { isPackaged: false }, shell: {} }))
let dir: string, root: string, service: FileService
const context = () => ({
  trustedWorkspace: { kind: 'local' as const, rootPath: root, workspaceKey: root },
})
const path = (name: string) => join(root, name)
const move = (sourcePath: string, targetPath: string) => ({ sourcePath, targetPath })
const prepare = vi.fn(async () => {})
function run(moves: FsFileRelocationMove[], hooks: BatchHooks = { prepare }, createParents = true) {
  return service.withAccess(context(), () =>
    service.relocateEntries({ moves, createParents }, hooks),
  )
}
const directories = (paths: string[]) =>
  service.withAccess(context(), () => service.mkdirEntries({ paths }))

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'studio-file-move-')))
  root = join(dir, 'workspace')
  await mkdir(root)
  service = new FileService({
    getActiveWorkspace: () => null,
    relocationJournalPath: join(dir, 'journal.json'),
  })
  await writeFile(path('first'), 'first')
  await writeFile(path('second'), 'second')
  prepare.mockClear()
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true })
})

it('preflights mkdir, including non-directories, protected paths and intermediate links', async () => {
  await expect(directories(['new', 'first/child'])).rejects.toThrow(/ENOTDIR/)
  await expect(directories(['new', 'first'])).rejects.toThrow(/ENOTDIR|EEXIST/)
  await symlink(dir, path('outside'))
  await expect(directories(['new', 'outside/escaped'])).rejects.toThrow(/OUTSIDE_WORKSPACE/)
  await expect(directories(['new', '.git/sub'])).rejects.toThrow(/PROTECTED_PATH/)
  expect(await readdir(root)).not.toContain('new')
  await mkdir(path('existing'))
  expect(await directories(['existing', 'a/b', 'a', 'a/b'])).toEqual({
    success: true,
    created: [path('a'), path('a/b')],
    alreadyExisted: [path('existing')],
  })
})
it.each([
  [[move('first', 'dest'), move('first', 'other')], 'EINVAL'],
  [[move('first', 'dest'), move('second', 'dest')], 'EEXIST'],
  [[move('folder', 'dest'), move('folder/child', 'other')], 'EINVAL'],
  [[move('folder', 'folder/new')], 'EINVAL'],
  [[move('.', 'new')], 'EINVAL'],
  [[move('first', '../out')], 'OUTSIDE_WORKSPACE'],
  [[move('first', '.git/config')], 'PROTECTED_PATH'],
  [[move('first', 'new/a'), move('second', 'first')], 'EEXIST'],
] as const)('rejects the entire invalid move plan %# before prepare', async (moves, code) => {
  await mkdir(path('folder'))
  await writeFile(path('folder/child'), 'child')
  await expect(run([...moves])).rejects.toThrow(code)
  expect(prepare).not.toHaveBeenCalled()
  expect(await readFile(path('first'), 'utf8')).toBe('first')
  expect(await readdir(root)).not.toContain('new')
})
it('rejects external symlink parents and moves even a dangling leaf link as an entry', async () => {
  await symlink(dir, path('alias'))
  await symlink(join(dir, 'missing'), path('broken'))
  await expect(run([move('first', 'alias/x')])).rejects.toThrow('OUTSIDE_WORKSPACE')
  await expect(run([move('first', 'broken')])).rejects.toThrow('EEXIST')
  await expect(run([move('broken', 'new/link')])).resolves.toMatchObject({
    moved: [{ kind: 'symlink' }],
  })
})
it('case-only rename uses the exact requested spelling and no-op paths have no journal', async () => {
  expect(await run([move('first', 'first')])).toMatchObject({ unchanged: [path('first')] })
  expect(await readdir(dir)).toEqual(['workspace'])
  await run([move('first', 'FIRST')])
  expect(await readdir(root)).toEqual(expect.arrayContaining(['FIRST', 'second']))
  expect(await readdir(root)).not.toContain('first')
})
it('moves managed Markdown assets including empty folders, preserving unmanaged links and legacy files', async () => {
  await mkdir(path('note.assets'))
  await mkdir(path('.assets/note'), { recursive: true })
  await writeFile(path('note.md'), '![pic](note.assets/x.png) [手册](manual.pdf)')
  await writeFile(path('note.assets/x.png'), 'img')
  await writeFile(path('.assets/note/legacy.png'), 'old')
  await expect(
    run([move('note.md', 'sub/new.md'), move('note.assets', 'sub/new.assets')]),
  ).rejects.toThrow(/\.assets/)
  await expect(run([move('note.md', 'sub/new.md')], { prepare }, false)).rejects.toThrow('ENOENT')
  const result = await run([move('note.md', 'sub/new.md')])
  expect(result.moved[0].companionMoves).toEqual([
    move(path('note.assets'), path('sub/new.assets')),
  ])
  expect(await readFile(path('sub/new.md'), 'utf8')).toBe(
    '![pic](new.assets/x.png) [手册](manual.pdf)',
  )
  expect(await readFile(path('.assets/note/legacy.png'), 'utf8')).toBe('old')
  expect(await readFile(path('sub/new.assets/x.png'), 'utf8')).toBe('img')
})
it('keeps Markdown bytes unchanged when a move into another folder leaves asset links valid', async () => {
  const original = '# 方案\n\n![示意](方案.assets/diagram.png)\n'
  await mkdir(path('方案.assets'))
  await writeFile(path('方案.md'), original)
  await writeFile(path('方案.assets/diagram.png'), 'img')
  await run([move('方案.md', '文档/方案.md')])
  expect(await readFile(path('文档/方案.md'), 'utf8')).toBe(original)
  expect(await readFile(path('文档/方案.assets/diagram.png'), 'utf8')).toBe('img')
})
it('detects a target created after preflight and restores exact Markdown bytes and directories', async () => {
  const original = '![pic](note.assets/x.png)\r\n'
  await mkdir(path('note.assets'))
  await writeFile(path('note.assets/x.png'), 'bytes')
  await writeFile(path('note.md'), original)
  await expect(
    run([move('note.md', 'a/b/new.md'), move('second', 'late')], {
      prepare: async () => writeFile(path('late'), 'mine'),
    }),
  ).rejects.toThrow(/MOVE_ROLLED_BACK: .*EEXIST/)
  expect(await readFile(path('late'), 'utf8')).toBe('mine')
  expect(await readFile(path('note.md'), 'utf8')).toBe(original)
  expect(await readFile(path('note.assets/x.png'), 'utf8')).toBe('bytes')
  expect(await readdir(root)).not.toContain('a')
  expect(
    await service.withAccess(context(), () => service.listPendingFileRelocations(root)),
  ).toEqual([])
})
it('reports actual locations and keeps a conflict if rollback would overwrite a new source', async () => {
  const relocate = service.relocateMarkdownDocument.bind(service)
  vi.spyOn(service, 'relocateMarkdownDocument').mockImplementation(async (...args) => {
    const result = await relocate(...args)
    await writeFile(path('first'), 'new owner')
    await writeFile(path('late'), 'racer')
    return result
  })
  await writeFile(path('note.md'), 'note')
  await expect(
    run([move('first', 'moved'), move('note.md', 'new.md'), move('second', 'late')]),
  ).rejects.toThrow(/MOVE_PARTIAL_ROLLBACK_FAILED.*sourceExists.*true.*targetExists.*true/)
  expect(await readFile(path('first'), 'utf8')).toBe('new owner')
  expect(await readFile(path('moved'), 'utf8')).toBe('first')
  expect(
    await service.withAccess(context(), () => service.listPendingFileRelocations(root)),
  ).toMatchObject([{ state: 'conflict' }])
})

function editorFixture(options: { dirty?: string[]; silent?: boolean; deferred?: boolean } = {}) {
  const send = vi.fn((channel: string, request: { id: string }) => {
    queueMicrotask(() => {
      if (channel === editorIpcEvents.relocationPrepareRequest && !options.silent)
        module.resolveOperation(request.id, {
          id: request.id,
          ok: !options.dirty,
          lockId: request.id,
          dirtyPaths: options.dirty,
        })
      if (channel === editorIpcEvents.relocationCommitRequest)
        module.resolveOperation(request.id, {
          id: request.id,
          applied: !options.deferred,
          deferredToRecovery: options.deferred,
        })
    })
  })
  const module = new EditorToolModule(
    { webContents: { send }, isDestroyed: () => false } as unknown as BrowserWindow,
    service,
  )
  return { module, send }
}
it('resolves relative paths, hands off the lock to commit and defers inactive workspace projection', async () => {
  const { module, send } = editorFixture({ deferred: true })
  await module.execute('editor_mkdir', { paths: ['folder'] }, context())
  const result = await module.execute(
    'editor_move',
    { moves: [move('first', 'folder/first')] },
    context(),
  )
  expect(result).toMatchObject({ projection: 'deferred-to-recovery' })
  expect(send).toHaveBeenCalledWith(
    editorIpcEvents.relocationPrepareRequest,
    expect.objectContaining({ sourcePaths: [path('first')], targetPaths: [path('folder/first')] }),
  )
  expect(send).not.toHaveBeenCalledWith(editorIpcEvents.relocationAbort, expect.anything())
  expect(
    await service.withAccess(context(), () => service.listPendingFileRelocations(root)),
  ).toHaveLength(1)
})
it('dirty and unresponsive renderers fail closed before disk mutation', async () => {
  await expect(
    editorFixture({ dirty: [path('first')] }).module.execute(
      'editor_move',
      { moves: [move('first', 'next')] },
      context(),
    ),
  ).rejects.toThrow('EDITOR_SESSION_DIRTY')
  vi.useFakeTimers()
  const { module, send } = editorFixture({ silent: true })
  const pending = expect(
    module.execute('editor_move', { moves: [move('first', 'next')] }, context()),
  ).rejects.toThrow('EDITOR_SESSION_UNKNOWN')
  await vi.waitFor(() => expect(send).toHaveBeenCalled())
  await vi.advanceTimersByTimeAsync(5100)
  await pending
  expect(await readFile(path('first'), 'utf8')).toBe('first')
})
it('cancelling a Run after its first rename restores the source and releases its renderer lock', async () => {
  const controller = new AbortController()
  await writeFile(path('note.md'), 'note')
  const relocate = service.relocateMarkdownDocument.bind(service)
  vi.spyOn(service, 'relocateMarkdownDocument').mockImplementation(async (...args) => {
    const value = await relocate(...args)
    controller.abort()
    return value
  })
  const { module, send } = editorFixture()
  await expect(
    module.execute(
      'editor_move',
      { moves: [move('note.md', 'new/n.md'), move('first', 'next')] },
      { ...context(), abortSignal: controller.signal },
    ),
  ).rejects.toThrow('MOVE_ROLLED_BACK')
  expect(await readdir(root)).not.toContain('new')
  expect(await readFile(path('note.md'), 'utf8')).toBe('note')
  expect(send).toHaveBeenCalledWith(editorIpcEvents.relocationAbort, expect.anything())
})
it('applies the four authorization modes to a single, six-entry, large directory and diary move', async () => {
  const { module } = editorFixture()
  await expect(
    module.getExecutionPolicy('editor_move', { moves: [move('.', 'renamed')] }, context()),
  ).rejects.toThrow('EINVAL')
  await mkdir(path('empty-dirs'))
  for (let i = 0; i < 20; i++) await mkdir(path('empty-dirs/' + i))
  const emptyDirectories = { moves: [move('empty-dirs', 'sub/empty-dirs')] }
  expect(await module.getExecutionPolicy('editor_move', emptyDirectories, context())).toMatchObject(
    {
      requireConfirmation: false,
    },
  )
  await mkdir(path('large'))
  for (let i = 0; i < 20; i++) await writeFile(path('large/' + i), 'x')
  await mkdir(path('diary/2026/12'), { recursive: true })
  await mkdir(path('.cclink-studio'))
  const { workspaceSettingsPath } = await import('../../shared/workspace-settings')
  await writeFile(
    path(workspaceSettingsPath),
    JSON.stringify({
      version: 1,
      name: 'test',
      type: 'diary',
      diary: { directory: 'diary', timezone: 'Asia/Shanghai' },
    }),
  )
  await writeFile(path('diary/2026/12/1207_周一.md'), 'entry')
  const cases = [
    [move('first', 'new')],
    Array.from({ length: 6 }, (_, i) => move('large/' + i, 'new/' + i)),
    [move('large', 'sub/large')],
    [move('diary/2026/12/1207_周一.md', 'entry.md')],
  ]
  for (const [index, moves] of cases.entries()) {
    const params = { moves }
    const policy = await module.getExecutionPolicy('editor_move', params, context())
    for (const mode of ['auto', 'auto-except-destructive', 'categorized', 'strict'] as const) {
      const confirm = vi.fn(async () => false)
      const broker = new AgentToolAuthorizationBroker({
        getMode: () => mode,
        needsConfirmation: () => mode === 'strict' || mode === 'categorized',
        requestConfirmation: confirm,
      })
      const answer = await broker.authorizeInternalTool({
        context: context(),
        toolName: 'editor_move',
        params,
        annotations: { readOnlyHint: false, destructiveHint: false },
        executionPolicy: policy,
      })
      const guarded = index > 0
      expect(answer.behavior).toBe(
        guarded || mode === 'strict' || mode === 'categorized' ? 'deny' : 'allow',
      )
      if (guarded && mode === 'auto') {
        expect(confirm).not.toHaveBeenCalled()
        expect(answer.reason).toContain('AI 审核拒绝')
      } else if (guarded)
        expect(confirm).toHaveBeenCalledWith(
          expect.objectContaining({ allowAlways: false, guard: expect.any(String) }),
        )
    }
  }
})

it('rejects scheduling files behind intermediate links and disallows scheduled mutations', async () => {
  await mkdir(path('etc/cron.d'), { recursive: true })
  await symlink(path('etc/cron.d'), path('alias'))
  const { module } = editorFixture()
  await expect(
    module.execute('editor_move', { moves: [move('first', 'alias/job')] }, context()),
  ).rejects.toThrow('NATIVE_SCHEDULING_FILE_BLOCKED')
  const broker = new AgentToolAuthorizationBroker({
    needsConfirmation: () => false,
    requestConfirmation: async () => true,
  })
  for (const toolName of ['editor_move', 'editor_mkdir']) {
    const answer = await broker.authorizeInternalTool({
      toolName,
      params: {},
      context: {
        ...context(),
        scheduledTaskPolicy: {
          origin: 'scheduled-task',
          taskId: 'task',
          runId: 'run',
          taskRevision: 1,
          workspaceRoot: root,
          readRoots: [root],
          allowedTools: ['editor_list', 'editor_read'],
        },
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      executionPolicy: null,
    })
    expect(answer.behavior).toBe('deny')
  }
})
it('bounds and redacts the first eight mappings in the card', async () => {
  const { summarizeToolConfirmation } = await import('../mcp/tool-confirmation-summary')
  const moves = Array.from({ length: 16 }, (_, i) => move(path('source' + i), path('target/' + i)))
  const rows = summarizeToolConfirmation('editor_move', { moves, summary: '按类型整理' }, root, {
    directories: 1,
    missing: [path('target')],
  })
  expect(rows.length).toBeLessThanOrEqual(16)
  expect(rows.filter((row) => row.monospace)).toHaveLength(8)
  expect(JSON.stringify(rows)).not.toContain(root)
  expect(rows.map((row) => row.value).join(' ')).toContain('./source7 → ./target/7')
  expect(rows.at(-1)?.value).toContain('8 项')
})

it('keeps live prepared batches out of restart recovery and rejects overlapping UI journal entries', async () => {
  let started!: () => void
  let resume!: () => void
  const gate = new Promise<void>((resolve) => {
    started = resolve
  })
  const wait = new Promise<void>((resolve) => {
    resume = resolve
  })
  await writeFile(path('note.md'), 'note')
  const relocate = service.relocateMarkdownDocument.bind(service)
  vi.spyOn(service, 'relocateMarkdownDocument').mockImplementation(async (...args) => {
    started()
    await wait
    return relocate(...args)
  })
  const job = run([move('note.md', 'moved.md')])
  await gate
  try {
    await service.withAccess(context(), async () => {
      expect(await service.listPendingFileRelocations(root)).toEqual([])
      await expect(
        service.beginFileRelocation({
          operationId: 'file-relocation-200-1',
          workspacePath: root,
          moves: [move(path('note.md'), path('ui.md'))],
        }),
      ).rejects.toThrow('EBUSY')
    })
  } finally {
    resume()
    await job
  }
})
it('a damaged journal denies moves but permits mkdir', async () => {
  await writeFile(join(dir, 'journal.json'), '{"version":1,"entries":[{}]}')
  await expect(run([move('first', 'absent/new')])).rejects.toThrow(
    'FILE_RELOCATION_JOURNAL_DAMAGED',
  )
  expect(await readdir(root)).not.toContain('absent')
  expect(await directories(['safe'])).toMatchObject({ created: [path('safe')] })
})
