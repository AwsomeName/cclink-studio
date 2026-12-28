import { afterEach, expect, it, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import {
  reconcileFixedWorkspacePage,
  registerSettingsWorkspaceDriver,
  useAppPageStore,
  waitForSettingsNavigationIdle,
} from './app-page-store'

const app = useAppPageStore.getState
const origin = localWorkspaceRef('/project')
afterEach(async () => {
  await waitForSettingsNavigationIdle()
  registerSettingsWorkspaceDriver(null)
  useAppPageStore.setState(useAppPageStore.getInitialState(), true)
})

it('returns to the captured project when the user toggles memory during activation', async () => {
  let finish!: (opened: boolean) => void
  const activation = new Promise<boolean>((resolve) => {
    finish = resolve
  })
  const restoreReturnWorkspace = vi.fn(async () => true)
  registerSettingsWorkspaceDriver({
    canDriveWorkspace: () => true,
    captureReturnTarget: () => origin,
    openFixedWorkspace: () => activation,
    restoreReturnWorkspace,
  })
  app().openMemory()
  await Promise.resolve()
  expect(app().page).toBe('workbench')
  expect(app().memoryReturnTarget).toEqual(origin)
  app().showWorkbench()
  reconcileFixedWorkspacePage('memory', 'workbench')
  finish(true)
  await waitForSettingsNavigationIdle()
  expect(restoreReturnWorkspace).toHaveBeenCalledExactlyOnceWith(origin)
  expect(app().page).toBe('workbench')
  expect(app().memoryReturnTarget).toBeUndefined()
})

it('keeps the source on failed entry and retains the return target on failed exit', async () => {
  const open = vi.fn(async () => false)
  registerSettingsWorkspaceDriver({
    canDriveWorkspace: () => true,
    captureReturnTarget: () => origin,
    openFixedWorkspace: open,
    restoreReturnWorkspace: async () => false,
  })
  app().openMemory()
  await waitForSettingsNavigationIdle()
  expect(app().page).toBe('workbench')
  expect(app().memoryReturnTarget).toBeUndefined()
  open.mockResolvedValue(true)
  app().openMemory('note')
  await waitForSettingsNavigationIdle()
  expect(app().memoryFocusNoteId).toBe('note')
  app().showWorkbench()
  await waitForSettingsNavigationIdle()
  expect(app()).toMatchObject({
    page: 'memory',
    settingsIntent: 'memory',
    memoryReturnTarget: origin,
  })
  reconcileFixedWorkspacePage('workbench', 'memory')
  expect(app().memoryReturnTarget).toBeUndefined()
  expect(app().page).toBe('workbench')
})

it('preserves the actual memory origin when a queued settings activation fails', async () => {
  const memory = localWorkspaceRef('/memory')
  let active = origin
  const restoreReturnWorkspace = vi.fn(async () => {
    active = origin
    return true
  })
  let finish!: (opened: boolean) => void
  const activation = new Promise<boolean>((resolve) => {
    finish = resolve
  })
  registerSettingsWorkspaceDriver({
    canDriveWorkspace: () => true,
    captureReturnTarget: () => active,
    workspacePage: (ref = active) => (ref === memory ? 'memory' : 'workbench'),
    workspaceLabel: () => '项目',
    openFixedWorkspace: async (page) => {
      if (page === 'settings') return false
      active = memory
      return activation
    },
    restoreReturnWorkspace,
  })
  app().openMemory()
  await Promise.resolve()
  app().openSettings()
  finish(true)
  await waitForSettingsNavigationIdle()
  expect(app()).toMatchObject({
    page: 'memory',
    memoryReturnTarget: origin,
    memoryReturnLabel: '项目',
    settingsReturnTarget: undefined,
  })
  app().showWorkbench()
  await waitForSettingsNavigationIdle()
  expect(restoreReturnWorkspace).toHaveBeenCalledExactlyOnceWith(origin)
})
