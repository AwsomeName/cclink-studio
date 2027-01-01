import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceStateService } from './workspace-state-service'
import { remoteWorkspaceRef, workspaceRefKey } from '../../shared/workspace-ref'

const paths = vi.hoisted(() => ({ home: '', userData: '' }))
vi.mock('electron', () => ({
  app: { getPath: (name: string) => (name === 'userData' ? paths.userData : paths.home) },
}))
let project: string
let note: string
let stateFile: string
async function load() {
  const service = new WorkspaceStateService()
  await service.loadState()
  return service
}
beforeEach(async () => {
  paths.home = await realpath(await mkdtemp(join(tmpdir(), 'local-tab-')))
  paths.userData = join(paths.home, 'studio')
  project = join(paths.home, 'project')
  note = join(paths.home, 'private.md')
  stateFile = join(paths.userData, 'workspace-state.json')
  await Promise.all([mkdir(project), mkdir(paths.userData), writeFile(note, 'note')])
})
afterEach(async () => {
  await rm(paths.home, { force: true, recursive: true, maxRetries: 5 })
})

it('keeps external tabs, history and drafts off the project disk, merges order and clears closed tabs', async () => {
  const service = await load()
  const ordinary = { id: 'a', type: 'editor', filePath: join(project, 'project.md') }
  const file = { id: 'b', type: 'editor', filePath: note, localExternal: true }
  const folder = {
    id: 'f',
    type: 'folder-browser',
    folderBrowser: { path: paths.home, showHidden: true },
  }
  const tabs = { tabs: [folder, ordinary, file], activeTabId: 'b' }
  await service.setSection(project, 'tabs', tabs)
  await service.setSection(project, 'editorDrafts', {
    files: { [note]: { dirty: true, currentContent: 'private draft' } },
  })
  await service.setSection(project, 'recentlyClosedTabs', {
    version: 1,
    batches: [{ entries: [{ ...file, tabType: 'editor' }] }],
  })
  const disk = await readFile(join(project, '.cclink-studio', 'state', 'unowned.json'), 'utf8')
  expect(disk).not.toContain(note)
  expect(disk).not.toContain('private draft')
  expect(disk).not.toContain('folder-browser')
  expect(JSON.parse(disk).snapshot.sections.tabs).toEqual({ tabs: [ordinary], activeTabId: 'a' })
  const restart = await load()
  const snapshot = await restart.getSnapshot(project)
  expect(snapshot.sections.tabs).toEqual(tabs)
  expect(snapshot.sections.editorDrafts).toMatchObject({
    files: { [note]: { currentContent: 'private draft' } },
  })
  expect((await restart.getWorkbenchSnapshot(project, 'other')).sections.tabs).toBeUndefined()
  await restart.setSection(project, 'tabs', { tabs: [ordinary], activeTabId: 'a' })
  expect((await (await load()).getSnapshot(project)).sections.tabs).toEqual({
    tabs: [ordinary],
    activeTabId: 'a',
  })
})

it.each(['cclink', 'codexhost', null] as const)(
  'keeps local files on device for %s and blocks replaced paths',
  async (transport) => {
    const workspaceRef = transport
      ? remoteWorkspaceRef({ endpointId: 'host', workspaceId: 'id', path: '/remote' }, transport)
      : { kind: 'global' as const }
    const key = workspaceRefKey(workspaceRef)
    const tab = { workspaceRef, id: 'b', type: 'editor', filePath: note, localExternal: true }
    const service = await load()
    await service.setSection(key, 'tabs', { tabs: [tab], activeTabId: 'b' }, 'one')
    const disk = JSON.parse(await readFile(stateFile, 'utf8'))
    expect(JSON.stringify(disk.workspaces)).not.toContain(note)
    expect(JSON.stringify(disk.localExternalTabs)).toContain(note)
    expect((await (await load()).getWorkbenchSnapshot(key, 'one')).sections.tabs).toMatchObject({
      tabs: [tab],
    })
    await rm(note)
    await symlink(stateFile, note)
    expect((await (await load()).getSnapshot(key, 'one')).sections.tabs).toMatchObject({
      tabs: [{ type: 'file-preview', localOpenError: expect.stringContaining('PROTECTED_PATH') }],
    })
  },
)

it('isolates nested project drafts even when a draft arrives before its tab', async () => {
  const service = await load()
  const child = join(project, 'child')
  await mkdir(child)
  const path = join(child, 'note.md')
  await writeFile(path, 'original')
  await service.setSection(child, 'tabs', { tabs: [], activeTabId: null })
  await service.setSection(project, 'editorDrafts', {
    files: { [path]: { dirty: true, currentContent: 'nested draft' } },
  })
  const disk = await readFile(join(project, '.cclink-studio', 'state', 'unowned.json'), 'utf8')
  expect(disk).not.toContain('nested draft')
  expect(disk).not.toContain(path)
  expect(await readFile(stateFile, 'utf8')).toContain('nested draft')
})

it('keeps a missing file draft through recovery and subsequent edits', async () => {
  const service = await load()
  const tab = { id: 'b', type: 'editor', filePath: note, localExternal: true }
  await service.setSection(project, 'tabs', { tabs: [tab], activeTabId: 'b' })
  await service.setSection(project, 'editorDrafts', {
    files: { [note]: { dirty: true, currentContent: 'keep this draft' } },
  })
  await rm(note)
  const restarted = await load()
  const snap = await restarted.getSnapshot(project)
  expect(snap.sections.tabs).toMatchObject({ tabs: [{ localOpenError: expect.any(String) }] })
  const drafts = snap.sections.editorDrafts as { files: Record<string, unknown> }
  expect(drafts.files[note]).toMatchObject({ currentContent: 'keep this draft' })
  await restarted.setSection(project, 'editorDrafts', {
    files: {
      ...drafts.files,
      [join(project, 'second.md')]: { dirty: true, currentContent: 'another edit' },
    },
  })
  expect((await (await load()).getSnapshot(project)).sections.editorDrafts).toMatchObject({
    files: { [note]: { currentContent: 'keep this draft' } },
  })
})

it('rechecks the sample and clears persisted errors on a safe return', async () => {
  const service = await load()
  const initial = { id: 'doc', type: 'editor', filePath: note, localExternal: true }
  const save = (tab: unknown) =>
    service.setSection(project, 'tabs', { tabs: [tab], activeTabId: 'doc' })
  const loadTab = async () =>
    ((await service.getSnapshot(project)).sections.tabs as { tabs: Record<string, unknown>[] })
      .tabs[0]
  await save(initial)
  await writeFile(note, Buffer.from([0, 65]))
  const binary = await loadTab()
  expect(binary).toMatchObject({
    type: 'file-preview',
    localPreviewReason: expect.stringContaining('二进制'),
  })
  await save(binary)
  await rm(note)
  const missing = await loadTab()
  expect(missing.localOpenError).toBeTruthy()
  await save(missing)
  await writeFile(note, 'returned')
  const restored = await loadTab()
  expect(restored).toMatchObject(initial)
  expect(restored.localOpenError).toBeUndefined()
  expect(restored.localPreviewReason).toBeUndefined()
})

it('rebinds a parent tab after registering its child, even when a private draft arrives first', async () => {
  const service = await load()
  const child = join(project, 'Nested')
  const path = join(child, 'child.md')
  await mkdir(child)
  await writeFile(path, 'disk')
  const tab = { id: 'doc', type: 'editor', filePath: path }
  const other = { id: 'other', type: 'editor', filePath: note, localExternal: true }
  const tabs = { tabs: [other, tab], activeTabId: tab.id }
  await service.setSection(project, 'tabs', tabs)
  await service.setSection(project, 'editorDrafts', {
    files: { [path]: { dirty: true, currentContent: 'old' } },
    markdownViewStates: { [path]: { scrollTop: 10 } },
  })
  await service.setSection(project, 'recentlyClosedTabs', {
    batches: [{ id: 'recent', entries: [{ tabType: 'editor', filePath: path }] }],
  })
  await service.setSection(child, 'tabs', { tabs: [], activeTabId: null })
  const restored = (await service.getSnapshot(project)).sections
  expect(restored.tabs).toMatchObject({
    tabs: [other, { ...tab, localExternal: true, matchedLocalRoot: child }],
    activeTabId: 'doc',
  })
  expect(restored.editorDrafts).toMatchObject({
    files: { [path]: { currentContent: 'old' } },
    markdownViewStates: { [path]: { scrollTop: 10 } },
  })
  expect(restored.recentlyClosedTabs).toMatchObject({
    batches: [{ entries: [{ localExternal: true, filePath: path }] }],
  })
  await service.setSection(project, 'editorDrafts', {
    files: { [path]: { dirty: true, currentContent: 'new private' } },
  })
  await service.setSection(project, 'tabs', tabs)
  const next = (await (await load()).getSnapshot(project)).sections
  expect(next.tabs).toMatchObject(restored.tabs as object)
  expect(next.editorDrafts).toMatchObject({ files: { [path]: { currentContent: 'new private' } } })
  expect(
    await readFile(join(project, '.cclink-studio', 'state', 'unowned.json'), 'utf8'),
  ).not.toContain(path)
})

it('recovers an already split legacy draft and refuses to follow a replacement link', async () => {
  const service = await load()
  const child = join(project, 'Nested')
  const path = join(child, 'legacy.md')
  await mkdir(child)
  await writeFile(path, 'disk')
  const tab = { id: 'legacy', type: 'editor', filePath: path }
  await service.setSection(project, 'tabs', { tabs: [tab], activeTabId: 'legacy' })
  const primary = join(project, '.cclink-studio', 'state', 'unowned.json')
  const old = await readFile(primary, 'utf8')
  await service.setSection(child, 'tabs', { tabs: [], activeTabId: null })
  await service.setSection(project, 'editorDrafts', {
    files: { [path]: { dirty: true, currentContent: 'unsaved' } },
  })
  // Before the fix, the tab was left in the project while the draft went to userData.
  await writeFile(primary, old)
  const restart = await load()
  const restored = (await restart.getSnapshot(project)).sections
  expect(restored.tabs).toMatchObject({
    tabs: [{ ...tab, localExternal: true }],
    activeTabId: tab.id,
  })
  expect(restored.editorDrafts).toMatchObject({ files: { [path]: { currentContent: 'unsaved' } } })
  await rm(path)
  await symlink(stateFile, path)
  const denied = (await restart.getSnapshot(project)).sections
  expect(denied.tabs).toMatchObject({
    tabs: [{ localOpenError: expect.stringContaining('PROTECTED') }],
  })
  expect(denied.editorDrafts).toMatchObject({ files: { [path]: { currentContent: 'unsaved' } } })
})

it('repartitions HTML and special formats without promoting an arbitrary outside tab', async () => {
  const service = await load()
  const child = join(project, 'nested')
  await mkdir(child)
  const page = join(child, 'view.html'),
    board = join(child, 'board.gtl'),
    work = join(child, 'run.work.md')
  for (const path of [page, board, work]) await writeFile(path, 'example')
  const tabs = [
    { id: 'view', type: 'browser', filePath: page },
    { id: 'source', type: 'editor', filePath: page },
    { id: 'work', type: 'project-document', filePath: work },
    {
      id: 'board',
      type: 'hardware-gerber',
      filePath: board,
      hardwareGerber: { workspacePath: project, packagePath: board },
    },
    { id: 'invalid', type: 'editor', filePath: note },
  ]
  await service.setSection(project, 'tabs', { tabs, activeTabId: 'source' })
  await service.setSection(project, 'browserTabs', { tabs: { view: { url: 'file://' + page } } })
  await service.setSection(child, 'tabs', { tabs: [], activeTabId: null })
  await service.setSection(project, 'layout', {})
  const snap = (await (await load()).getSnapshot(project)).sections
  expect(snap.tabs).toMatchObject({
    activeTabId: 'source',
    tabs: [
      { id: 'view', type: 'browser', localExternal: true },
      { id: 'source', type: 'editor', localExternal: true },
      { id: 'work', type: 'editor', localExternal: true },
      { id: 'board', type: 'file-preview', localPreviewReason: expect.stringContaining('多图层') },
      tabs[4],
    ],
  })
  expect((snap.tabs as { tabs: Record<string, unknown>[] }).tabs[4].localExternal).toBeUndefined()
  expect(snap.browserTabs).toMatchObject({ tabs: { view: { url: 'file://' + page } } })
  expect(
    await readFile(join(project, '.cclink-studio', 'state', 'unowned.json'), 'utf8'),
  ).not.toContain(child)
})

it('checks parked project and private drafts by owner and canonical spelling across a restart', async () => {
  const service = await load()
  const inside = join(project, 'é.md')
  await writeFile(inside, 'old')
  await service.setSection(
    project,
    'editorDrafts',
    {
      files: {
        [inside.normalize('NFD')]: { dirty: true, currentContent: 'inside' },
        [note]: { dirty: true, currentContent: 'outside' },
      },
    },
    'local:one',
  )
  const restored = await load()
  for (const path of [inside, note]) {
    expect(await restored.hasInactiveEditorDraft(path, 'local:two')).toBe(false)
    expect(await restored.hasInactiveEditorDraft(path, 'local:one')).toBe(true)
  }
  await restored.setActiveLocalWorkspace(project)
  expect(await restored.hasInactiveEditorDraft(note, 'local:one')).toBe(false)
  await restored.setSection(project, 'editorDrafts', { files: {} }, 'local:one')
  await restored.setActiveLocalWorkspace(null)
  expect(await restored.hasInactiveEditorDraft(inside, 'local:one')).toBe(false)
  expect(await restored.hasInactiveEditorDraft(note, 'local:one')).toBe(false)
})
