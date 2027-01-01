// @vitest-environment jsdom
import React, { act } from 'react'
import { webcrypto } from 'node:crypto'
import { useAgentStore } from '../../stores/agent-store'
import { createProjectConversation } from '../agent-conversations/project-conversations'
import { useBoundTabNavigation } from '../agent-conversations/use-bound-tab-agent'
import {
  boundMessage,
  editableBoundText,
  useBoundTab,
} from '../agent-conversations/bound-tab-context'
import { boundConversationId } from '../../utils/conversation-workspace'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { TopicSnapshot, TopicCommand } from '@shared/promotion-topics'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { promotionStages } from './promotion-stages'
import { ActivityBar } from '../../components/activity-bar/ActivityBar'
import { Sidebar } from '../../components/sidebar/Sidebar'
import { useFsStore, useTabStore, useUIStore, useWorkspaceStore } from '../../stores'
import { getWorkspaceStateKey, setWorkspaceStateKey } from '../../utils/workspace-state'
import { createOperationsDraft } from '../article-publishing/create-operations-draft'
import { PublishingHistoryProvider } from '../article-publishing/publishing-history'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { useProjectNavigationScope } from '../workspace-open/use-project-navigation-scope'
import { PromotionInfoTab } from './PromotionInfoTab'
import { goToTopics, takeTopicSource, topicSourceEvent } from './asset-library'

vi.mock('../../components/workbench/PdfPreview', () => ({ PdfPreview: () => null }))

const workspace = localWorkspaceRef('/demo')
const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
const getSnapshot = vi.fn()
const topics = vi.fn()
let topicChanged: (path: string) => void
const candidate = {
  id: 'first',
  title: '预览指南',
  feature: '预览',
  angle: '先看结果',
  reason: '近期提交',
  platforms: ['掘金'] as ['掘金'],
}
function snapshotPlan(): TopicSnapshot {
  return {
    version: 1,
    enabled: false,
    time: '09:00',
    today: '2026-12-31',
    generation: 1,
    lastGeneratedDate: '2026-12-31',
    lastSource: 'daily',
    summary: '已读取 README',
    candidates: [candidate, { ...candidate, feature: '导出', id: 'second', title: '导出指南' }],
    scheduled: [],
    draftTopicId: null,
    features: [
      { name: '预览', count: 2, available: { image: 1, gif: 1, video: 0 }, outdatedCount: 1 },
      { name: '导出', count: 0, available: { image: 0, gif: 0, video: 0 }, outdatedCount: 0 },
    ],
  }
}
const reply = (data: TopicSnapshot) => ({ ok: true, data })
const byText = (selector: string, label: string) =>
  [...container.querySelectorAll<HTMLElement>(selector)].find((el) =>
    el.textContent?.includes(label),
  )!
const press = async (label: string, selector = '.topic-page button') =>
  act(async () => byText(selector, label).click())
const unsubscribe = vi.fn()
let changed: () => Promise<void>
const file = (name: string) => ({ type: 'file' as const, name, path: '/demo/' + name })
const record = (status: string) => ({
  id: status,
  kind: 'article-publishing',
  title: '文章 ' + status,
  updatedAt: '2026-12-01',
  articlePublishing: { accountId: 'account', execution: { status } },
})
const snapshot = (...statuses: string[]) => ({
  success: true,
  data: { affairs: statuses.map(record) },
})

function Shell() {
  const ref = useProjectNavigationScope().projectRef
  const tab = useTabStore((s) => s.tabs.find((item) => item.id === s.activeTabId))
  useBoundTabNavigation(tab)
  return (
    <PublishingHistoryProvider workspaceRef={ref}>
      <ActivityBar />
      <Sidebar />
      {tab?.type === 'promotion' && <PromotionInfoTab tabId={tab.id} stage={tab.promotionStage} />}
    </PublishingHistoryProvider>
  )
}

const find = (selector: string) => container.querySelector<HTMLElement>(selector)!
const openList = async () => {
  await act(async () => find('.cap-select-btn').click())
  return document.querySelector<HTMLElement>('.cap-select-menu')!
}
const click = async (selector: string) => {
  const parent = selector.startsWith('[data-capability=') ? await openList() : container
  await act(async () => parent.querySelector<HTMLElement>(selector)!.click())
}
const publishingCount = async () => {
  const menu = await openList()
  const count = menu.querySelector(badge)?.textContent ?? null
  await click('.cap-select-btn')
  return count
}
const stage = (n: number) => click(`[data-capability="${promotionStages[n - 1].panelId}"]`)
const active = () => useTabStore.getState().getActiveTab()
const badge = '[data-capability="promotion-publish"] [role=status]'
const entry = '[data-capability="promotion-assets"]'

function openProject(ref: typeof workspace) {
  useWorkspaceStore.setState({
    activeWorkspaceRef: ref,
    settingsSnapshot: {
      workspacePath: ref.path,
      revision: null,
      status: 'missing',
      settings: { name: '项目', version: 1, type: 'general' },
    },
  })
}

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('crypto', webcrypto)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  HTMLElement.prototype.scrollIntoView = vi.fn()
  getSnapshot.mockReset().mockResolvedValue(snapshot())
  unsubscribe.mockClear()
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  topics.mockReset().mockResolvedValue(reply(snapshotPlan()))
  vi.stubGlobal('cclinkStudio', {
    companyWorkspace: {
      onChanged: () => () => {},
      listDashboards: vi.fn(async () => ({ success: true, data: [] })),
    },
    promotionTopics: {
      command: topics,
      onChanged: (fn: typeof topicChanged) => {
        topicChanged = fn
        return () => {}
      },
    },
    webAffairs: {
      getSnapshot,
      onChanged: (listener: typeof changed) => {
        changed = listener
        return unsubscribe
      },
    },
    projectAffair: {
      listProjectAffairs: async () => ({ success: true, data: [] }),
      onChanged: () => () => {},
    },
    historyFiles: { list: async () => ({ success: true, data: [] }), onChanged: () => () => {} },
    scheduledTasks: { inspect: async () => ({ tasks: [] }), onChanged: () => () => {} },
    git: { getSnapshot: async () => null },
    workspaceState: { listDiaryChanges: async () => [] },
    fs: {
      mkdir: vi.fn(async () => {}),
      createFile: vi.fn(async () => {}),
      readDir: vi.fn(async (path: string) =>
        path === '/demo/运营' ? [{ name: '原稿', path: '/demo/运营/原稿', type: 'directory' }] : [],
      ),
      promotionWriting: async () => ({
        success: true,
        index: {
          version: 1,
          topics: [
            { id: 'local:old', title: '先前主题', scheduled: false },
            { id: 'schedule:first', title: '预览指南', scheduled: true, featureFolder: '预览' },
          ],
          drafts: [],
        },
      }),
      promotionAssets: async () => ({
        success: true,
        warnings: [],
        library: { folders: [], selected: null },
      }),
      watchDir: async () => () => {},
      resolveLocalFile: async (path: string) => ({ path, workspacePath: workspace.path, size: 4 }),
    },
  })
  useWorkspaceStore.setState((s) => ({ generation: s.generation + 1 }))
  openProject(workspace)
  useUIStore.setState(useUIStore.getInitialState())
  for (const { panelId } of promotionStages) useUIStore.getState().pinCapability(panelId, true)
  useTabStore.setState(useTabStore.getInitialState())
  useFsStore.setState({
    ...useFsStore.getInitialState(),
    workspacePath: workspace.path,
    refreshWorkspace: vi.fn(async () => {}),
    selectedPath: null,
    tree: [
      file('README.md'),
      file('index.ts'),
      file('任务.work.md'),
      {
        type: 'directory',
        name: 'docs',
        path: '/demo/docs',
        expanded: true,
        children: [file('docs/稿.markdown'), file('docs/cover.png')],
      },
    ],
  })
  useTabStore.getState().openTab({
    type: 'editor',
    filePath: '/demo/README.md',
    title: 'README.md',
    icon: 'M',
    workspaceRef: workspace,
  })
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  useContextMenuStore.setState(useContextMenuStore.getInitialState())
  container.remove()
  vi.unstubAllGlobals()
})

it.each([
  ['general', false, 'promotion-publish'],
  ['electronics', false, 'promotion-publish'],
  ['company', true, 'files'],
  ['diary', true, 'files'],
  ['general', true, 'files'],
  ['diary', false, 'files'],
] as const)(
  'restores retired publishing panel for %s (fixed %s)',
  async (type, fixed, expected) => {
    const { settingsSnapshot } = useWorkspaceStore.getState()
    const { spaces } = useFixedSpacesStore.getState()
    try {
      const space = { workspacePath: workspace.path, projectId: 'project' }
      useFixedSpacesStore.setState({
        spaces: {
          version: 1,
          legacyDefaultPath: '',
          company: fixed && type === 'company' ? space : null,
          personal: fixed && type !== 'company' ? space : null,
        },
      })
      useWorkspaceStore.setState({
        settingsSnapshot: {
          workspacePath: workspace.path,
          customSpace: false,
          revision: null,
          status: 'saved',
          settings: { name: '空间', version: 1, type },
        },
      })
      useUIStore.getState().hydrateFromWorkspaceState({
        activePanel: 'article-publishing',
        capabilities: {
          visible: ['article-publishing', 'promotion'],
          order: ['article-publishing', 'promotion'],
        },
      })
      await act(async () => root.render(<Shell />))
      expect(useUIStore.getState().activePanel).toBe(expected)
      expect(find(entry)).toBeNull()
      expect(find('[data-capability="promotion-publish"]')).toBeNull()
      expect(find('.promotion-stages')).toBeNull()
      if (expected === 'promotion-publish')
        expect(find('.promotion-sidebar .sidebar-header-title').textContent).toBe('投稿管理')
      if (expected === 'files') expect(find('.file-tree')).toBeTruthy()
    } finally {
      await act(async () => root.render(null))
      useWorkspaceStore.setState({ settingsSnapshot })
      useFixedSpacesStore.setState({ spaces })
    }
  },
)

it.each(['company', 'diary', 'general', 'electronics'] as const)(
  'waits for matching settings before restoring the retired panel in %s',
  async (type) => {
    const scan = vi.spyOn(window.cclinkStudio.fs, 'promotionAssets')
    const settingsSnapshot = useWorkspaceStore.getState().settingsSnapshot!
    useWorkspaceStore.setState({ settingsSnapshot: null })
    useUIStore.getState().hydrateFromWorkspaceState({ activePanel: 'article-publishing' })
    await act(async () => root.render(<Shell />))
    expect(find('.file-tree')).toBeTruthy()
    expect(find('.promotion-stages')).toBeNull()
    expect(useUIStore.getState().activePanel).toBe('files')
    await act(async () => {
      useWorkspaceStore.setState({
        settingsSnapshot: { ...settingsSnapshot, workspacePath: '/previous' },
      })
    })
    expect(find('.promotion-stages')).toBeNull()
    expect(scan).not.toHaveBeenCalled()
    await act(async () => {
      useWorkspaceStore.setState({
        settingsSnapshot: {
          ...settingsSnapshot,
          status: type === 'general' ? 'missing' : 'saved',
          settings: { ...settingsSnapshot.settings, type },
        },
      })
    })
    const project = type === 'general' || type === 'electronics'
    expect(useUIStore.getState().activePanel).toBe(project ? 'promotion-publish' : 'files')
    expect(!!find('.promotion-sidebar')).toBe(project)
    expect(scan).not.toHaveBeenCalled()
    if (!project) expect(find('.file-tree')).toBeTruthy()
  },
)

it.each(['diary', 'company', 'general'] as const)(
  'keeps the retired panel on files through failed settings and retries in %s',
  async (type) => {
    const scan = vi.spyOn(window.cclinkStudio.fs, 'promotionAssets')
    const fallback = useWorkspaceStore.getState().settingsSnapshot!
    const saved = {
      ...fallback,
      status: 'saved' as const,
      settings: { ...fallback.settings, type },
    }
    const getSettings = vi.fn().mockResolvedValueOnce(saved)
    Object.assign(window.cclinkStudio.workspaceState, { getSettings })
    const { refreshSettings, commitActiveWorkspace } = useWorkspaceStore.getState()
    await refreshSettings()
    expect(useWorkspaceStore.getState().settingsSnapshot).toEqual(saved)

    let fail!: () => void
    getSettings.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = () => reject(new Error('getSettings unavailable'))
      }),
    )
    const previousKey = getWorkspaceStateKey()
    onTestFinished(() => setWorkspaceStateKey(previousKey))
    commitActiveWorkspace(workspace)
    useUIStore.getState().hydrateFromWorkspaceState({ activePanel: 'article-publishing' })
    await act(async () => root.render(<Shell />))
    const expectFiles = () => {
      expect(scan).not.toHaveBeenCalled()
      expect(find('.promotion-sidebar')).toBeNull()
      expect(find('.file-tree')).toBeTruthy()
    }
    expectFiles()
    await act(async () => fail())
    expect(useWorkspaceStore.getState().settingsSnapshot?.status).toBe('unavailable')
    expectFiles()
    expect(find(entry)).toBeNull()
    // A restored submission tab can request the panel without a user click.
    await act(async () => useUIStore.getState().showPanel('promotion-publish'))
    expectFiles()
    getSettings.mockResolvedValueOnce({ ...fallback, status: 'invalid' })
    await act(async () => refreshSettings())
    expectFiles()

    getSettings.mockResolvedValueOnce(saved)
    await act(async () => refreshSettings())
    if (type === 'general') {
      expect(find('.promotion-sidebar .sidebar-header-title').textContent).toBe('投稿管理')
      expect(scan).not.toHaveBeenCalled()
    } else {
      expectFiles()
      expect(find(entry)).toBeNull()
    }
  },
)

it('opens promotion on the first explicit project click after a failed panel restore', async () => {
  const scan = vi.spyOn(window.cclinkStudio.fs, 'promotionAssets')
  Object.assign(window.cclinkStudio.workspaceState, {
    getSettings: vi.fn().mockRejectedValue(new Error('getSettings unavailable')),
  })
  await useWorkspaceStore.getState().refreshSettings()
  useUIStore.getState().hydrateFromWorkspaceState({ activePanel: 'article-publishing' })
  await act(async () => root.render(<Shell />))
  expect(scan).not.toHaveBeenCalled()
  expect(find('.file-tree')).toBeTruthy()
  await click('button[aria-label="全部"]')
  await act(async () =>
    document.querySelector<HTMLButtonElement>('.activity-popup ' + entry)!.click(),
  )
  expect(useUIStore.getState().sidebarVisible).toBe(true)
  expect(find('.promotion-sidebar .sidebar-header-title')).toBeNull()
  expect(active()?.promotionStage).toBe('assets')
  expect(useUIStore.getState().agentPanelMode).toBe('right')
  expect(scan).toHaveBeenCalledOnce()
})

it.each(['promotion-writing', 'files'])(
  'reveals a draft arriving after its editor opens in %s',
  async (panel) => {
    await act(async () => root.render(<Shell />))
    await click(`[data-capability="${panel}"]`)
    await click('.file-tree-item.file')
    expect(useFsStore.getState().selectedPath).toBe('/demo/README.md')
    await act(async () => createOperationsDraft())
    const path = active()!.filePath!
    expect(path).toMatch(/^\/demo\/运营\/原稿\/运营稿-.+\.md$/)
    expect(window.cclinkStudio.fs.createFile).toHaveBeenCalledWith(path)
    expect(find('.file-tree').textContent).not.toContain('运营')
    // First the parent appears. Expanding it loads 原稿, whose first listing is still empty.
    await act(async () => {
      useFsStore.setState((state) => ({
        tree: [...state.tree, { type: 'directory', path: '/demo/运营', name: '运营' }],
      }))
    })
    expect(useFsStore.getState().expandedPaths).toEqual(['/demo/运营', '/demo/运营/原稿'])
    vi.mocked(window.cclinkStudio.fs.readDir).mockResolvedValueOnce([
      { type: 'file', name: active()!.title, path, extension: '.md', size: 0, modifiedAt: 0 },
    ])
    await act(async () => {
      await useFsStore.getState().refreshDir('/demo/运营/原稿')
    })
    expect(find('.file-tree-item.selected').title).toBe(path)
    expect(useFsStore.getState().selectedPath).toBe(path)
    await click('.file-tree-item[title="/demo/运营"]')
    expect(find('.file-tree-item[title="/demo/运营"]').getAttribute('aria-expanded')).toBe('false')
    expect(useFsStore.getState().selectedPath).toBe('/demo/运营')
  },
)

it('keeps a newer explicit selection while a draft is waiting for its directory', async () => {
  await act(async () => root.render(<Shell />))
  await click(entry)
  await stage(3)
  await act(async () => createOperationsDraft())
  await click('.file-tree-item[title="/demo/docs"]')
  await act(async () => {
    useFsStore.setState((state) => ({
      tree: [...state.tree, { type: 'directory', path: '/demo/运营', name: '运营' }],
    }))
  })
  expect(find('.file-tree-item.selected').title).toBe('/demo/docs')
  expect(window.cclinkStudio.fs.readDir).not.toHaveBeenCalled()
})

it('uses the sidebar context target for pointer and keyboard, preserving file row menus', async () => {
  await act(async () => root.render(<Shell />))
  await click(entry)
  await stage(3)
  const sidebar = find('.promotion-sidebar')
  const header = find('.promotion-sidebar .sidebar-header-title')
  const row = find('.file-tree-item.file')
  const target = { kind: 'sidebar', panelId: 'promotion-writing', workspaceKey: workspace.path }
  expect(sidebar.tabIndex).toBe(0)
  for (const keyboard of [false, true]) {
    for (const element of [keyboard ? sidebar : header, row]) {
      const event = keyboard
        ? new KeyboardEvent('keydown', {
            key: 'F10',
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          })
        : new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      await act(async () => {
        element.dispatchEvent(event)
      })
      const menu = useContextMenuStore.getState()
      expect(event.defaultPrevented).toBe(true)
      expect(menu.open).toBe(true)
      expect(menu.target).toMatchObject(
        element === row ? { kind: 'file', path: row.title } : target,
      )
      expect(menu.focusReturn).toBe(element === row ? row : sidebar)
      menu.hide('execute')
    }
  }
})

it('keeps the active editor on snapshot restoration and opens assets only on explicit selection', async () => {
  const editor = active()
  useUIStore.getState().hydrateFromWorkspaceState({
    activePanel: 'promotion-assets',
    agentPanelMode: 'hidden',
    capabilities: useUIStore.getState().capabilities,
  })
  await act(async () => root.render(<Shell />))
  expect(find('.pa-side')).toBeTruthy()
  expect(active()).toBe(editor)
  expect(useUIStore.getState().agentPanelMode).toBe('hidden')
  await click(entry)
  expect(active()?.promotionStage).toBe('assets')
  expect(useUIStore.getState().agentPanelMode).toBe('right')
})

it('switches among four project chats, then returns to the original file and draft', async () => {
  const agent = useAgentStore.getState
  const ordinary = createProjectConversation(workspace)
  agent().setInput('普通草稿', ordinary)
  getSnapshot.mockResolvedValue(snapshot('waiting-human', 'running'))
  topics.mockResolvedValue(
    reply({
      ...snapshotPlan(),
      scheduled: [{ ...candidate, date: '2026-12-30', status: 'ready' }],
    }),
  )
  await act(async () => root.render(<Shell />))
  const editor = active()
  await click(entry)
  const assetTab = active()
  expect(assetTab?.promotionStage).toBe('assets')
  expect(find('.promotion-stages')).toBeNull()
  expect(useUIStore.getState().activePanel).toBe('promotion-assets')
  expect(find('.pa-side')).toBeTruthy()
  await stage(3)
  expect(find('.file-tree').textContent).toContain('稿.markdown')
  expect(find('.file-tree').textContent).not.toMatch(/index.ts|cover.png|任务.work.md/)
  for (const { id, name, label, panelId } of promotionStages) {
    await click(`[data-capability="${panelId}"]`)
    const chat = await boundConversationId(workspace, id, id)
    await vi.waitFor(() =>
      expect(useBoundTab.getState()).toMatchObject({ phase: 'ready', conversationId: chat }),
    )
    expect(useUIStore.getState()).toMatchObject({
      activePanel: panelId,
      agentPanelMode: 'right',
      agentContentMode: 'chat',
    })
    expect(active()).toMatchObject({ promotionStage: id, title: id === 'assets' ? name : label })
    expect(agent().activeConversationId).toBe(chat)
    expect(agent().conversations[chat].title).toBe(name + ' · 项目')
    const binding = useBoundTab.getState()
    if (id === 'topics') {
      await press('已排期主题')
      await press('预览', '.topic-side nav button')
      expect(boundMessage('检查', chat, workspace)).toMatch(
        /已排期主题.*预览.*预览指南.*2026-12-30/,
      )
    }
    if (id === 'publish') {
      await click('.submission-summary button:nth-child(2)')
      expect(boundMessage('检查', chat, workspace)).toMatch(/published.*1 项.*文章 waiting-human/)
    }
    expect(useBoundTab.getState()).toBe(binding)
    const wire = boundMessage('检查', chat, workspace)
    expect(editableBoundText(wire, chat)).toBe('检查')
    if (id !== 'drafts') {
      expect(wire).toContain(name + '上下文')
      act(() => {
        const key = agent().enqueueMessage(wire, chat)!
        expect(agent().editQueuedMessage(key, chat)).toBe(true)
      })
      expect(agent().input).toBe('检查')
    }
  }
  const publishTab = active()
  await act(async () => useTabStore.getState().activateTab(editor!.id))
  expect(agent().activeConversationId).toBe(ordinary)
  expect(agent().input).toBe('普通草稿')
  await stage(4)
  expect(useUIStore.getState().activePanel).toBe('promotion-publish')
  act(() => useUIStore.getState().showProjectNav())
  expect(useUIStore.getState().activePanel).toBe('workspace-home')
  await stage(4)
  expect(useUIStore.getState().activePanel).toBe('promotion-publish')
  await click('[aria-label="切回项目文件树"]')
  expect(find('.file-tree').textContent).toContain('index.ts')
  expect(active()?.id).toBe(publishTab?.id)
  await click(entry)
  await stage(3)
  await click('.file-tree-children .file-tree-item.file')
  expect(active()).toMatchObject({ type: 'editor', filePath: '/demo/docs/稿.markdown' })
  await click('[data-capability="files"]')
  await click('.file-tree-children .file-tree-item.file')
  expect(useTabStore.getState().tabs).toHaveLength(6)
  expect(useTabStore.getState().tabs).toContainEqual(editor)
})

it('keeps the actionable badge on the unpinned publishing tile and highlights 全部', async () => {
  useUIStore.setState({ capabilities: useUIStore.getInitialState().capabilities })
  getSnapshot.mockResolvedValueOnce(snapshot('failed', 'draft'))
  await act(async () => root.render(<Shell />))
  expect(await publishingCount()).toBeNull()
  await click('.activity-all')
  expect(
    document.querySelector('.activity-popup [data-capability="promotion-publish"] [role=status]')
      ?.textContent,
  ).toBe('1')
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('.activity-popup [data-capability="promotion-publish"]')!
      .click(),
  )
  expect(find('.activity-all').getAttribute('aria-pressed')).toBe('true')
  expect(find('.submission-platforms')).toBeTruthy()
  expect(useUIStore.getState().capabilities.visible).toEqual([])
})

it('counts only actionable article executions, updates from WebAffair and opens real publishing tabs', async () => {
  const result = snapshot(
    'waiting-human',
    'failed',
    'interrupted',
    'result-unknown',
    'running',
    'draft',
    'checking-runtime',
    'published',
    'preparing',
    'cancelled',
  )
  result.data.affairs.push({ ...record('failed'), kind: 'generic' })
  getSnapshot.mockResolvedValueOnce(result)
  await act(async () => root.render(<Shell />))
  expect(await publishingCount()).toBe('4')
  await click(entry)
  await stage(4)
  expect(find('.promotion-sidebar .sidebar-header').textContent).toContain('待我处理 4')
  expect(getSnapshot).toHaveBeenCalledTimes(1)
  await click('.submission-platforms [aria-label="CSDN"]')
  await click('.article-publishing-history-row')
  expect(active()).toMatchObject({
    type: 'article-publishing',
    articlePublishing: { affairId: 'waiting-human' },
    workspaceRef: workspace,
  })
  expect(find('[aria-label="新建文章发布"]')).toBeNull()
  expect(find('[aria-label="选择 Markdown"]')).toBeTruthy()
  getSnapshot.mockResolvedValueOnce(snapshot('published'))
  await act(async () => changed())
  expect(await publishingCount()).toBeNull()
  expect(find('.article-publishing-history-row').textContent).toContain('已发布')
  getSnapshot.mockRejectedValueOnce(new Error('记录不可读'))
  await act(async () => changed())
  expect(await publishingCount()).toBeNull()
  expect(find('.promotion-sidebar').textContent).not.toContain('无待处理')
  expect(find('.article-publishing-error').textContent).toContain('记录不可读')
  getSnapshot.mockResolvedValueOnce(snapshot('interrupted'))
  await click('.article-publishing-error button')
  expect(await publishingCount()).toBe('1')
  expect(find('.article-publishing-error')).toBeNull()
})

it('drops out-of-order changes and late results from the previous workspace', async () => {
  let late!: (value: ReturnType<typeof snapshot>) => void
  let old!: typeof late
  getSnapshot
    .mockReturnValueOnce(
      new Promise((resolve) => {
        late = resolve
      }),
    )
    .mockResolvedValueOnce(snapshot('failed'))
    .mockReturnValueOnce(
      new Promise((resolve) => {
        old = resolve
      }),
    )
  await act(async () => root.render(<Shell />))
  await act(async () => changed())
  await act(async () => late(snapshot('published')))
  expect(await publishingCount()).toBe('1')
  const request = changed()
  const next = localWorkspaceRef('/other')
  await act(async () => {
    openProject(next)
  })
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(getSnapshot).toHaveBeenLastCalledWith({ workspaceRef: next })
  await act(async () => {
    old(snapshot('failed', 'interrupted'))
    await request
  })
  expect(await publishingCount()).toBeNull()
})

async function enterTopics() {
  await act(async () => root.render(<Shell />))
  await click(entry)
  await stage(2)
  expect(active()?.promotionStage).toBe('topics')
  await press('今日自动出题', '.topic-side nav button')
  expect(active()?.promotionStage).toBe('topics')
}

it('sends a single generation request on rapid clicks and ignores its late reply after a switch', async () => {
  await enterTopics()
  let finish!: () => void
  topics.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(reply({ ...snapshotPlan(), candidates: [] }))
      }),
  )
  const generate = byText('.topic-page button', '立即生成今日题目')
  await act(async () => {
    for (let i = 0; i < 8; i++) generate.click()
  })
  expect(topics.mock.calls.filter(([, cmd]) => cmd.type === 'generate')).toHaveLength(1)
  await act(async () => {
    useWorkspaceStore.setState((state) => ({
      activeWorkspaceRef: localWorkspaceRef('/other'),
      generation: state.generation + 1,
      settingsSnapshot: { ...state.settingsSnapshot!, workspacePath: '/other' },
    }))
  })
  await act(async () => finish())
  expect(topics.mock.calls.filter(([, cmd]) => cmd.type === 'generate')).toHaveLength(1)
  expect(find('.topic-count')?.textContent).not.toBe('0')
})

it('lets a platform edit supersede a background plan refresh without disabling the checkbox', async () => {
  const scheduled = { ...candidate, status: 'ready' as const, date: '2026-12-30' }
  const plan = { ...snapshotPlan(), candidates: [], scheduled: [scheduled] }
  topics.mockResolvedValue(reply(plan))
  await enterTopics()
  await press('已排期主题', '.topic-side nav button')
  let finish!: () => void
  topics.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(reply(plan))
      }),
  )
  await act(async () => topicChanged('/demo'))
  const selector = '.topic-form input[type=checkbox]'
  expect(find(selector).matches(':disabled')).toBe(false)
  const platforms: ['掘金', '知乎'] = ['掘金', '知乎']
  topics.mockResolvedValue(reply({ ...plan, scheduled: [{ ...scheduled, platforms }] }))
  await click(selector)
  expect(topics).toHaveBeenLastCalledWith('/demo', {
    type: 'edit',
    id: candidate.id,
    date: scheduled.date,
    platforms,
  })
  await act(async () => finish())
  expect(find(selector).matches(':checked')).toBe(true)
})

it('keeps both selectors on one tab, reflects real command replies and carries a topic to manuscripts', async () => {
  const plan = snapshotPlan()
  await enterTopics()
  expect(find('.topic-count').textContent).toBe('2')
  expect(find('.topic-page').textContent).toContain('未调用模型')
  expect(find('.topic-warning').textContent).toContain('不授予自动公开发布权限')
  await click('.topic-card .topic-row:last-child button')
  expect(container.querySelectorAll('.topic-card')).toHaveLength(1)
  await press('全部功能', '.topic-side nav button')
  await press('预览', '.topic-side nav button')
  expect(container.querySelectorAll('.topic-card')).toHaveLength(1)
  await press('全部功能', '.topic-side nav button')
  await press('立即生成今日题目')
  expect(topics).toHaveBeenLastCalledWith('/demo', { type: 'generate' })
  const scheduled = { ...candidate, status: 'ready' as const, date: '2026-12-30' }
  plan.candidates = plan.candidates.slice(1)
  plan.scheduled = [scheduled]
  topics.mockResolvedValueOnce(reply(plan))
  await press('采纳并排期')
  expect(topics).toHaveBeenLastCalledWith('/demo', { type: 'adopt', id: 'first' })
  expect(find('.topic-count').textContent).toBe('1')
  topics.mockResolvedValue(reply({ ...plan, candidates: [] }))
  await press('跳过')
  expect(topics).toHaveBeenLastCalledWith('/demo', { type: 'skip', id: 'second' })
  await press('已排期主题', '.topic-side nav button')
  expect(find('.topic-item').textContent).toContain('已延期')
  expect(find('.topic-form').textContent).toContain('独立文案')
  const edited = { ...scheduled, platforms: ['掘金', '知乎'] as ['掘金', '知乎'] }
  topics.mockResolvedValue(reply({ ...plan, scheduled: [edited] }))
  await click('.topic-form input[type=checkbox]')
  expect(topics).toHaveBeenLastCalledWith('/demo', {
    type: 'edit',
    id: 'first',
    date: scheduled.date,
    platforms: edited.platforms,
  })
  await press('排期日历')
  expect(find('.topic-warning').textContent).toContain('排期只做节奏提醒，不授予自动公开发布权限')
  expect(container.querySelectorAll('.topic-grid section')).toHaveLength(7)
  await press('月视图')
  expect(container.querySelectorAll('.topic-grid section')).toHaveLength(35)
  await click('.topic-grid button')
  const moved = { ...edited, date: '2027-01-01' }
  topics.mockResolvedValue(reply({ ...plan, scheduled: [moved] }))
  await press('明天', 'dialog button')
  expect(topics).toHaveBeenLastCalledWith('/demo', {
    type: 'edit',
    id: 'first',
    date: '2027-01-01',
    platforms: edited.platforms,
  })
  await press('完成并查看排期')
  expect(find('.topic-grid section[aria-label="2027-01-01"]').textContent).toContain('预览指南')
  await press('已排期主题')
  topics.mockResolvedValue(
    reply({ ...plan, scheduled: [{ ...moved, status: 'handed' }], draftTopicId: moved.id }),
  )
  await press('去写各平台文案')
  expect(topics).toHaveBeenCalledWith('/demo', { type: 'handoff', id: 'first' })
  expect(useUIStore.getState().activePanel).toBe('promotion-writing')
  expect(find('.topic-context').textContent).toMatch(/预览.*2027-01-01.*先看结果/)
  expect(find('.pw-current').textContent).toContain('0/2 定稿')
  expect(active()?.promotionStage).toBe('drafts')
  expect(find('.pw-current').textContent).toContain('预览指南')
  expect(find('.pw-box').textContent).toContain('预览')
  expect(find('.topic-actions [aria-label="新建知乎稿件"]')).toBeTruthy()
  expect(useTabStore.getState().tabs.map((t) => t.type)).toEqual([
    'editor',
    'promotion',
    'promotion',
    'promotion',
  ])
  await press('返回排期', '.topic-context button')
  expect(find('.topic-item').textContent).toContain('已转稿件')
})

it('locates the selected scheduled theme across months and can jump to the oldest overdue one', async () => {
  const scheduled = [
    { ...candidate, id: 'late', status: 'ready' as const, date: '2026-07-11' },
    { ...candidate, id: 'future', status: 'ready' as const, date: '2027-03-08' },
  ]
  topics.mockResolvedValue(reply({ ...snapshotPlan(), scheduled }))
  await enterTopics()
  await press('已排期主题')
  await click('.topic-item:last-child')
  await press('在日历中查看')
  expect(find('.topic-grid section[aria-label="2027-03-08"] button')).toBeTruthy()
  await press('月视图')
  await click('.topic-late')
  expect(find('.topic-grid section[aria-label="2026-07-11"] button').textContent).toContain(
    '已延期',
  )
})

it('consumes a live library handoff once, filters both views and keeps the feature on generate and create', async () => {
  await enterTopics()
  await press('排期日历')
  await act(async () => goToTopics(workspace, '预览'))
  expect(takeTopicSource(workspace)).toBeUndefined()
  expect(find('.topic-source').textContent).toContain('宣发素材库/预览')
  expect(find('.topic-source').textContent).toMatch(
    /2 份可用素材.*效果图 1.*动图 1.*视频 0.*已跳过 1 份过期素材/,
  )
  expect(find('.topic-count').textContent).toBe('1')
  expect(find('[aria-label="核心功能"] [aria-pressed=true]').textContent).toContain('预览')
  expect(container.querySelectorAll('.topic-card')).toHaveLength(1)
  await press('基于此功能生成选题')
  expect(topics).toHaveBeenLastCalledWith('/demo', { type: 'generate', feature: '预览' })
  expect(find('.topic-card').textContent).toContain('预览指南')
  expect(container.querySelectorAll('.topic-card')).toHaveLength(1)
  await press('基于此功能新建主题')
  expect(container.querySelector<HTMLSelectElement>('dialog select')!.value).toBe('预览')
  const manual = { title: '新预览', feature: '预览', date: '2027-01-01', angle: '', platforms: [] }
  topics.mockResolvedValueOnce(
    reply({ ...snapshotPlan(), scheduled: [{ ...manual, id: 'new', status: 'ready' }] }),
  )
  await act(async () => {
    container.querySelector<HTMLInputElement>('[name=title]')!.value = manual.title
    find('dialog form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  expect(topics).toHaveBeenLastCalledWith('/demo', { type: 'create', topic: manual })
  expect(find('.topic-item').textContent).toContain('新预览')
  expect(find('.topic-source').textContent).toContain('预览')
  await act(async () => goToTopics(workspace, '导出'))
  expect(find('.topic-card').textContent).toContain('导出指南')
  expect(find('.topic-source').textContent).toContain('0 份可用素材')
  await press('全部功能', '.topic-side nav button')
  expect(find('.topic-source')).toBeNull()
  await act(async () => {
    window.dispatchEvent(new CustomEvent(topicSourceEvent, { detail: { featureId: '伪造' } }))
  })
  expect(find('.topic-source')).toBeNull()
  expect(container.querySelectorAll('.topic-card')).toHaveLength(2)
})

it('disables a missing source and discards the handoff on same-path reactivation', async () => {
  await enterTopics()
  await act(async () => goToTopics(workspace, '已移走'))
  expect(find('.topic-source').textContent).toContain('功能目录已移动')
  expect(byText('.topic-page button', '基于此功能生成选题').hasAttribute('disabled')).toBe(true)
  expect(find('.topic-source button').hasAttribute('disabled')).toBe(true)
  await act(async () => {
    useWorkspaceStore.setState((s) => ({ generation: s.generation + 1 }))
  })
  expect(find('.topic-source')).toBeNull()
  expect(container.querySelectorAll('.topic-card')).toHaveLength(2)
})

it('sets local auto generation and creates a topic even without an asset library', async () => {
  const plan: TopicSnapshot = {
    ...snapshotPlan(),
    features: [],
    candidates: [],
    assetNotice: '未找到宣发素材库/',
  }
  topics.mockResolvedValue(reply(plan))
  await enterTopics()
  expect(find('.topic-page').textContent).toContain('未找到宣发素材库/')
  topics.mockResolvedValue(reply({ ...plan, enabled: true }))
  await click('.topic-side [role=switch]')
  expect(topics).toHaveBeenLastCalledWith('/demo', {
    type: 'settings',
    time: '09:00',
    enabled: true,
  })
  const time = find('.topic-side input[type=time]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(time, '10:30')
    time.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(topics).toHaveBeenLastCalledWith('/demo', {
    type: 'settings',
    time: '10:30',
    enabled: true,
  })
  await press('手动新建主题', '.topic-side button')
  const manual = {
    title: '本地主题',
    angle: '离线操作',
    date: '2027-01-01',
    feature: null,
    platforms: [],
  }
  topics.mockResolvedValue(
    reply({ ...plan, scheduled: [{ ...manual, id: 'manual', status: 'ready' }] }),
  )
  await act(async () => {
    container.querySelector<HTMLInputElement>('[name=title]')!.value = manual.title
    container.querySelector<HTMLTextAreaElement>('[name=angle]')!.value = manual.angle
    find('dialog form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  expect(topics).toHaveBeenLastCalledWith('/demo', {
    type: 'create',
    topic: manual,
  } satisfies TopicCommand)
  expect(find('.topic-item').textContent).toContain('本地主题')
  expect(find('dialog')).toBeNull()
})

it('ignores foreign events and stale replies, and refreshes both views after an automatic batch', async () => {
  await enterTopics()
  const count = topics.mock.calls.length
  await act(async () => topicChanged('/other'))
  expect(topics).toHaveBeenCalledTimes(count)
  topics.mockResolvedValueOnce(reply({ ...snapshotPlan(), candidates: [candidate] }))
  await act(async () => topicChanged('/demo'))
  expect(find('.topic-count').textContent).toBe('1')
  expect(container.querySelectorAll('.topic-card')).toHaveLength(1)
  let finish!: (result: unknown) => void
  topics.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await press('立即生成今日题目')
  topics.mockResolvedValue(reply({ ...snapshotPlan(), candidates: [], features: [] }))
  await act(async () => {
    useWorkspaceStore.setState((state) => ({
      activeWorkspaceRef: localWorkspaceRef('/other'),
      generation: state.generation + 1,
      settingsSnapshot: { ...state.settingsSnapshot!, workspacePath: '/other' },
    }))
  })
  await act(async () => finish(reply(snapshotPlan())))
  expect(find('.topic-count').textContent).toBe('0')
  expect(find('.topic-page').textContent).not.toContain(candidate.title)
})

it.each(['codexhost', 'cclink'] as const)(
  'shows all four stages on %s without routing through local IPC',
  async (transport) => {
    const remote = {
      kind: 'remote' as const,
      transport,
      path: '/demo',
      endpointId: 'remote',
      workspaceId: 'project',
    }
    useWorkspaceStore.setState({ activeWorkspaceRef: remote })
    const listFileTree = vi.fn(async ({ path }) => ({
      success: true,
      tree: { path, name: 'demo', type: 'directory', children: [] },
    }))
    Object.assign(window.cclinkStudio, {
      remote: {
        listFileTree,
        getStatus: async () => ({
          state: 'online',
          capabilities: { file: { tree: true, read: true } },
        }),
      },
    })
    Object.assign(window.cclinkStudio.promotionTopics, {
      history: async () => ({ root: '/snap', snapshot: { affairs: [] } }),
    })
    await act(async () => root.render(<Shell />))
    await click(entry)
    expect(find('.pa-side')).toBeTruthy()
    await stage(2)
    expect(find('[role=switch]').hasAttribute('disabled')).toBe(true)
    expect(container.textContent).toContain('远程项目暂不支持每日调度')
    await click('.topic-side nav button')
    expect(active()).toMatchObject({
      type: 'promotion',
      workspaceRef: remote,
      promotionStage: 'topics',
    })
    await stage(3)
    expect(find('.remote-file-tree')).toBeTruthy()
    await stage(4)
    expect(active()?.promotionStage).toBe('publish')
    await click('.submission-platforms [aria-label="CSDN"]')
    expect(container.textContent).toContain('本机快照项目')
    expect(listFileTree).toHaveBeenCalled()
    expect(topics).not.toHaveBeenCalled()
    expect(getSnapshot).not.toHaveBeenCalled()
  },
)

it('falls back to files without loading publishing history in a company workspace', async () => {
  useWorkspaceStore.setState((s) => ({
    settingsSnapshot: {
      ...s.settingsSnapshot!,
      settings: { ...s.settingsSnapshot!.settings, type: 'company' as const },
    },
  }))
  useUIStore.getState().hydrateFromWorkspaceState({ activePanel: 'article-publishing' })
  getSnapshot.mockResolvedValueOnce(snapshot('waiting-human'))
  await act(async () => root.render(<Shell />))
  expect(useUIStore.getState().activePanel).toBe('files')
  expect(find('.file-tree')).toBeTruthy()
  expect(getSnapshot).not.toHaveBeenCalled()
  expect(find('.promotion-sidebar')).toBeNull()
  expect(find(entry)).toBeNull()
})
