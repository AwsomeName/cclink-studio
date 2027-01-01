import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setWorkspaceStateRef } from '../../utils/workspace-state'
import type { Tab } from '../../types'
import { createBrowserTabView } from '../browser/create-browser-tab-view'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { registerSettingsWorkspaceDriver, useAppPageStore } from '../../stores/app-page-store'
import { useBrowserStore } from '../../stores/browser-store'
import { useEditorStore } from '../../stores/editor-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import { closeTabWithDraftPolicy, closeTabsWithDraftPolicy } from '../../utils/close-tab'
import { getRendererDiagnosticLogSnapshot } from '../diagnostics/renderer-diagnostic-log'
import { useRecentlyClosedStore } from './recently-closed-store'
import {
  isDraftAlive,
  reopenLastClosedTabs,
  restoreClosedBatch,
  restoreClosedTab,
} from './tab-recovery'

const WORKSPACE = { kind: 'local' as const, path: '/ws' }

function browserTab(id: string, url: string, draftId?: string): Tab {
  return {
    id,
    type: 'browser',
    title: id,
    icon: '🌐',
    workspaceRef: WORKSPACE,
    initialUrl: url,
    browserProfile: draftId ? `profile-${draftId}` : null,
    ...(draftId ? { webResourceDraftRef: { draftId } } : {}),
  }
}

function fileTab(id: string, filePath: string): Tab {
  return { id, type: 'editor', title: id, icon: '📄', workspaceRef: WORKSPACE, filePath }
}

const home: Tab = {
  id: 'home',
  type: 'workspace-home',
  title: '项目首页',
  icon: '⌂',
  pinned: true,
  workspaceRef: WORKSPACE,
}

let cancelDraft: ReturnType<typeof vi.fn>
let existingFiles: Set<string>

beforeEach(() => {
  vi.useFakeTimers()
  useEditorStore.setState(useEditorStore.getInitialState(), true)
  useBrowserStore.setState({ tabs: {} })
  useToastStore.setState({ message: '', type: 'info', visible: false, action: null })
  setWorkspaceStateRef(WORKSPACE)
  useWorkspaceStore.setState({ activeWorkspaceRef: WORKSPACE })
  useRecentlyClosedStore.getState().hydrate(null, '/ws')
  existingFiles = new Set(['/ws/a.md'])
  cancelDraft = vi.fn().mockResolvedValue({ success: true, data: { cleaned: true } })
  vi.stubGlobal('window', {
    cclinkStudio: {
      browser: {
        createView: vi.fn().mockResolvedValue(undefined),
        destroyView: vi.fn().mockResolvedValue(undefined),
        getRuntimeIdentity: async (tabId: string) => ({
          tabId,
          workspaceKey: WORKSPACE.path,
          runtimeGeneration: 1,
        }),
      },
      dialog: { showMessageBox: vi.fn().mockResolvedValue({ response: 0 }) },
      fs: {
        stat: vi.fn(async (path: string) => {
          if (!existingFiles.has(path)) throw new Error('ENOENT')
          return { size: 1 }
        }),
      },
      webResources: {
        cancelDraft,
        resolveSiteLogin: vi.fn(async ({ restoreDraftId }: { restoreDraftId?: string }) => ({
          success: true,
          data: {
            kind: 'draft',
            draftId: restoreDraftId ?? 'draft-new',
            browserProfileId: restoreDraftId ? 'profile-' + restoreDraftId : 'profile-new',
          },
        })),
      },
    },
  })
  useTabStore.setState({
    tabs: [
      home,
      browserTab('jlc-1', 'https://www.jlc.com/newOrder/', 'draft-jlc'),
      fileTab('doc', '/ws/a.md'),
      browserTab('jlc-2', 'https://member.jlc.com/', 'draft-jlc'),
      browserTab('book', 'http://127.0.0.1:8765/book/'),
    ],
    activeTabId: 'jlc-2',
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('批量关闭后的撤销与恢复', () => {
  it('does not record scoped host terminals or desktops as project tabs', async () => {
    const store = useTabStore.getState()
    store.selectScope('host:a')
    for (const type of ['remote-desktop', 'terminal'] as const) {
      store.openTab({ type, title: type, icon: '', forceNew: true })
      const tab = store.getActiveTab()!
      expect(tab.tabScope).toBe('host:a')
      await closeTabWithDraftPolicy(tab.id)
      expect(useTabStore.getState().tabs.some((item) => item.id === tab.id)).toBe(false)
    }
    store.selectScope()
    expect(useRecentlyClosedStore.getState().batches).toEqual([])
  })
  it('keeps project management pages out of project history without cancelling the shared login', async () => {
    await closeTabWithDraftPolicy('doc')
    const store = useTabStore.getState()
    store.selectScope('hub:one')
    store.openTab({
      ...browserTab('link', 'https://member.jlc.com/repo', 'draft-jlc'),
      forceNew: true,
    })
    await closeTabWithDraftPolicy(store.getActiveTab()!.id)
    expect(cancelDraft).not.toHaveBeenCalled()
    expect(useRecentlyClosedStore.getState().batches).toHaveLength(1)
    expect((await reopenLastClosedTabs()).restored).toBe(0)
    store.selectScope()
    expect(store.getActiveTab()?.id).toBe('jlc-2')
    expect((await reopenLastClosedTabs()).restored).toBe(1)
  })

  it('restores the last closed project settings with the original workspace', async () => {
    useTabStore.getState().openTab({
      type: 'settings',
      title: '项目设置',
      icon: '⚙',
      settingsSection: 'workspace',
      workspaceRef: WORKSPACE,
    })
    await closeTabWithDraftPolicy(useTabStore.getState().activeTabId!)
    await reopenLastClosedTabs()
    const { tabs, activeTabId } = useTabStore.getState()
    expect(tabs.find((tab) => tab.id === activeTabId)).toMatchObject({
      type: 'settings',
      settingsSection: 'workspace',
      workspaceRef: WORKSPACE,
    })
  })

  it('records one batch, offers undo, and keeps the login environment during the undo window', async () => {
    await closeTabsWithDraftPolicy(['jlc-1', 'doc', 'jlc-2'], 'close-others')

    expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual(['home', 'book'])
    const [batch] = useRecentlyClosedStore.getState().batches
    expect(batch.reason).toBe('close-others')
    expect(batch.entries.map((entry) => entry.id)).toEqual(['jlc-1', 'doc', 'jlc-2'])
    expect(useToastStore.getState().message).toBe('已关闭 3 个 Tab')
    expect(useToastStore.getState().action?.detail).toContain('3 个 Tab（2 个网页、1 个文件）')
    expect(useToastStore.getState().action?.label).toBe('撤销')
    expect(cancelDraft).not.toHaveBeenCalled()
    expect(isDraftAlive('draft-jlc')).toBe(true)
    expect(
      getRendererDiagnosticLogSnapshot().entries.some((entry) =>
        entry.message.includes('[TabClose] batch'),
      ),
    ).toBe(true)

    useToastStore.getState().action!.run()
    await vi.runAllTimersAsync()

    const tabs = useTabStore.getState().tabs
    expect(tabs.map((tab) => tab.title)).toEqual(['项目首页', 'jlc-1', 'doc', 'jlc-2', 'book'])
    const restoredJlc = tabs.filter((tab) => tab.title.startsWith('jlc'))
    expect(restoredJlc.every((tab) => tab.webResourceDraftRef?.draftId === 'draft-jlc')).toBe(true)
    expect(restoredJlc.map((tab) => tab.initialUrl)).toEqual([
      'https://www.jlc.com/newOrder/',
      'https://member.jlc.com/',
    ])
    expect(useTabStore.getState().getActiveTab()?.title).toBe('jlc-2')
    expect(useRecentlyClosedStore.getState().batches).toEqual([])
    expect(cancelDraft).not.toHaveBeenCalled()
  })

  it('keeps the login environment after the undo window until the record is restored', async () => {
    await closeTabsWithDraftPolicy(['jlc-1', 'jlc-2'], 'close-right')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(cancelDraft).not.toHaveBeenCalled()
    expect(isDraftAlive('draft-jlc')).toBe(true)

    const batchId = useRecentlyClosedStore.getState().batches[0].id
    await restoreClosedBatch(batchId, ['jlc-2'])
    expect(cancelDraft).not.toHaveBeenCalled()
    await restoreClosedBatch(batchId)
    await vi.runAllTimersAsync()

    const restored = useTabStore.getState().tabs.filter((tab) => tab.title.startsWith('jlc'))
    expect(restored).toHaveLength(2)
    expect(restored.every((tab) => tab.webResourceDraftRef?.draftId === 'draft-jlc')).toBe(true)
    expect(cancelDraft).not.toHaveBeenCalled()
  })

  it('restores one page by its closed tab id with its address and login environment', async () => {
    await closeTabsWithDraftPolicy(['jlc-1', 'jlc-2'], 'close-right')
    expect(await restoreClosedTab('jlc-2')).toMatchObject({ restored: 1, missing: 0 })

    expect(useTabStore.getState().getActiveTab()).toMatchObject({
      initialUrl: 'https://member.jlc.com/',
      webResourceDraftRef: { draftId: 'draft-jlc' },
    })
    expect(
      useRecentlyClosedStore.getState().batches.flatMap((batch) => batch.entries.map((e) => e.id)),
    ).toEqual(['jlc-1'])
    expect(await restoreClosedTab('jlc-2')).toEqual({ restored: 0, missing: 0 })
  })

  it('clears the login environment when its record is cleared and no tab uses it', async () => {
    await closeTabsWithDraftPolicy(['jlc-1', 'jlc-2'], 'close-right')
    await closeTabWithDraftPolicy('doc')
    expect(cancelDraft).not.toHaveBeenCalled()

    useRecentlyClosedStore.getState().clear()
    await vi.runAllTimersAsync()

    expect(cancelDraft).toHaveBeenCalledTimes(1)
    expect(cancelDraft).toHaveBeenCalledWith(
      expect.objectContaining({ draftId: 'draft-jlc', workspaceRef: WORKSPACE }),
    )
  })

  it('still clears a blank page environment immediately because it is not recorded', async () => {
    useTabStore.setState({
      tabs: [home, browserTab('blank', 'about:blank', 'draft-blank')],
      activeTabId: 'blank',
    })
    await closeTabWithDraftPolicy('blank')
    expect(cancelDraft).toHaveBeenCalledWith(expect.objectContaining({ draftId: 'draft-blank' }))
    expect(useRecentlyClosedStore.getState().batches).toEqual([])
  })

  it('keeps separate records for rapid manual closes of a source and an adopted tab', async () => {
    const popupId = 'browser-popup-detail'
    const detailUrl = 'https://www.jlc.com/detail/'
    expect(
      useTabStore.getState().adoptBrowserRuntimeTab({
        id: popupId,
        title: '浏览器',
        initialUrl: 'about:blank',
        browserProfile: 'profile-draft-jlc',
        webResourceDraftRef: { draftId: 'draft-jlc' },
        workspaceRef: WORKSPACE,
        activate: true,
      }),
    ).toBe(true)
    useBrowserStore.getState().ensureTab(popupId, 'about:blank')
    useBrowserStore.getState().setUrl(popupId, detailUrl)

    await Promise.all([closeTabWithDraftPolicy('jlc-1'), closeTabWithDraftPolicy(popupId)])
    const { batches } = useRecentlyClosedStore.getState()
    expect(batches.map((batch) => batch.entries.map((entry) => entry.id))).toEqual([
      [popupId],
      ['jlc-1'],
    ])
    for (const url of [detailUrl, 'https://www.jlc.com/newOrder/']) {
      expect(await reopenLastClosedTabs()).toMatchObject({ restored: 1, missing: 0 })
      expect(useTabStore.getState().getActiveTab()?.initialUrl).toBe(url)
    }
    expect(cancelDraft).not.toHaveBeenCalled()
  })

  it('reopens a single ⌘W close with the shortcut command path', async () => {
    useBrowserStore.setState({
      tabs: { book: { url: 'http://127.0.0.1:8765/book/chapter-2' } as never },
    })
    await closeTabWithDraftPolicy('book')
    expect(useToastStore.getState().visible).toBe(false)

    await reopenLastClosedTabs()
    const reopened = useTabStore.getState().getActiveTab()
    expect(reopened?.initialUrl).toBe('http://127.0.0.1:8765/book/chapter-2')
    expect(reopened?.browserProfile).toBe('profile-new')
    expect(reopened?.webResourceDraftRef?.draftId).toBe('draft-new')
  })

  it('leaves a closed file available for retry after switching away and back during stat', async () => {
    await closeTabWithDraftPolicy('doc')
    const restoring = reopenLastClosedTabs()
    useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/other' })
    useWorkspaceStore.getState().commitActiveWorkspace(WORKSPACE)
    expect((await restoring).restored).toBe(0)
    expect(useTabStore.getState().tabs.some((t) => t.filePath === '/ws/a.md')).toBe(false)
    expect((await reopenLastClosedTabs()).restored).toBe(1)
  })

  it('skips files that no longer exist and reports them', async () => {
    await closeTabsWithDraftPolicy(['doc', 'book'], 'close-others')
    existingFiles.clear()

    const result = await reopenLastClosedTabs()

    expect(result).toMatchObject({ restored: 1, missing: 1 })
    expect(useTabStore.getState().tabs.some((tab) => tab.filePath === '/ws/a.md')).toBe(false)
    expect(useToastStore.getState().type).toBe('error')
  })

  it('records and restores tabs of every other type with their references', async () => {
    const conversation: Tab = {
      id: 'chat',
      type: 'conversation',
      title: '修复登录',
      icon: '🤖',
      workspaceRef: WORKSPACE,
      conversation: {
        surface: 'workbench-tab',
        runtime: { location: 'local', transport: 'local', workspaceRef: WORKSPACE },
        sessionId: 'session-1',
      },
    }
    const desktop: Tab = {
      id: 'desk',
      type: 'remote-desktop',
      title: '工控机',
      icon: '🖥',
      workspaceRef: WORKSPACE,
      desktopTarget: { deviceId: 'device-1' },
      desktopMode: 'vnc',
      desktopCapture: { kind: 'window', title: 'Sample', appName: 'App' },
      desktopView: 'original',
      desktopDisplay: { main: false, rank: 0 },
      dirty: true,
    }
    useTabStore.setState({
      tabs: [
        home,
        conversation,
        desktop,
        { id: 'term', type: 'terminal', title: 'zsh', icon: '>', workspaceRef: WORKSPACE },
      ],
      activeTabId: 'chat',
    })
    await closeTabsWithDraftPolicy(['chat', 'desk', 'term'], 'close-others')

    const [batch] = useRecentlyClosedStore.getState().batches
    expect(batch.entries.map((entry) => entry.tabType)).toEqual([
      'conversation',
      'remote-desktop',
      'terminal',
    ])
    expect(useToastStore.getState().action?.detail).toContain('3 个 Tab')

    await reopenLastClosedTabs()
    const tabs = useTabStore.getState().tabs
    expect(tabs.map((tab) => tab.title)).toEqual(['项目首页', '修复登录', '工控机', 'zsh'])
    expect(tabs[1].conversation?.sessionId).toBe('session-1')
    expect(tabs[2].desktopTarget).toEqual({ deviceId: 'device-1' })
    expect(tabs[2].desktopCapture).toEqual(desktop.desktopCapture)
    expect(tabs[2].desktopMode).toBe('vnc')
    expect(tabs[2].desktopView).toBe('original')
    expect(tabs[2].desktopDisplay).toEqual({ main: false, rank: 0 })
    expect(tabs[2].dirty).toBeFalsy()
    expect(useTabStore.getState().getActiveTab()?.title).toBe('修复登录')
  })

  it('activates an already open conversation instead of opening it twice', async () => {
    const conversation: Tab = {
      id: 'chat',
      type: 'conversation',
      title: '修复登录',
      icon: '🤖',
      workspaceRef: WORKSPACE,
      conversation: {
        surface: 'workbench-tab',
        runtime: { location: 'local', transport: 'local', workspaceRef: WORKSPACE },
        sessionId: 'session-1',
      },
    }
    useTabStore.setState({ tabs: [home, conversation], activeTabId: 'chat' })
    await closeTabWithDraftPolicy('chat')
    useTabStore.setState({ tabs: [home, { ...conversation, id: 'chat-2' }], activeTabId: 'home' })

    await reopenLastClosedTabs()
    expect(useTabStore.getState().tabs.map((tab) => tab.id)).toEqual(['home', 'chat-2'])
    expect(useTabStore.getState().activeTabId).toBe('chat-2')
  })

  it('does not record blank browser tabs or unsaved new scheduled tasks', async () => {
    useTabStore.setState({
      tabs: [
        home,
        {
          id: 'task',
          type: 'scheduled-task',
          title: '新建定时任务',
          icon: '⏰',
          workspaceRef: WORKSPACE,
          scheduledTask: { taskId: null, draftKey: 'draft' },
        },
        browserTab('blank', 'about:blank'),
      ],
      activeTabId: 'blank',
    })
    await closeTabsWithDraftPolicy(['task', 'blank'], 'close-others')
    expect(useRecentlyClosedStore.getState().batches).toEqual([])
  })

  it('does not show records from another project', async () => {
    await closeTabsWithDraftPolicy(['book', 'doc'], 'close-others')
    useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/other' } })

    expect(await reopenLastClosedTabs()).toEqual({ restored: 0, missing: 0 })
  })
})

it('restores a closed peer with the saved account and the original URL after promotion', async () => {
  expect(await closeTabWithDraftPolicy('jlc-1')).toBe(true)
  const binding = {
    browserProfile: 'profile-draft-jlc',
    webResourceRef: { accountId: 'account-jlc' },
  }
  useTabStore.getState().bindWebResourceDraft('jlc-2', {
    ...binding,
    title: '账号',
    initialUrl: 'https://member.jlc.com/',
  })
  vi.mocked(window.cclinkStudio.webResources.resolveSiteLogin).mockResolvedValueOnce({
    success: true,
    data: { kind: 'account', accountId: 'account-jlc', browserProfileId: binding.browserProfile },
  })
  expect(await reopenLastClosedTabs()).toMatchObject({ restored: 1, missing: 0 })
  expect(useTabStore.getState().getActiveTab()).toMatchObject({
    ...binding,
    initialUrl: 'https://www.jlc.com/newOrder/',
    webResourceDraftRef: undefined,
  })
})

it('keeps the closed login reference for retry if its identity cannot be verified', async () => {
  await closeTabsWithDraftPolicy(['jlc-1', 'jlc-2'], 'close-right')
  const resolve = vi.mocked(window.cclinkStudio.webResources.resolveSiteLogin)
  resolve
    .mockResolvedValueOnce({
      success: false,
      error: { code: 'PROJECT_REQUIRED', message: '请重试' },
    })
    .mockResolvedValueOnce({
      success: true,
      data: { kind: 'account', accountId: 'wrong', browserProfileId: 'different' },
    })
  expect(await reopenLastClosedTabs()).toEqual({ restored: 0, missing: 2 })
  expect(useRecentlyClosedStore.getState().batches[0].entries).toHaveLength(2)
  expect(cancelDraft).not.toHaveBeenCalled()
  expect(await reopenLastClosedTabs()).toEqual({ restored: 2, missing: 0 })
  expect(useRecentlyClosedStore.getState().batches).toHaveLength(0)
  expect(cancelDraft).not.toHaveBeenCalled()
})

it.each(['global', 'remote'] as const)(
  'reopens only local external entries in %s',
  async (kind) => {
    const { workspaceRefKey, remoteWorkspaceRef } = await import('@shared/workspace-ref')
    const ref =
      kind === 'global'
        ? { kind: 'global' as const }
        : remoteWorkspaceRef(
            { workspaceId: 'ws', endpointId: 'host', path: '/remote' },
            'codexhost',
          )
    useWorkspaceStore.getState().commitActiveWorkspace(ref)
    useRecentlyClosedStore.getState().hydrate(null, workspaceRefKey(ref))
    const tab: Tab = {
      id: 'folder',
      type: 'folder-browser',
      title: 'docs',
      icon: 'F',
      folderBrowser: { path: '/docs' },
      workspaceRef: ref,
    }
    useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
    expect(await closeTabWithDraftPolicy(tab.id)).toBe(true)
    expect(await reopenLastClosedTabs()).toMatchObject({ restored: 1, missing: 0 })
    expect(useTabStore.getState().getActiveTab()).toMatchObject({
      type: 'folder-browser',
      folderBrowser: { path: '/docs' },
      workspaceRef: ref,
    })
  },
)

it.each([true, false])(
  'reopens external HTML source with preview present=%s',
  async (keepPreview) => {
    useWorkspaceStore.getState().commitActiveWorkspace(WORKSPACE)
    const filePath = '/outside/site.html'
    const source: Tab = { ...fileTab('source', filePath), localExternal: true }
    const preview: Tab = {
      ...browserTab('preview', 'file:///outside/site.html'),
      filePath,
      localExternal: true,
    }
    useTabStore.setState({
      tabs: keepPreview ? [home, preview, source] : [home, source],
      activeTabId: source.id,
    })
    const resolveLocalFile = vi.fn(async () => ({ path: filePath, workspacePath: null, size: 4 }))
    Object.assign(window.cclinkStudio.fs, { resolveLocalFile })
    await closeTabWithDraftPolicy(source.id)
    expect((await reopenLastClosedTabs()).restored).toBe(1)
    expect(resolveLocalFile).toHaveBeenCalledWith(filePath)
    const tabs = useTabStore.getState()
    expect(tabs.getActiveTab()).toMatchObject({ type: 'editor', filePath, localExternal: true })
    expect(tabs.tabs.filter((t) => t.filePath === filePath)).toHaveLength(keepPreview ? 2 : 1)
  },
)

it.each([
  ['jlc-2', 'doc', 'jlc-1'],
  ['doc', 'jlc-1', 'jlc-2'],
])(
  'preserves the position relative to the surviving tab starting with %s',
  async (one, two, three) => {
    const order = () => useTabStore.getState().tabs.map((t) => t.title)
    const original = order()
    await closeTabsWithDraftPolicy(['jlc-2', 'doc', 'jlc-1'], 'close-others')
    const [batch] = useRecentlyClosedStore.getState().batches
    await restoreClosedTab(one)
    expect(order()).toEqual(original.filter((title) => title !== two && title !== three))
    await restoreClosedBatch(batch.id, [two])
    expect(order()).toEqual(original.filter((title) => title !== three))
    await restoreClosedBatch(batch.id)
    expect(order()).toEqual(original)
  },
)

it('creates only the selected view for batch undo, without waiting for background pages', async () => {
  await closeTabsWithDraftPolicy(['jlc-1', 'doc', 'jlc-2'])
  expect(await reopenLastClosedTabs()).toEqual({ restored: 3, missing: 0 })
  expect(window.cclinkStudio.browser.createView).toHaveBeenCalledTimes(1)
  expect(window.cclinkStudio.browser.createView).toHaveBeenCalledWith(
    useTabStore.getState().activeTabId,
    'https://member.jlc.com/',
    expect.anything(),
  )
})

it.each(['timeout', 'close', 'switch'])('stops waiting for view creation on %s', async (reason) => {
  await closeTabWithDraftPolicy('jlc-2')
  let finish!: () => void
  vi.mocked(window.cclinkStudio.browser.createView).mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  const pending = restoreClosedTab('jlc-2')
  await vi.advanceTimersByTimeAsync(0)
  const tab = useTabStore.getState().tabs.find((t) => t.title === 'jlc-2')!
  expect(tab).toBeDefined()
  if (reason === 'timeout') await vi.advanceTimersByTimeAsync(11000)
  if (reason === 'close') await closeTabWithDraftPolicy(tab.id)
  if (reason === 'switch')
    useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/elsewhere' })
  expect((await pending).restored).toBe(0)
  expect(useTabStore.getState().tabs.some((t) => t.id === tab.id)).toBe(false)
  expect(useRecentlyClosedStore.getState().batches[0].entries[0].id).toBe('jlc-2')
  expect(useRecentlyClosedStore.getState().batches).toHaveLength(1)
  expect(useRecentlyClosedStore.getState().restoring.size).toBe(0)
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(window.cclinkStudio.browser.destroyView).toHaveBeenCalledWith(tab.id)
})

function holdView() {
  let finish!: () => void
  vi.mocked(window.cclinkStudio.browser.createView).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  return () => finish()
}

it('does not close an existing external preview when its view fails', async () => {
  const filePath = '/outside/site.html'
  const preview: Tab = {
    ...browserTab('old', 'file:///outside/site.html'),
    filePath,
    localExternal: true,
  }
  useTabStore.setState({ tabs: [home, preview], activeTabId: 'old' })
  await closeTabWithDraftPolicy('old')
  useTabStore.setState({ tabs: [home, { ...preview, id: 'existing' }], activeTabId: 'home' })
  Object.assign(window.cclinkStudio.fs, {
    resolveLocalFile: async () => ({ path: filePath, workspacePath: null, size: 4 }),
  })
  vi.mocked(window.cclinkStudio.browser.createView).mockRejectedValueOnce(Error('failed'))
  expect((await reopenLastClosedTabs()).missing).toBe(1)
  expect(window.cclinkStudio.browser.createView).toHaveBeenCalledWith(
    'existing',
    expect.anything(),
    expect.anything(),
  )
  expect(useTabStore.getState().tabs.map((t) => t.id)).toContain('existing')
})

it.each(['project', 'scope'])(
  'settles background tabs before the pending page loses its %s',
  async (change) => {
    await closeTabsWithDraftPolicy(['jlc-1', 'jlc-2'])
    const finish = holdView()
    const pending = reopenLastClosedTabs()
    await vi.advanceTimersByTimeAsync(0)
    expect(useRecentlyClosedStore.getState().batches[0].entries.map((e) => e.id)).toEqual(['jlc-2'])
    if (change === 'project')
      useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/other' })
    else useTabStore.getState().selectScope('hub:x')
    expect((await pending).restored).toBe(1)
    expect(useTabStore.getState().tabs.map((t) => t.title)).toContain('jlc-1')
    expect(useTabStore.getState().tabs.map((t) => t.title)).not.toContain('jlc-2')
    expect(useRecentlyClosedStore.getState().restoring.size).toBe(0)
    useTabStore.getState().selectScope()
    finish()
  },
)

it('serializes overlapping single entries and only subtracts absent siblings', async () => {
  const order = () => useTabStore.getState().tabs.map((t) => t.title)
  const original = order()
  await closeTabsWithDraftPolicy(['jlc-1', 'jlc-2'])
  const finish = holdView()
  const first = restoreClosedTab('jlc-1')
  const last = restoreClosedTab('jlc-2')
  await vi.advanceTimersByTimeAsync(0)
  expect(order()).not.toContain('jlc-2')
  finish()
  await Promise.all([first, last])
  expect(order()).toEqual(original)
  expect(useTabStore.getState().getActiveTab()?.title).toBe('jlc-2')
  expect(useRecentlyClosedStore.getState().batches).toHaveLength(0)
})

it('respects manual selection while shortcut undo waits for creation', async () => {
  await closeTabWithDraftPolicy('jlc-2')
  const finish = holdView()
  const pending = reopenLastClosedTabs()
  await vi.advanceTimersByTimeAsync(0)
  useTabStore.getState().activateTab('home')
  finish()
  expect((await pending).restored).toBe(1)
  expect(useTabStore.getState().activeTabId).toBe('home')
})

it.each([false, true])(
  'releases a failed shell draft after history clear only if unreferenced (shared %s)',
  async (shared) => {
    if (!shared) await closeTabWithDraftPolicy('jlc-1')
    await closeTabWithDraftPolicy('jlc-2')
    const finish = holdView()
    const pending = reopenLastClosedTabs()
    await vi.advanceTimersByTimeAsync(0)
    useRecentlyClosedStore.getState().clear()
    expect(cancelDraft).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10100)
    expect((await pending).missing).toBe(1)
    expect(cancelDraft).toHaveBeenCalledTimes(shared ? 0 : 1)
    finish()
  },
)

it.each(['file:///ws/site.html', ''])(
  'keeps project HTML identity with stored URL "%s"',
  async (url) => {
    const filePath = '/ws/site.html'
    const file = { ...browserTab('html', url, 'draft-html'), filePath }
    useTabStore.setState({ tabs: [home, file], activeTabId: file.id })
    await closeTabWithDraftPolicy(file.id)
    const { tabId } = await reopenLastClosedTabs()
    expect(useTabStore.getState().getActiveTab()).toMatchObject({
      filePath,
      initialUrl: 'file:///ws/site.html',
      webResourceDraftRef: { draftId: 'draft-html' },
    })
    useTabStore.getState().openTab({
      type: 'browser',
      filePath,
      initialUrl: 'file:///ws/site.html',
      title: 'site',
      icon: '',
      workspaceRef: WORKSPACE,
    })
    expect(useTabStore.getState().activeTabId).toBe(tabId)
    expect(useTabStore.getState().tabs).toHaveLength(2)
  },
)

it.each(['timeout', 'switch', 'new draft'])(
  'cancels login verification without late insertion on %s',
  async (reason) => {
    const id = reason === 'new draft' ? 'book' : 'jlc-2'
    await closeTabWithDraftPolicy(id)
    const api = window.cclinkStudio.webResources
    const resolve = vi.mocked(api.resolveSiteLogin).getMockImplementation()!
    let finish!: () => void
    vi.mocked(api.resolveSiteLogin).mockImplementationOnce(async (arg) => {
      await new Promise<void>((done) => {
        finish = done
      })
      return resolve(arg)
    })
    const pending = reopenLastClosedTabs()
    await vi.advanceTimersByTimeAsync(0)
    if (reason === 'switch')
      useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/other' })
    await vi.advanceTimersByTimeAsync(reason === 'switch' ? 0 : 10100)
    expect(useRecentlyClosedStore.getState().restoring.size).toBe(0)
    finish()
    await pending
    await vi.advanceTimersByTimeAsync(0)
    expect(useTabStore.getState().tabs).toHaveLength(4)
    expect(window.cclinkStudio.browser.createView).not.toHaveBeenCalled()
    expect(cancelDraft).toHaveBeenCalledTimes(reason === 'new draft' ? 1 : 0)
  },
)

it('shares the deadline between login and view creation and ignores the old receipt after retry', async () => {
  await closeTabWithDraftPolicy('jlc-2')
  const login = vi.mocked(window.cclinkStudio.webResources.resolveSiteLogin)
  const resolve = login.getMockImplementation()!
  login.mockImplementationOnce(async (arg) => {
    await new Promise((done) => setTimeout(done, 8000))
    return resolve(arg)
  })
  const finish = holdView()
  const pending = reopenLastClosedTabs()
  await vi.advanceTimersByTimeAsync(8500)
  const stale = useTabStore.getState().tabs.find((t) => t.title === 'jlc-2')!
  await vi.advanceTimersByTimeAsync(1600)
  expect(useRecentlyClosedStore.getState().restoring.size).toBe(0)
  expect((await pending).missing).toBe(1)
  const next = await reopenLastClosedTabs()
  expect(next.tabId).toBeTruthy()
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(window.cclinkStudio.browser.destroyView).toHaveBeenCalledWith(stale.id)
  expect(window.cclinkStudio.browser.destroyView).not.toHaveBeenCalledWith(next.tabId)
  expect(useBrowserStore.getState().tabs[next.tabId!]?.ready).toBe(true)
})

it('keeps the current selection and retries only the failed focus tab after a partial undo', async () => {
  const order = () => useTabStore.getState().tabs.map((t) => t.title)
  const original = order()
  await closeTabsWithDraftPolicy(['jlc-1', 'doc', 'jlc-2'])
  const keep = useTabStore.getState().activeTabId
  vi.mocked(window.cclinkStudio.browser.createView).mockRejectedValueOnce(Error('view failure'))
  expect(await reopenLastClosedTabs()).toMatchObject({ restored: 2, missing: 1 })
  expect(useTabStore.getState().activeTabId).toBe(keep)
  expect(useRecentlyClosedStore.getState().batches[0].entries.map((e) => e.id)).toEqual(['jlc-2'])
  await reopenLastClosedTabs()
  expect(order()).toEqual(original)
})

describe('late native view receipts', () => {
  it.each([true, false])(
    'only cleans up a view created by this request on close (already live %s)',
    async (existed) => {
      const tab = useTabStore.getState().getActiveTab()!
      const api = window.cclinkStudio.browser
      if (!existed)
        api.getRuntimeIdentity = vi.fn(api.getRuntimeIdentity).mockResolvedValueOnce(null)
      const finish = holdView()
      const pending = createBrowserTabView(
        tab,
        useWorkspaceStore.getState().generation,
        WORKSPACE.path,
      )
      await vi.advanceTimersByTimeAsync(0)
      useTabStore.getState().closeTab(tab.id)
      finish()
      await expect(pending).rejects.toThrow()
      expect(api.destroyView).toHaveBeenCalledTimes(existed ? 0 : 1)
    },
  )

  it.each(['createView', 'getRuntimeIdentity'] as const)(
    'keeps a ready view when switching projects during %s',
    async (stage) => {
      const tab = useTabStore.getState().getActiveTab()!
      const browser = useBrowserStore.getState()
      browser.ensureTab(tab.id, tab.initialUrl)
      browser.setReady(tab.id)
      let release!: () => void
      const gate = new Promise<void>((done) => {
        release = done
      })
      const api = window.cclinkStudio.browser
      if (stage === 'createView') vi.mocked(api.createView).mockReturnValueOnce(gate)
      else {
        const identity = api.getRuntimeIdentity
        api.getRuntimeIdentity = async (id) => {
          await gate
          return identity(id)
        }
      }
      const pending = createBrowserTabView(
        tab,
        useWorkspaceStore.getState().generation,
        WORKSPACE.path,
      )
      await vi.advanceTimersByTimeAsync(0)
      useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/other' })
      useTabStore.setState({ tabs: [], activeTabId: null })
      browser.removeTab(tab.id)
      release()
      await Promise.allSettled([pending])
      expect(api.destroyView).not.toHaveBeenCalled()
    },
  )
  it.each(['abandoned', 'returned', 'returned then switched again'])(
    'checks ownership before cleanup of a late restore (%s)',
    async (returned) => {
      await closeTabWithDraftPolicy('jlc-2')
      const finish = holdView()
      const pending = reopenLastClosedTabs()
      await vi.advanceTimersByTimeAsync(0)
      const shell = useTabStore.getState().tabs.find((t) => t.title === 'jlc-2')!
      useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/other' })
      useTabStore.setState({ tabs: [], activeTabId: null })
      expect((await pending).restored).toBe(0)
      if (returned !== 'abandoned') {
        useWorkspaceStore.getState().commitActiveWorkspace(WORKSPACE)
        useTabStore.setState({ tabs: [shell], activeTabId: shell.id })
        await createBrowserTabView(shell, useWorkspaceStore.getState().generation, WORKSPACE.path)
        if (returned === 'returned then switched again') {
          useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/other' })
          useTabStore.setState({ tabs: [], activeTabId: null })
          useBrowserStore.getState().removeTab(shell.id)
        }
      }
      finish()
      await vi.advanceTimersByTimeAsync(0)
      if (returned !== 'abandoned')
        expect(window.cclinkStudio.browser.destroyView).not.toHaveBeenCalled()
      else expect(window.cclinkStudio.browser.destroyView).toHaveBeenCalledWith(shell.id)
    },
  )
})

describe('restoring across app pages', () => {
  afterEach(() => {
    registerSettingsWorkspaceDriver(null)
    useFixedSpacesStore.setState({ spaces: null })
    useAppPageStore.setState(useAppPageStore.getInitialState(), true)
  })
  it.each(['wechat', 'memory'] as const)('reveals the shortcut target from %s', async (page) => {
    await closeTabWithDraftPolicy('jlc-2')
    useAppPageStore.setState({ page })
    const { tabId } = await reopenLastClosedTabs()
    expect(useTabStore.getState().activeTabId).toBe(tabId)
    expect(useAppPageStore.getState().page).toBe('workbench')
  })
  it('keeps a new page and selection while the undo request waits', async () => {
    await closeTabWithDraftPolicy('jlc-2')
    const keep = useTabStore.getState().activeTabId
    const finish = holdView()
    const pending = reopenLastClosedTabs()
    await vi.advanceTimersByTimeAsync(0)
    useAppPageStore.getState().openMemory()
    finish()
    expect((await pending).restored).toBe(1)
    expect(useTabStore.getState().activeTabId).toBe(keep)
    expect(useAppPageStore.getState().page).toBe('memory')
  })
  it('does not leave the current app page for a pinned conversation', async () => {
    await closeTabWithDraftPolicy('jlc-2')
    const keep = useTabStore.getState().activeTabId
    useAppPageStore.getState().openWechat()
    expect((await restoreClosedTab('jlc-2', true)).restored).toBe(1)
    expect(useTabStore.getState().activeTabId).toBe(keep)
    expect(useAppPageStore.getState().page).toBe('wechat')
  })
  it('reveals a settings-owned file in that fixed space and keeps the return target', async () => {
    await closeTabWithDraftPolicy('doc')
    const target = { kind: 'local' as const, path: '/other' }
    useFixedSpacesStore.setState({
      spaces: {
        version: 1,
        settings: { workspacePath: '/ws', projectId: 'settings-id' },
        company: null,
        personal: null,
        legacyDefaultPath: '',
      },
    })
    const leave = vi.fn(async () => {
      useWorkspaceStore.getState().commitActiveWorkspace(target)
      return true
    })
    registerSettingsWorkspaceDriver({
      canDriveWorkspace: () => true,
      captureReturnTarget: () => target,
      openFixedWorkspace: async () => true,
      restoreReturnWorkspace: leave,
    })
    useAppPageStore.setState({
      page: 'settings',
      settingsIntent: 'settings',
      settingsReturnTarget: target,
    })
    const { tabId } = await reopenLastClosedTabs()
    expect(leave).not.toHaveBeenCalled()
    expect(useAppPageStore.getState()).toMatchObject({
      page: 'workbench',
      settingsReturnTarget: target,
      editingSettingsWorkspaceFile: true,
    })
    expect(useTabStore.getState().getActiveTab()).toMatchObject({
      id: tabId,
      filePath: '/ws/a.md',
      workspaceRef: WORKSPACE,
    })
  })
})

it.each(['codexhost', 'cclink'] as const)(
  'rehydrates and reopens %s designs and STEP tabs without probing local files',
  async (transport) => {
    const { workspaceRefKey, remoteWorkspaceRef } = await import('@shared/workspace-ref')
    const ref = remoteWorkspaceRef({ workspaceId: 'ws', endpointId: 'host', path: '/p' }, transport)
    useWorkspaceStore.getState().commitActiveWorkspace(ref)
    useRecentlyClosedStore.getState().hydrate(null, workspaceRefKey(ref))
    const store = useTabStore.getState()
    for (const filePath of ['/p/产品设计/右镜腿', '/p/frame.step']) {
      const tab: Tab = {
        id: 'design',
        type: 'product-design',
        title: '镜腿',
        icon: '◇',
        workspaceRef: ref,
        filePath,
        designView: { version: 'V1.step' },
      }
      store.hydrateFromWorkspaceState({ tabs: [tab], activeTabId: tab.id }, { workspaceRef: ref })
      expect(store.getActiveTab()).toMatchObject(tab)
      expect(await closeTabWithDraftPolicy(tab.id)).toBe(true)
      expect(await reopenLastClosedTabs()).toMatchObject({ restored: 1, missing: 0 })
      expect(store.getActiveTab()).toMatchObject({
        type: tab.type,
        filePath,
        workspaceRef: ref,
        designView: tab.designView,
      })
      expect(window.cclinkStudio.fs.stat).not.toHaveBeenCalled()
    }
  },
)
