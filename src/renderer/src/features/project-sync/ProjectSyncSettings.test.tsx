// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_GIT_SYNC_PREFS, type GitSyncEvent } from '@shared/git'
import { SyncRecords } from './GitSyncSections'
import { ProjectSyncSettings } from './ProjectSyncSettings'
import { loadProjectSync, useProjectSyncFocus } from './project-sync-view-state'

const path = '/example'
vi.mock('../../stores/workspace-store', () => ({
  useWorkspaceStore: (select: (s: unknown) => unknown) => select({ generation: 5 }),
}))
vi.mock('../../stores/git-store', () => ({
  useGitStore: (select: (s: unknown) => unknown) =>
    select({
      workspacePath: '/example',
      snapshot: { availability: 'available', branch: 'main', changes: [] },
    }),
}))
vi.mock('../workspace-open/workspace-home-navigation', () => ({}))
vi.mock('../workspace-open/open-diary-sync', () => ({}))
vi.mock('../workspace-open/project-tools', () => ({}))
vi.mock('../diagnostics/git-sync-diagnostic-report', () => ({}))
vi.mock('../workspace-open/diary-sync-state', () => ({}))
vi.mock('../../stores/tab-store', () => ({}))
vi.mock('../../stores/fs-store', () => ({}))
vi.mock('../workspace-open/DiarySyncChoice', () => ({}))
vi.mock('./ProjectSyncOptions', () => ({}))
vi.mock('./SyncRepository', () => ({}))

let node: HTMLDivElement
let root: ReturnType<typeof createRoot>
const events = vi.fn(async (): Promise<GitSyncEvent[]> => [])
const save = vi.fn(async (_path: string, prefs: typeof DEFAULT_GIT_SYNC_PREFS) => prefs)
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  events.mockReset()
  vi.stubGlobal('cclinkStudio', {
    workspaceState: { get: async () => ({ sections: {} }) },
    git: {
      listSyncEvents: events,
      previewProjectSync: async () => ({ workspacePath: path, gitManaged: true }),
      getSyncPrefs: async () => DEFAULT_GIT_SYNC_PREFS,
      setSyncPrefs: save,
    },
  })
  node = document.createElement('div')
  root = createRoot(node)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
it('honors manual toggles, opening again only for new failures or a new pause', async () => {
  const render = (revision: string, defaultOpen = false) =>
    act(async () =>
      root.render(<SyncRecords path={path} revision={revision} defaultOpen={defaultOpen} />),
    )
  await render('1')
  const details = node.querySelector('details')!
  const toggle = () => act(async () => details.querySelector('summary')!.click())
  expect(details.open).toBe(false)
  await toggle()
  await render('2')
  expect(details.open).toBe(true)
  await toggle()
  await render('3', true)
  expect(details.open).toBe(true)
  await toggle()
  await render('4', true)
  expect(details.open).toBe(false)
  const event: GitSyncEvent = {
    id: 'a',
    at: new Date().toISOString(),
    workspace: 'example',
    mode: 'project-sync',
    action: 'sync',
    durationMs: 1,
    outcome: 'failed',
  }
  events.mockResolvedValue([event])
  await render('5', true)
  expect(details.open).toBe(true)
  await toggle()
  await render('6', true)
  expect(details.open).toBe(false)
  events.mockResolvedValue([{ ...event, id: 'b', outcome: 'paused' }])
  await render('7', true)
  expect(details.open).toBe(true)
  await toggle()
  events.mockRejectedValueOnce(Error('读取失败'))
  await render('8')
  expect(details.open).toBe(true)
  expect(details.querySelector('[role=alert]')).not.toBeNull()
})
it('honors focus in this generation and persists both Git-managed preferences', async () => {
  await loadProjectSync(path)
  await act(async () => root.render(<ProjectSyncSettings path={path} />))
  const panel = node.querySelector<HTMLElement>('#project-sync')!
  panel.scrollIntoView = vi.fn()
  await act(async () => useProjectSyncFocus.setState({ generation: 4, request: 1 }))
  expect(panel.scrollIntoView).not.toHaveBeenCalled()
  for (const request of [2, 3])
    await act(async () => useProjectSyncFocus.setState({ generation: 5, request }))
  expect(panel.scrollIntoView).toHaveBeenCalledTimes(2)
  expect(panel.textContent).not.toContain('打开 Git 同步')
  for (const [label, value] of [
    ['自动检查远端更新', '15m'],
    ['提交前大改动提醒', '1000-50'],
  ]) {
    const select = panel.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!
    await act(async () => {
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  expect(save).toHaveBeenLastCalledWith(path, {
    ...DEFAULT_GIT_SYNC_PREFS,
    fetchInterval: '15m',
    commitWarning: '1000-50',
  })
})
