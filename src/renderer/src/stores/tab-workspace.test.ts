import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { parseOpenFileRequest } from '@shared/ipc/eda'
import type { TabType } from '../types'
import { useAppPageStore } from './app-page-store'
import { openAgentFileTab, useTabStore } from './tab-store'
import { useWorkspaceStore } from './workspace-store'
import { flushPendingWorkbenchTabWrites } from '../utils/workbench-tab-model'
import { setWorkspaceStateOwnerKey } from '../utils/workspace-state'

const air = localWorkspaceRef('/air')
const space = localWorkspaceRef('/space')
const focus = {
  id: 'focus',
  type: 'editor' as const,
  title: 'Focus',
  icon: 'F',
  workspaceRef: space,
}
const model = { type: 'model' as const, title: '装配.step', icon: 'M', filePath: '/air/装配.step' }
const allTypes = {
  'project-hub': 1,
  'frontend-hosting': 1,
  'backend-hosting': 1,
  'cloud-storage': 1,
  'workspace-frontend': 1,
  'custom-capability': 1,
  'workspace-progress': 1,
  promotion: 1,
  'app-development': 1,
  'workspace-home': 1,
  browser: 1,
  editor: 1,
  settings: 1,
  preview: 1,
  'file-preview': 1,
  'remote-desktop': 1,
  'folder-browser': 1,
  android: 1,
  model: 1,
  'product-shape': 1,
  part: 1,
  conversation: 1,
  'remote-conversation': 1,
  'hardware-gerber': 1,
  terminal: 1,
  'terminal-record': 1,
  'data-source-query': 1,
  'data-source-result': 1,
  'scheduled-task': 1,
  'web-resource': 1,
  'web-affair': 1,
  'article-publishing': 1,
  'remote-file': 1,
  'media-production': 1,
  'company-accounts': 1,
  'company-workspace': 1,
  'product-design': 1,
  'production-board': 1,
  'project-document': 1,
} satisfies Record<TabType, 1>

beforeEach(() => {
  useWorkspaceStore.getState().commitActiveWorkspace(space)
  setWorkspaceStateOwnerKey('local:test')
  useTabStore.setState({ tabs: [focus], activeTabId: focus.id })
  useAppPageStore.getState().openSettings('editor')
})
afterEach(() => {
  vi.unstubAllGlobals()
  setWorkspaceStateOwnerKey(null)
})

describe('workspace isolation', () => {
  it('restores only a single Drive view and validates its locator', () => {
    const store = useTabStore.getState()
    const tab = {
      ...focus,
      id: 'drive',
      type: 'cloud-storage' as const,
      driveView: { scope: 'studio', folderId: 'folder' },
    }
    store.hydrateFromWorkspaceState(
      { tabs: [tab, { ...tab, id: 'other' }], activeTabId: 'drive' },
      { workspaceRef: space },
    )
    expect(useTabStore.getState().tabs.filter((tab) => tab.type === 'cloud-storage')).toMatchObject(
      [{ id: 'drive', driveView: tab.driveView }],
    )
    store.hydrateFromWorkspaceState(
      { tabs: [{ ...tab, driveView: { ...tab.driveView, secret: true } }], activeTabId: 'drive' },
      { workspaceRef: space },
    )
    expect(useTabStore.getState().tabs.find((t) => t.id === 'drive')!.driveView).toBeUndefined()
  })
  it('deduplicates HTML capabilities and round-trips the reference on restore and undo', async () => {
    const store = useTabStore.getState()
    const item = {
      type: 'custom-capability' as const,
      title: 'demo',
      icon: '◇',
      capabilityId: 'demo',
    }
    store.openTab(item)
    store.openTab({ ...item, forceNew: true })
    const tabs = useTabStore.getState().tabs.filter((t) => t.type === item.type)
    expect(tabs).toHaveLength(1)
    const { captureClosedTabEntry } = await import('../features/tab-recovery/recently-closed-model')
    expect(captureClosedTabEntry(tabs[0], 0, undefined)).toMatchObject({
      snapshot: { capabilityId: 'demo' },
    })
    store.hydrateFromWorkspaceState(
      {
        tabs: [
          ...tabs,
          { ...tabs[0], id: 'duplicate' },
          { ...tabs[0], id: 'bad', capabilityId: '..' },
        ],
        activeTabId: tabs[0].id,
      },
      { workspaceRef: space },
    )
    expect(useTabStore.getState().tabs.filter((t) => t.type === item.type)).toHaveLength(1)
  })
  it.each(['codexhost', 'cclink'] as const)(
    'restores only the matching %s capability reference',
    async (transport) => {
      const ref = remoteWorkspaceRef(
        { endpointId: 'host', workspaceId: 'opaque', path: '/demo' },
        transport,
      )
      useWorkspaceStore.getState().commitActiveWorkspace(ref)
      const store = useTabStore.getState()
      const tab = {
        id: 'cc',
        type: 'custom-capability' as const,
        workspaceRef: ref,
        title: 'Demo',
        icon: '◇',
        capabilityId: 'demo',
      }
      store.hydrateFromWorkspaceState({ tabs: [tab], activeTabId: tab.id }, { workspaceRef: ref })
      expect(useTabStore.getState().tabs).toContainEqual(expect.objectContaining(tab))
      const { captureClosedTabEntry } =
        await import('../features/tab-recovery/recently-closed-model')
      expect(captureClosedTabEntry(tab, 0, undefined)?.snapshot?.capabilityId).toBe('demo')
      expect(
        captureClosedTabEntry({ ...tab, type: 'frontend-hosting' }, 0, undefined)?.tabType,
      ).toBe('frontend-hosting')
      expect(captureClosedTabEntry({ ...tab, type: 'backend-hosting' }, 0, undefined)).toBeNull()
      store.hydrateFromWorkspaceState(
        { tabs: [tab], activeTabId: tab.id },
        { workspaceRef: { ...ref, path: '/other' } },
      )
      expect(useTabStore.getState().tabs.some((t) => t.id === tab.id)).toBe(false)
    },
  )
  it.each(['wechat-inbox', 'agent-role', 'agent-profile'])(
    'drops retired %s without losing the remaining project tabs',
    (type) => {
      const legacy = {
        id: 'wx',
        type,
        title: '个人微信',
        icon: '微',
        workspaceRef: space,
      }
      useTabStore
        .getState()
        .hydrateFromWorkspaceState({ tabs: [focus, legacy], activeTabId: legacy.id })
      expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual([focus.id])
      expect(useTabStore.getState().activeTabId).toBe(focus.id)
    },
  )

  it('drops a retired owner tab while restoring the project order', () => {
    const legacy = { ...focus, id: 'old', type: 'owner', ownerAffair: { affairId: 'same' } }
    const order = {
      ...focus,
      type: 'project-document',
      id: 'order',
      filePath: '/space/交办/same/事务.md',
    }
    useTabStore
      .getState()
      .hydrateFromWorkspaceState({ tabs: [legacy, order], activeTabId: legacy.id })
    expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual([order.id])
    expect(useTabStore.getState().activeTabId).toBe(order.id)
  })

  it('keeps the active editor and its state across the independent WeChat page', () => {
    const before = useTabStore.getState()
    useAppPageStore.getState().openWechat()
    expect(useAppPageStore.getState().page).toBe('wechat')
    useAppPageStore.getState().showWorkbench()
    expect(useTabStore.getState().tabs).toBe(before.tabs)
    expect(useTabStore.getState().activeTabId).toBe(focus.id)
  })

  it.each(Object.keys(allTypes) as TabType[])(
    'rejects late %s requests before changing page, focus or tabs',
    (type) => {
      useTabStore
        .getState()
        .openTab({ type, title: 'foreign', icon: 'F', workspaceRef: air, forceNew: true })
      expect(useAppPageStore.getState().page).toBe('settings')
      expect(useTabStore.getState()).toMatchObject({ tabs: [focus], activeTabId: focus.id })
    },
  )

  it('discards legacy path-only events, sibling prefixes, traversal and missing source', () => {
    for (const payload of [
      model.filePath,
      { path: model.filePath },
      { workspaceKey: '/air', path: '/air-copy/a' },
      { workspaceKey: '/air', path: '/air/../space/a' },
    ])
      expect(parseOpenFileRequest(payload)).toBeNull()
    expect(parseOpenFileRequest({ workspaceKey: '/air', path: model.filePath })).toEqual({
      workspaceKey: '/air',
      path: model.filePath,
    })
    useTabStore.getState().openTab(model)
    expect(useTabStore.getState().activeTabId).toBe(focus.id)
  })

  it('never focuses, reuses or closes over a detached tab from another project', () => {
    const detached = {
      ...focus,
      type: 'project-document' as const,
      id: 'detached',
      workspaceRef: air,
      filePath: '/air/交办/same/事务.md',
    }
    useTabStore.setState({ tabs: [focus, detached] })
    useTabStore.getState().activateTab(detached.id)
    expect(useTabStore.getState().activeTabId).toBe(focus.id)
    useTabStore
      .getState()
      .openTab({ ...detached, workspaceRef: space, filePath: '/space/交办/same/事务.md' })
    const opened = useTabStore.getState().getActiveTab()!
    expect(opened.type).toBe('project-document')
    expect(opened.id).not.toBe(detached.id)
    expect(opened.workspaceRef).toEqual(space)
    useTabStore.getState().closeTab(opened.id)
    expect(useTabStore.getState().activeTabId).toBe(focus.id)
  })

  it('retries a concurrent source update without deleting its tabs or taking focus', async () => {
    const previous = { ...focus, workspaceRef: air }
    const projection = {
      workspaceKey: air.path,
      ownerKey: 'local:test',
      revision: 0,
      tabs: [],
      activeTabId: null,
    }
    const getProjection = vi
      .fn()
      .mockResolvedValueOnce(projection)
      .mockResolvedValue({ ...projection, revision: 1, tabs: [previous], activeTabId: previous.id })
    const applyDelta = vi
      .fn()
      .mockResolvedValueOnce({ success: false, error: { code: 'stale-revision' } })
      .mockImplementation(async (delta) => ({
        success: true,
        projection: {
          ...projection,
          tabs: [previous, ...delta.upserts],
          activeTabId: delta.activeTabId,
          revision: 2,
        },
      }))
    vi.stubGlobal('window', { cclinkStudio: { workbenchTabs: { getProjection, applyDelta } } })
    openAgentFileTab(model, air.path)
    openAgentFileTab(model, air.path)
    await flushPendingWorkbenchTabWrites()
    expect(applyDelta).toHaveBeenCalledTimes(2)
    expect(applyDelta.mock.calls[1][0]).toMatchObject({
      workspaceKey: air.path,
      ownerKey: 'local:test',
      expectedRevision: 1,
      removedTabIds: [],
      orderedTabIds: [previous.id, expect.any(String)],
      upserts: [{ ...model, workspaceRef: air }],
    })
    expect(useTabStore.getState()).toMatchObject({ tabs: [focus], activeTabId: focus.id })
    expect(useAppPageStore.getState().page).toBe('settings')
  })
})

it('leaves focus and the current page alone for another Agent in this workspace', () => {
  const draft = { ...model, filePath: '/space/local.step' }
  openAgentFileTab(draft, space.path)
  expect(useAppPageStore.getState().page).toBe('settings')
  useAppPageStore.getState().showWorkbench()
  openAgentFileTab(draft, space.path, false)
  expect(useTabStore.getState().activeTabId).toBe(focus.id)
  expect(useTabStore.getState().tabs).toHaveLength(2)
})

it('opens Markdown in the body for Agent requests, tree opens and recovered workspaces', () => {
  useAppPageStore.getState().showWorkbench()
  const draft = { type: 'editor' as const, title: '计划.MD', icon: 'M', filePath: '/space/计划.MD' }
  openAgentFileTab(draft, space.path)
  const tabs = useTabStore.getState()
  const id = tabs.activeTabId!
  expect(id).not.toBe(focus.id)
  tabs.setEditorPresentation(id, 'source')
  tabs.updateTabDirty(id, true)
  tabs.activateTab(focus.id)
  openAgentFileTab(draft, space.path, false)
  tabs.activateTab(id)
  expect(tabs.getActiveTab()?.editorPresentation).toBe('source')
  const snapshot = { tabs: useTabStore.getState().tabs, activeTabId: id }
  openAgentFileTab(draft, space.path)
  expect(tabs.getActiveTab()).toMatchObject({ id, dirty: true })
  expect(tabs.getActiveTab()?.editorPresentation).toBeUndefined()
  tabs.setEditorPresentation(id, 'source')
  tabs.openTab(draft)
  expect(tabs.getActiveTab()?.editorPresentation).toBeUndefined()
  expect(useTabStore.getState().tabs).toHaveLength(2)
  tabs.hydrateFromWorkspaceState(snapshot, { workspaceRef: space })
  expect(tabs.getActiveTab()?.id).toBe(id)
  expect(tabs.getActiveTab()?.editorPresentation).toBeUndefined()
})

it.each(['codexhost', 'cclink'] as const)(
  'restores the %s App development selection only in its own project',
  async (transport) => {
    const ref = remoteWorkspaceRef(
      { endpointId: 'host', workspaceId: 'demo', path: '/demo' },
      transport,
    )
    useWorkspaceStore.getState().commitActiveWorkspace(ref)
    const tab = {
      id: 'app',
      type: 'app-development' as const,
      title: 'App 开发',
      icon: '◫',
      workspaceRef: ref,
      productSelection: 'feature',
    }
    const restore = useTabStore.getState().hydrateFromWorkspaceState
    restore({ tabs: [tab], activeTabId: tab.id }, { workspaceRef: ref })
    expect(useTabStore.getState().tabs).toContainEqual(expect.objectContaining(tab))
    const { captureClosedTabEntry, isNonLocalBatchAllowed } =
      await import('../features/tab-recovery/recently-closed-model')
    const entry = captureClosedTabEntry(tab, 0, undefined)!
    expect(entry.snapshot?.productSelection).toBe('feature')
    expect(
      isNonLocalBatchAllowed(
        { entries: [entry], id: 'batch', activeTabIdBefore: null, closedAt: 1, reason: 'close' },
        true,
      ),
    ).toBe(true)
    restore({ tabs: [tab], activeTabId: tab.id }, { workspaceRef: { ...ref, path: '/other' } })
    expect(useTabStore.getState().tabs.some((t) => t.id === tab.id)).toBe(false)
  },
)
