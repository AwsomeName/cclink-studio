import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileService } from '../../src/main/fs/file-service'
import {
  assertMarkdownMoveDrafts,
  useEditorStore as store,
} from '../../src/renderer/src/stores/editor-store'
import { useSettingsStore as settings } from '../../src/renderer/src/stores/settings-store'
import {
  startMarkdownAutosave,
  flushMarkdownAutosaves,
} from '../../src/renderer/src/features/markdown/markdown-autosave'
import {
  beginWorkspaceStateRestore,
  endWorkspaceStateRestore,
} from '../../src/renderer/src/utils/workspace-state'
vi.mock('electron', () => ({ app: { getPath: () => root }, shell: { trashItem: vi.fn() } }))
let root: string, path: string, service: FileService, stop: (() => void) | undefined
const ed = store.getState()
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'md-transitions-'))
  path = join(root, 'test.md')
  service = new FileService({ getActiveWorkspace: () => root })
  vi.stubGlobal('window', { cclinkStudio: { fs: service } })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() })
  store.setState({ files: {}, pendingUpdates: [], markdownViewStates: {} })
  settings.setState({
    loading: false,
    settings: { ...settings.getInitialState().settings, markdownAutoSave: true },
  })
})
afterEach(async () => {
  stop?.()
  stop = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})
const state = () => store.getState().files[path]
for (const ext of ['md', 'markdown'])
  for (const edit of ['draft', 'empty'])
    for (const disk of ['same', 'replace', 'delete'])
      for (const mode of ['manual', 'auto'])
        for (const session of ['live', 'restored']) {
          it(['S01', ext, edit, disk, mode, session].join(' '), async () => {
            path = join(root, 'test.' + ext)
            await writeFile(path, 'v1')
            await ed.openFile(path)
            const content = edit === 'empty' ? '' : '中文 🐈\r\n\r\n# draft'
            ed.updateContent(path, content)
            if (disk !== 'same') {
              await writeFile(join(root, 'new'), 'v2')
              if (disk === 'replace') await rename(join(root, 'new'), path)
              else await rename(path, join(root, 'gone'))
            }
            if (session === 'restored') {
              const value = JSON.parse(JSON.stringify({ files: store.getState().files }))
              store.setState({ files: {} })
              beginWorkspaceStateRestore()
              try {
                ed.hydrateFromWorkspaceState(value)
              } finally {
                endWorkspaceStateRestore()
              }
            }
            if (mode === 'manual') await ed.saveFile(path)
            else {
              stop = startMarkdownAutosave()
              await flushMarkdownAutosaves()
            }
            expect(state().currentContent).toBe(content)
            expect(state().dirty).toBe(disk !== 'same')
            if (disk !== 'same') expect(state().externalContent).toBe(disk === 'delete' ? '' : 'v2')
            expect(await readFile(path, 'utf8').catch(() => null)).toBe(
              disk === 'same' ? content : disk === 'replace' ? 'v2' : null,
            )
          })
        }
function holdRead() {
  const read = service.readTextDocument.bind(service)
  let resume!: () => void, seen!: () => void
  const gate = new Promise<void>((r) => (resume = r))
  const started = new Promise<void>((r) => (seen = r))
  vi.spyOn(service, 'readTextDocument').mockImplementationOnce(async (p) => {
    const data = await read(p)
    seen()
    await gate
    return data
  })
  return { resume, started }
}
it.each(['save', 'watch', 'reopen'])(
  'S02 late watcher response after %s cannot rewind the editor',
  async (action) => {
    await writeFile(path, 'v1')
    await ed.openFile(path)
    if (action === 'watch') await writeFile(path, 'intermediate')
    const gate = holdRead()
    const pending = ed.checkExternalChange(path)
    await gate.started
    try {
      if (action === 'save') {
        ed.updateContent(path, 'v2')
        expect(await ed.saveFile(path)).toBe('saved')
      } else {
        await writeFile(path, 'v2')
        if (action === 'watch') await ed.checkExternalChange(path)
        else {
          ed.closeFile(path)
          await ed.openFile(path)
        }
      }
    } finally {
      gate.resume()
    }
    await pending
    expect(await readFile(path, 'utf8')).toBe('v2')
    expect([state().currentContent, state().savedContent, state().dirty]).toEqual([
      'v2',
      'v2',
      false,
    ])
  },
)
it('S03 explicit reload must not drop input made during the read', async () => {
  await writeFile(path, 'v1')
  await ed.openFile(path)
  ed.updateContent(path, 'draft')
  const gate = holdRead()
  const pending = ed.reloadFile(path)
  await gate.started
  ed.updateContent(path, 'draft-new')
  gate.resume()
  await pending.catch(() => {})
  expect(state().currentContent).toBe('draft-new')
  expect(state().dirty).toBe(true)
})
it('S04 active clean document receives a visible state after external deletion', async () => {
  await writeFile(path, 'v1')
  await ed.openFile(path)
  await rename(path, join(root, 'gone'))
  await ed.checkExternalChange(path).catch(() => {})
  expect(state().currentContent).toBe('v1')
  expect(Boolean(state().error || state().externalContent !== undefined)).toBe(true)
})
it('S05 repeated saves from one tab keep the latest content and clear dirty only after success', async () => {
  await writeFile(path, 'v1')
  await ed.openFile(path)
  const writes = []
  for (let n = 0; n < 20; n++) {
    ed.updateContent(path, '版本-' + n)
    writes.push(ed.saveFile(path))
  }
  await Promise.all(writes)
  expect(await readFile(path, 'utf8')).toBe('版本-19')
  expect(state().dirty).toBe(false)
})
it('S06 two paths to the same file cannot silently overwrite one another', async () => {
  const { symlink } = await import('node:fs/promises')
  await writeFile(path, 'v1')
  const alias = join(root, 'alias.md')
  await symlink(path, alias)
  await ed.openFile(path)
  await ed.openFile(alias)
  ed.updateContent(alias, 'alias')
  ed.updateContent(path, 'direct')
  await ed.saveFile(path)
  await ed.saveFile(alias).catch(() => {})
  expect(await readFile(path, 'utf8')).toBe('direct')
  expect(store.getState().files[alias].dirty).toBe(true)
})
it('S07 repeated metadata changes do not conflict with a real edit', async () => {
  await writeFile(path, 'v1')
  await ed.openFile(path)
  ed.updateContent(path, 'v2')
  for (let n = 0; n < 8; n++) {
    await writeFile(join(root, 'new'), 'v1')
    await rename(join(root, 'new'), path)
    expect(await ed.checkExternalChange(path)).toBe('same')
  }
  expect(await ed.saveFile(path)).toBe('saved')
  expect(await readFile(path, 'utf8')).toBe('v2')
})

it.each(['dirty', 'conflict', 'changedAfterQuery', 'otherTab', 'diskRace'])(
  'S08 assistant write with %s',
  async (scenario) => {
    const { EditorToolModule } = await import('../../src/main/mcp/modules/editor')
    const other = join(root, 'other.md')
    await writeFile(path, 'v1')
    await writeFile(other, 'neighbor')
    await ed.openFile(path)
    if (scenario === 'otherTab') {
      await ed.openFile(other)
      ed.updateContent(other, 'other draft')
    }
    if (scenario === 'dirty' || scenario === 'conflict') {
      ed.updateContent(path, 'user')
      if (scenario === 'conflict') {
        await writeFile(path, 'external')
        await ed.checkExternalChange(path)
      }
    }
    const win = {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, req: { id: string }) => {
          if (channel !== 'editor:sessionStateRequest') return
          const status = {
            open: true,
            dirty: state().dirty,
            conflict: state().externalContent !== undefined,
          }
          queueMicrotask(() => mod.resolveOperation(req.id, status))
        },
      },
    }
    const mod = new EditorToolModule(win as unknown as import('electron').BrowserWindow, service)
    const read = service.readTextDocument.bind(service)
    if (['changedAfterQuery', 'diskRace'].includes(scenario)) {
      vi.spyOn(service, 'readTextDocument').mockImplementationOnce(async (p) => {
        const snap = await read(p)
        if (scenario === 'changedAfterQuery') ed.updateContent(path, 'late user edit')
        else await writeFile(path, 'external')
        return snap
      })
    }
    const run = mod.execute('editor_write', { filePath: path, content: 'assistant' })
    if (scenario === 'otherTab') {
      await run
      expect(await readFile(path, 'utf8')).toBe('assistant')
      expect(store.getState().files[other].currentContent).toBe('other draft')
    } else if (scenario === 'changedAfterQuery') {
      await run.catch(() => {})
      await ed.checkExternalChange(path)
      expect(state().currentContent).toBe('late user edit')
      if ((await readFile(path, 'utf8')) === 'assistant')
        expect(state().externalContent).toBe('assistant')
    } else {
      await expect(run).rejects.toThrow(
        scenario === 'diskRace' ? 'EDITOR_DISK_CHANGED' : 'EDITOR_SESSION_DIRTY',
      )
      expect(await readFile(path, 'utf8')).toBe(scenario === 'dirty' ? 'v1' : 'external')
    }
    expect(await readFile(other, 'utf8')).toBe('neighbor')
  },
)
it('S09 invalid UTF8 must not be silently converted on an unrelated edit', async () => {
  const initial = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 10, 10, 65])
  await writeFile(path, initial)
  await ed.openFile(path)
  if (!state().error) {
    ed.updateContent(path, state().currentContent + 'B')
    await ed.saveFile(path).catch(() => {})
  }
  const now = await readFile(path)
  expect(now.subarray(0, initial.length)).toEqual(initial)
})

it('S10 same version restored after external rename clears only the missing-file conflict', async () => {
  await writeFile(path, 'unchanged')
  await ed.openFile(path)
  const other = join(root, 'temp')
  await rename(path, other)
  expect(await ed.checkExternalChange(path)).toBe('conflict')
  ed.updateContent(path, 'my draft')
  await rename(other, path)
  expect(await ed.checkExternalChange(path)).toBe('same')
  expect(state().externalContent).toBeUndefined()
  expect(state().currentContent).toBe('my draft')
  expect(state().dirty).toBe(true)
})

it('S11 stale conflicting read cannot win over a newer watcher for a dirty draft', async () => {
  await writeFile(path, 'v1')
  await ed.openFile(path)
  ed.updateContent(path, 'keep me')
  await writeFile(path, 'v2')
  const gate = holdRead()
  const pending = ed.checkExternalChange(path)
  await gate.started
  try {
    await writeFile(path, 'v3')
    expect(await ed.checkExternalChange(path)).toBe('conflict')
  } finally {
    gate.resume()
  }
  await pending
  expect(state()).toMatchObject({ externalContent: 'v3', currentContent: 'keep me', dirty: true })
})

it('S12 a second dirty document can be the only reference to a companion folder', async () => {
  const other = join(root, 'other.md')
  await writeFile(other, 'empty')
  await ed.openFile(other)
  ed.updateContent(other, '![draft](test.assets/new.png)')
  expect(() => assertMarkdownMoveDrafts(path, store.getState().files)).toThrow('共享引用')
  ed.updateContent(other, '![draft](other.assets/new.png)')
  expect(() => assertMarkdownMoveDrafts(path, store.getState().files)).not.toThrow()
})
