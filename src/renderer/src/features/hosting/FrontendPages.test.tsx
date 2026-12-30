// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import type { FrontendInput } from '@shared/ipc/project-frontends'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import { useRecentlyClosedStore } from '../tab-recovery/recently-closed-store'
import { serializeRecentlyClosed } from '../tab-recovery/recently-closed-model'
import {
  captureTabsBeforeClose,
  recordClosedTabs,
  restoreClosedTab,
} from '../tab-recovery/tab-recovery'
import { FrontendPages } from './FrontendPages'

const ref = localWorkspaceRef('/project')
const tabs = useTabStore.getState
const history = useRecentlyClosedStore.getState
const focusTabWindow = vi.fn(async () => ({ success: true }))
const url = 'https://example.org/'
let target: string
let host: HTMLDivElement, app: Root
async function click(label: string) {
  const button = [...host.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === label || b.textContent === label,
  )!
  await act(async () => button.click())
}
beforeEach(async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  target = url
  focusTabWindow.mockClear()
  vi.stubGlobal('cclinkStudio', {
    personalApp: { frontend: async () => ({}) },
    projectFrontends: {
      request: async (_root: string, input: FrontendInput) =>
        input.action === 'scan'
          ? { paths: [], truncated: false }
          : {
              entries: [{ kind: 'url', id: 'site', url: target, name: '网站' }],
              missing: [],
              revision: null,
            },
    },
    webResources: {
      resolveSiteLogin: async () => ({
        success: true,
        data: { kind: 'draft', draftId: 'draft', browserProfileId: 'profile' },
      }),
      resolveLaunch: async () => ({
        success: true,
        data: { webResourceRef: { accountId: 'account' }, browserProfileId: 'profile' },
      }),
    },
    workbenchWindow: { focusTabWindow },
  })
  useWorkspaceStore.setState({ activeWorkspaceRef: ref, committing: false })
  useWorkbenchWindowStore.setState({ placements: {} })
  useTabStore.setState({
    activeTabId: 'note',
    tabs: [{ id: 'note', type: 'editor', title: 'note', icon: '', workspaceRef: ref }],
  })
  history().hydrate(null, ref.path)
  host = document.createElement('div')
  app = createRoot(host)
  await act(async () => app.render(<FrontendPages root={ref.path} />))
  await click('网站')
})
afterEach(async () => {
  await act(async () => app.unmount())
  vi.unstubAllGlobals()
})

it('keeps the registered target across account save and recently closed recovery until the manifest URL changes', async () => {
  const id = tabs().activeTabId!
  const initialUrl = url + 'dashboard'
  await act(async () => {
    tabs().setHostingBrowser(id, { hostingNarrow: true })
    tabs().bindWebResourceDraft(id, {
      initialUrl,
      title: 'dashboard',
      browserProfile: 'profile',
      webResourceRef: { accountId: 'account' },
    })
    tabs().activateTab('note')
  })
  await click('刷新列表')
  await click('网站')
  expect(tabs().activeTabId).toBe(id)
  expect(tabs().getActiveTab()).toMatchObject({ initialUrl, hostingEntryId: 'site' })
  const capture = captureTabsBeforeClose([id], 'close')
  await act(async () => tabs().closeTab(id))
  expect(recordClosedTabs(capture, 1)).toBe(true)
  history().hydrate(
    JSON.parse(JSON.stringify(serializeRecentlyClosed(history().batches))),
    ref.path,
  )
  await act(async () => {
    expect((await restoreClosedTab(id, true)).restored).toBe(1)
  })
  const restored = tabs().tabs.find((t) => t.type === 'browser')!
  expect(restored).toMatchObject({
    initialUrl,
    hostingEntryId: 'site',
    hostingNarrow: true,
    hostingEntryUrl: url,
  })
  await click('刷新列表')
  await click('网站')
  expect(tabs().activeTabId).toBe(restored.id)
  expect(tabs().tabs).toHaveLength(2)
  target = url + 'new'
  await click('刷新列表')
  expect(tabs().getActiveTab()?.hostingEntryId).toBeUndefined()
  await click('网站')
  expect(tabs().activeTabId).not.toBe(restored.id)
  expect(tabs().getActiveTab()).toMatchObject({ initialUrl: target, hostingEntryId: 'site' })
})

it.each([false, true])(
  'reconciles a restored page without a saved login (target changed while closed: %s)',
  async (changed) => {
    const id = tabs().activeTabId!
    await act(async () => {
      tabs().bindBrowserEnvironment(id, { browserProfile: null, webResourceDraftRef: undefined })
      tabs().setHostingBrowser(id, { hostingNarrow: true })
    })
    const capture = captureTabsBeforeClose([id], 'close')
    await act(async () => tabs().closeTab(id))
    expect(recordClosedTabs(capture, 1)).toBe(true)
    if (changed) target = url + 'new'
    await click('刷新列表')
    await act(async () => {
      expect((await restoreClosedTab(id, true)).restored).toBe(1)
    })
    const restored = tabs().tabs.find((t) => t.type === 'browser')!
    expect(restored.hostingNarrow).toBe(true)
    expect(restored.hostingEntryId).toBe(changed ? undefined : 'site')
    await click('网站')
    expect(tabs().activeTabId === restored.id).toBe(!changed)
    expect(tabs().getActiveTab()?.initialUrl).toBe(target)
  },
)

it('focuses a detached URL page and keeps the main window selection', async () => {
  const tabId = tabs().activeTabId!
  await act(async () => tabs().activateTab('note'))
  useWorkbenchWindowStore.getState().applyPlacement({
    tabId,
    workspaceKey: ref.path,
    windowId: 'aux',
    generation: 1,
    state: 'attached',
    active: true,
  })
  await click('网站')
  expect(focusTabWindow).toHaveBeenCalledExactlyOnceWith({ tabId, workspaceKey: ref.path })
  expect(tabs().activeTabId).toBe('note')
})
