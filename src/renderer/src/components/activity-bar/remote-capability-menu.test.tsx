// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { defaultCapabilities, readCapabilities } from '../../stores/capability-layout'
import { useTabStore, useUIStore, useWorkspaceStore } from '../../stores'
import { GoogleDriveSettings } from '../settings/GoogleDriveSettings'
import { useCustomNavigation } from '../../features/personal-app/custom-navigation'
import { ActivityBar } from './ActivityBar'

const local = localWorkspaceRef('/project')
const remote = remoteWorkspaceRef({ endpointId: 'host', workspaceId: 'demo', path: local.path })
const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
const all = () => act(() => container.querySelector<HTMLButtonElement>('.activity-all')!.click())
const tile = (id: string) =>
  document.querySelector<HTMLButtonElement>(`.cap-directory [data-capability="${id}"]`)!
const ids = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>('.cap-directory [data-capability]'),
    (el) => el.dataset.capability,
  ).sort()

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('cclinkStudio', {
    cloudStorage: {
      query: vi
        .fn()
        .mockResolvedValue({ ok: true, status: { connected: true, usage: '0', limit: '100' } }),
      onChanged: vi.fn(() => vi.fn()),
    },
    scheduledTasks: {
      inspect: vi.fn().mockResolvedValue({ tasks: [{ latestRun: { status: 'running' } }] }),
      onChanged: vi.fn(() => vi.fn()),
    },
    projectAffair: {
      listProjectAffairs: vi.fn().mockResolvedValue({ success: true, data: [] }),
      onChanged: vi.fn(() => vi.fn()),
    },
  })
  document.body.append(container)
  root = createRoot(container)
  useWorkspaceStore.setState({ activeWorkspaceRef: remote })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useUIStore.setState(useUIStore.getInitialState(), true)
  useCustomNavigation.setState(useCustomNavigation.getInitialState(), true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('matches both local project catalogs without subscribing to local services remotely', async () => {
  const { cloudStorage, scheduledTasks, projectAffair } = window.cclinkStudio
  useCustomNavigation.setState({
    current: {
      root: local.path,
      instance: 'app',
      generation: 1,
      busy: false,
      go: vi.fn(),
      serviceAction: vi.fn(),
      state: {
        service: {
          hash: 'demo',
          publisher: 'test',
          size: 1,
          received: 1,
          cached: true,
          running: true,
          granted: true,
        },
      },
    },
  })
  await act(async () => root.render(<ActivityBar />))
  all()
  const remoteIds = ids()
  expect(remoteIds.length).toBeGreaterThan(0)
  expect(cloudStorage.query).not.toHaveBeenCalled()
  expect(cloudStorage.onChanged).not.toHaveBeenCalled()
  expect(scheduledTasks.inspect).not.toHaveBeenCalled()
  expect(scheduledTasks.onChanged).not.toHaveBeenCalled()
  expect(projectAffair.listProjectAffairs).not.toHaveBeenCalled()
  for (const type of ['general', 'electronics'] as const) {
    await act(async () => {
      useWorkspaceStore.setState({
        activeWorkspaceRef: local,
        settingsSnapshot: {
          workspacePath: local.path,
          status: 'saved',
          revision: null,
          settings: { name: '项目', version: 1, type },
        },
      })
    })
    all()
    expect(ids()).toEqual(remoteIds)
    expect(tile('backend-hosting').querySelector('.hosting-running')).not.toBeNull()
    expect(tile('cloud-storage').querySelector('.hosting-running')).not.toBeNull()
    expect(tile('scheduled-tasks').querySelector('.activity-bar-badge')).not.toBeNull()
    act(() => useWorkspaceStore.setState({ activeWorkspaceRef: remote }))
    all()
    expect(ids()).toEqual(remoteIds)
    expect(tile('backend-hosting').querySelector('.hosting-running')).toBeNull()
    expect(tile('cloud-storage').querySelector('.hosting-running')).toBeNull()
    expect(tile('scheduled-tasks').querySelector('.activity-bar-badge')).toBeNull()
  }
  expect(cloudStorage.query).toHaveBeenCalledTimes(2)
  expect(cloudStorage.onChanged).toHaveBeenCalledTimes(2)
  for (const subscription of vi.mocked(cloudStorage.onChanged).mock.results)
    expect(subscription.value).toHaveBeenCalledOnce()
})

it('keeps global Drive settings available without showing the account badge remotely', async () => {
  await act(async () =>
    root.render(
      <>
        <ActivityBar />
        <GoogleDriveSettings
          busy={false}
          writable
          setBusy={vi.fn()}
          setDirty={vi.fn()}
          refresh={vi.fn()}
        />
      </>,
    ),
  )
  expect(container.querySelector('.connections-status')?.textContent).toBe('已连接')
  all()
  expect(tile('cloud-storage').querySelector('.hosting-running')).toBeNull()
})

it('keeps disabled search hits inert through layout migration, dragging and reset', async () => {
  const old = ['video-creation', 'writing', 'cloud-storage', 'longterm', 'apps', 'services']
  const capabilities = readCapabilities({ legacy: true, visible: old, order: old })
  useUIStore.setState({ capabilities, activePanel: 'files' })
  const write = vi.spyOn(useUIStore.getState(), 'setCapabilityLayout')
  const tabs = useTabStore.getState().tabs
  await act(async () => root.render(<ActivityBar />))
  all()
  const input = document.querySelector<HTMLInputElement>('.cap-directory input')!
  for (const id of capabilities.visible.filter((id) => id !== 'frontend-hosting')) {
    const row = tile(id).closest<HTMLElement>('.cap-row')!
    expect(row.draggable).toBe(false)
    expect(row.querySelector('.cap-grip, .cap-move')).toBeNull()
    act(() => {
      row.dispatchEvent(new Event('dragstart', { bubbles: true }))
      tile('files').dispatchEvent(new Event('drop', { bubbles: true }))
    })
  }
  for (const id of ['video-creation', 'writing', 'cloud-storage']) {
    const label = tile(id).getAttribute('aria-label')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, label)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(ids()).toEqual([id])
    const item = tile(id)
    const pin = item.closest('.cap-row')!.querySelector<HTMLButtonElement>('.cap-pin')!
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      item.click()
      pin.click()
      item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
    })
    expect(useContextMenuStore.getState().open).toBe(false)
    expect(write).not.toHaveBeenCalled()
    expect(useUIStore.getState().capabilities).toEqual(capabilities)
    act(() => document.querySelector<HTMLButtonElement>('.cap-search-clear')!.click())
  }
  act(() => document.querySelector<HTMLButtonElement>('.cap-reset')!.click())
  expect(write).toHaveBeenCalledExactlyOnceWith(defaultCapabilities())
  expect(useUIStore.getState().capabilities).toEqual(defaultCapabilities())
  for (const id of capabilities.visible)
    expect(tile(id).dataset.pinned).toBe(String(id === 'frontend-hosting'))
  expect(useUIStore.getState().activePanel).toBe('files')
  expect(useTabStore.getState().tabs).toBe(tabs)
})
