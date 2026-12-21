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
