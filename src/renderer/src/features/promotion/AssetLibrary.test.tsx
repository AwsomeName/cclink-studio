// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import {
  boundMessage,
  editableBoundText,
  useBoundTab,
} from '../agent-conversations/bound-tab-context'
import { useBoundTabNavigation } from '../agent-conversations/use-bound-tab-agent'
import { agentPanelSurfaces } from '../../components/agent-panel/agent-panel-surfaces'
import { createProjectConversation } from '../agent-conversations/project-conversations'
import { useAgentStore } from '../../stores/agent-store'
import {
  boundConversationId,
  isBoundConversation,
  scopeWorkspaceAgentSnapshot,
} from '../../utils/conversation-workspace'
import { buildAgentConversationWorkspaceSnapshot } from '../agent-conversations/conversation-workspace-state'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ASSET_TEXT_LIMIT,
  type PromotionAssetsInput,
  type PromotionLibrary,
} from '@shared/promotion-assets'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore, useUIStore, useWorkspaceStore } from '../../stores'
import { useProjectNavigationScope } from '../workspace-open/use-project-navigation-scope'
import { activatePromotion, revealPromotionChat } from './promotion-navigation'
import { promotionPanel } from './promotion-stages'
import { PromotionSidebar } from './PromotionSidebar'
import { PromotionInfoTab } from './PromotionInfoTab'
import { assetProjection, takeTopicSource, topicSourceEvent } from './asset-library'

vi.mock('../../components/workbench/PdfPreview', () => ({ PdfPreview: () => <div data-pdf /> }))
const readTextDocument = vi.fn()
const watchDir = vi.fn()
const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
let workspace = localWorkspaceRef('/project')
const first = '01-会话'
const second = '02-远程'
const promotionAssets = vi.fn()
const showOpenDialog = vi.fn()
const showMessageBox = vi.fn()
const sidebarRender = vi.fn()
const renderFile = vi.fn()
const copy = vi.fn()
function library(folder = first): PromotionLibrary {
  const counts = { image: 1, gif: 1, video: 1 }
  const files: NonNullable<PromotionLibrary['files']> = []
  for (const [folder, name, kind] of [
    [first, '主图.svg', 'image'],
    [first, '流程.gif', 'gif'],
    [first, '演示.mp4', 'video'],
    [first, '功能说明.md', 'markdown'],
    [second, '功能说明.md', 'markdown'],
    ['', '文档.md', 'markdown'],
    ['', '说明.txt', 'text'],
    ['', '摘要.pdf', 'pdf'],
    ['', '声音.mp3', 'audio'],
    ['', '未知.zip', 'other'],
  ] as const)
    files.push({
      folder,
      name,
      kind,
      path: ['/project/宣发素材库', folder, name].filter(Boolean).join('/'),
      size: 987,
      revision: 'v1',
      outdated: false,
    })
  return {
    files,
    folders: [
      { name: first, counts },
      { name: second, counts: { image: 0, gif: 0, video: 0 } },
    ],
    selected: {
      folder,
      document: { content: '说明 ' + folder, hash: 'a'.repeat(64) },
      assets:
        folder === second
          ? []
          : (['image', 'gif', 'video'] as const).map((kind, i) => {
              const name = ['主图.svg', '流程.gif', '演示.mp4'][i]
              return {
                kind,
                name,
                path: '/project/宣发素材库/' + folder + '/' + name,
                size: 987,
                revision: 'v1',
                outdated: false,
              }
            }),
    },
  }
}

function Shell() {
  const stage = useUIStore((s) => promotionPanel(s.activePanel)?.id)
  const { projectRef } = useProjectNavigationScope()
  const tab = useTabStore((s) => s.tabs.find((item) => item.id === s.activeTabId))
  useBoundTabNavigation(tab)
  const claim = agentPanelSurfaces()
    .find((s) => s.id === 'bound-tab')!
    .useClaim()
  return (
    <>
      {claim?.(<span>输入</span>)}
      <React.Profiler id="sidebar" onRender={sidebarRender}>
        <PromotionSidebar stage={stage ?? 'assets'} />
      </React.Profiler>
      {projectRef && tab?.type === 'promotion' && tab.workspaceRef === projectRef && (
        <PromotionInfoTab tabId={tab.id} stage={tab.promotionStage} />
      )}
    </>
  )
}

const find = (selector: string) => container.querySelector<HTMLElement>(selector)!
const click = async (selector: string) => act(async () => find(selector).click())
const fill = async (selector: string, value: string) =>
  act(async () => {
    const el = find(selector)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
const mount = async () => act(async () => root.render(<Shell />))
const response = (data: PromotionLibrary) => ({ success: true, warnings: [], library: data })

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('crypto', webcrypto)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  watchDir.mockReset().mockResolvedValue(() => {})
  readTextDocument.mockReset().mockResolvedValue({ content: '说明', hash: 'a'.repeat(64) })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  workspace = localWorkspaceRef('/project')
  useWorkspaceStore.setState({
    activeWorkspaceRef: workspace,
    settingsSnapshot: {
      workspacePath: workspace.path,
      settings: { version: 1 as const, name: '项目', type: 'general' as const },
      revision: null,
      status: 'saved' as const,
    },
  })
  useUIStore.setState({
    ...useUIStore.getInitialState(),
    activePanel: 'promotion-assets',
  })
  useTabStore.setState(useTabStore.getInitialState())
  promotionAssets
    .mockReset()
    .mockImplementation(async ({ command }: PromotionAssetsInput) =>
      command.action === 'scan'
        ? response(library(command.folder))
        : { success: true, warnings: [] },
    )
  showOpenDialog.mockReset()
  showMessageBox.mockReset()
  renderFile.mockReset().mockImplementation(async (path: string) => {
    const fileName = path.split('/').at(-1)
    if (path.endsWith('pdf')) return { kind: 'pdf', fileName, path, content: new Uint8Array(1) }
    if (path.endsWith('mp4') || path.endsWith('mp3')) {
      const video = path.endsWith('mp4')
      return {
        kind: 'media',
        path,
        fileName,
        mediaKind: video ? 'video' : 'audio',
        playable: true,
        content: 'YQ==',
        mimeType: video ? 'video/mp4' : 'audio/mpeg',
      }
    }
    return {
      kind: 'image',
      path,
      fileName,
      content: 'YQ==',
      mimeType: path.endsWith('gif') ? 'image/gif' : 'image/svg+xml',
    }
  })
  vi.stubGlobal('cclinkStudio', {
    fs: {
      watchDir,
      readTextDocument,
      promotionAssets,
      renderFile,
      pathForFile: () => '/drag/a.md',
      openPath: vi.fn(async () => {}),
    },
    dialog: { showOpenDialog, showMessageBox },
  })
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: copy }, configurable: true })
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  Reflect.deleteProperty(navigator, 'clipboard')
  vi.unstubAllGlobals()
})

const choose = (name: string) => click('.pa-file[title$="/' + name + '"]')
const press = async (label: string) =>
  act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>('.pa-main button')]
      .find((b) => b.textContent === label)!
      .click(),
  )
const draft = () => find('.pa-doc textarea') as HTMLTextAreaElement

it('has no mount side effects on tabs, creates from empty, validates names and reuses one tab', async () => {
  promotionAssets.mockResolvedValueOnce(response({ files: [], folders: [], selected: null }))
  await mount()
  expect(find('.pa-main')).toBeNull()
  expect(useTabStore.getState().tabs).toHaveLength(0)
  await act(async () => activatePromotion(workspace, 'assets'))
  expect(find('.pa-empty').textContent).toContain('拖入')
  await click('.pa-side [aria-label="新建目录"]')
  await fill('.pa-side form input', '../escape')
  expect(find('.pa-side [type=submit]').hasAttribute('disabled')).toBe(true)
  await fill('.pa-side form input', first)
  await click('.pa-side [type=submit]')
  expect(find('.pa-path').textContent).toContain(first + '/功能说明.md')
  await click('.pa-folder button')
  expect(find('.pa-file[title$="流程.gif"]')).toBeNull()
  await fill('.pa-side input[type=search]', 'gif')
  await choose('流程.gif')
  expect(find('.pa-stage img').getAttribute('src')).toContain('data:image/gif')
  expect(useTabStore.getState().tabs).toHaveLength(1)
})

it('treats a drop only as a picker hint and imports confirmed paths at the root', async () => {
  await mount()
  await act(async () => activatePromotion(workspace, 'assets'))
  const drop = async () =>
    act(async () => {
      const event = new Event('drop', { bubbles: true, cancelable: true })
      Object.assign(event, { dataTransfer: { files: [new File(['a'], 'a.md')] } })
      find('.pa-main').dispatchEvent(event)
    })
  showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  await drop()
  expect(showOpenDialog).toHaveBeenCalledWith(
    expect.objectContaining({ defaultPath: '/drag/a.md' }),
  )
  expect(promotionAssets).toHaveBeenCalledTimes(1)
  showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/chosen/b.md'] })
  await drop()
  expect(promotionAssets).toHaveBeenCalledWith({
    workspacePath: workspace.path,
    command: { action: 'import', folder: '', paths: ['/chosen/b.md'] },
  })
})

it('keeps Markdown drafts by path, preserves original hashes on conflict and isolates projects', async () => {
  await mount()
  await choose('文档.md')
  await press('编辑')
  await fill('.pa-doc textarea', 'draft A')
  await choose('功能说明.md')
  await press('编辑')
  await fill('.pa-doc textarea', 'draft B')
  await choose('文档.md')
  expect(draft().value).toBe('draft A')
  promotionAssets.mockResolvedValueOnce({ success: false, error: { message: '文档已修改' } })
  await press('保存文档')
  expect(find('.pa-main [role=alert]').textContent).toContain('文档已修改')
  expect(draft().value).toBe('draft A')
  await press('保存文档')
  expect(promotionAssets).toHaveBeenCalledWith({
    workspacePath: workspace.path,
    command: {
      action: 'save',
      name: '文档.md',
      folder: '',
      content: 'draft A',
      expectedHash: 'a'.repeat(64),
    },
  })
  expect(draft()).toBeNull()
  const activate = async (path: string) =>
    act(async () => {
      const ref = localWorkspaceRef(path)
      useTabStore.setState(useTabStore.getInitialState())
      useWorkspaceStore.setState((s) => ({
        activeWorkspaceRef: ref,
        generation: s.generation + 1,
        settingsSnapshot: { ...s.settingsSnapshot!, workspacePath: path },
      }))
      activatePromotion(ref, 'assets')
    })
  await activate('/other')
  await choose('功能说明.md')
  expect(draft()).toBeNull()
  readTextDocument.mockResolvedValue({ content: '新说明', hash: 'b'.repeat(64) })
  await activate('/project')
  expect(draft().value).toBe('draft B')
  expect(find('.pa-doc [role=alert]').textContent).toContain('已变化')
  expect(find('.pa-doc .pa-primary').hasAttribute('disabled')).toBe(true)
  await press('取消')
})

it('reveals chat only on explicit entry and resumes a left binding without rebinding on file clicks', async () => {
  const ordinary = createProjectConversation(workspace)
  activatePromotion(workspace, 'assets')
  const tabId = useTabStore.getState().activeTabId!
  const hide = () => {
    useTabStore.getState().setTabLayout(tabId, 'focus')
    useUIStore.setState({ agentPanelMode: 'hidden', agentContentMode: 'list' })
  }
  hide()
  await mount()
  await vi.waitFor(() => expect(useBoundTab.getState()?.phase).toBe('ready'))
  expect(useUIStore.getState().agentPanelMode).toBe('hidden')
  expect(useTabStore.getState().getActiveTab()?.workbenchLayout).toBe('focus')
  act(() => useAgentStore.getState().switchConversation(ordinary))
  expect(useBoundTab.getState()?.phase).toBe('left')
  await choose('流程.gif')
  expect(useBoundTab.getState()?.phase).toBe('left')
  await act(async () => activatePromotion(workspace, 'assets'))
  await vi.waitFor(() => expect(useBoundTab.getState()?.phase).toBe('ready'))
  expect(useAgentStore.getState().activeConversationId).toBe(useBoundTab.getState()?.conversationId)
  const check = () => {
    expect(useUIStore.getState()).toMatchObject({
      agentPanelMode: 'right',
      agentContentMode: 'chat',
    })
    expect(useTabStore.getState().getActiveTab()?.workbenchLayout).toBe('standard')
  }
  check()
  act(() => {
    useTabStore.getState().openTab({
      type: 'editor',
      workspaceRef: workspace,
      title: 'README',
      filePath: '/project/README',
      icon: '',
    })
    hide()
  })
  await act(async () => {
    useTabStore.getState().activateTab(tabId)
    revealPromotionChat(tabId)
  })
  check()
})

it('updates the bound header and envelope without rebinding, restores ordinary chat and keeps queued context', async () => {
  const ordinary = createProjectConversation(workspace)
  useAgentStore.getState().setInput('保留', ordinary)
  await mount()
  await choose('流程.gif')
  const id = await boundConversationId(workspace, 'assets', 'assets')
  await vi.waitFor(() => expect(useBoundTab.getState()?.phase).toBe('ready'))
  expect(isBoundConversation(id)).toBe(true)
  expect(await boundConversationId(localWorkspaceRef('/other'), 'assets', 'assets')).not.toBe(id)
  const invalid = scopeWorkspaceAgentSnapshot(
    { conversations: { [id]: { id, messages: null } }, conversationOrder: [id] },
    workspace,
  )
  // Both the disk record and order can report the same unavailable id before hydration.
  expect(invalid.conversationIdMap.has(id)).toBe(false)
  expect(invalid.value).toMatchObject({
    conversationOrder: [],
    unavailableConversationIds: expect.arrayContaining([id]),
  })
  expect(useAgentStore.getState().activeConversationId).toBe(id)
  expect(useAgentStore.getState().conversations[id].title).toBe('素材库 · 项目')
  const queued = boundMessage('整理', id, workspace)
  expect(queued).toContain('宣发素材库/' + first + '/流程.gif')
  const updates = vi.fn()
  const stop = useBoundTab.subscribe(updates)
  for (const [name, selector] of [
    ['主图.svg', 'img'],
    ['演示.mp4', 'video'],
    ['声音.mp3', 'audio'],
    ['摘要.pdf', '[data-pdf]'],
    ['说明.txt', 'pre'],
    ['文档.md', '[role=document]'],
  ]) {
    await choose(name)
    expect(find('.pa-stage ' + selector)).toBeTruthy()
  }
  stop()
  expect(updates).not.toHaveBeenCalled()
  expect(find('.bound-video-title').textContent).toContain('宣发素材库/文档.md')
  expect(boundMessage('再看', id, workspace)).toContain('Markdown')
  expect(queued).not.toContain('文档.md')
  expect(editableBoundText(queued, id)).toBe('整理')
  expect(editableBoundText(queued.replace('大小', '无效'), id)).toContain('素材库上下文')
  expect(boundMessage('test', id, localWorkspaceRef('/other'))).toBe('test')
  expect(
    buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), workspace.path)
      .activeConversationId,
  ).toBe(ordinary)
  expect(useTabStore.getState().tabs).toHaveLength(1)
  await act(async () => {
    useTabStore.getState().openTab({
      type: 'editor',
      workspaceRef: workspace,
      filePath: '/project/readme.md',
      title: 'readme',
      icon: '',
    })
  })
  expect(useAgentStore.getState().activeConversationId).toBe(ordinary)
  expect(useAgentStore.getState().input).toBe('保留')
  await choose('声音.mp3')
  await vi.waitFor(() => expect(useAgentStore.getState().activeConversationId).toBe(id))
  expect(boundMessage('试听', id, workspace)).toContain('声音.mp3')
})

it('watches only assets, falls back on deletion and offers scoped actions for unknown files', async () => {
  await mount()
  await choose('未知.zip')
  await press('用系统应用打开')
  await click('.pa-path')
  expect(copy).toHaveBeenCalledWith('宣发素材库/未知.zip')
  expect(find('.pa-main').textContent).not.toContain('去写稿')
  await press('标需重录')
  await press('删除')
  for (const action of ['mark', 'trash'])
    expect(promotionAssets).toHaveBeenCalledWith(
      expect.objectContaining({
        command: expect.objectContaining({ action, name: '未知.zip', folder: '', revision: 'v1' }),
      }),
    )
  expect(watchDir).toHaveBeenCalledOnce()
  const notify = watchDir.mock.calls[0][1]
  const count = promotionAssets.mock.calls.length
  const change = async (filePath: string) =>
    act(async () => {
      notify({ filePath })
      await new Promise((done) => setTimeout(done, 110))
    })
  await change('/project/宣发/写稿.json')
  expect(promotionAssets).toHaveBeenCalledTimes(count)
  const data = library()
  data.files!.pop()
  promotionAssets.mockResolvedValueOnce(response(data))
  await change('/project/宣发素材库/未知.zip')
  expect(find('.pa-path').textContent).toContain('主图.svg')
})

it('keeps remote browsing read-only even while the dedicated Host session is unavailable', async () => {
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    path: '/project',
    endpointId: 'host',
    workspaceId: 'project',
  } as const
  useWorkspaceStore.setState({ activeWorkspaceRef: ref })
  let modified = 1
  const closeMedia = vi.fn(async () => {})
  const preview = vi.fn(async ({ path }) => ({
    success: true,
    value: path.endsWith('.md')
      ? { kind: 'text', text: '远程文档' + modified, complete: modified === 1 }
      : { kind: 'stream', mediaKind: 'audio', url: 'stream', id: '1' },
  }))
  Object.assign(window.cclinkStudio, {
    remote: {
      closeMedia,
      preview,
      readFile: async ({ path }: { path: string }) => ({
        success: true,
        file: {
          path,
          complete: true,
          content: JSON.stringify({ version: 1, outdated: [{ name: '笔记.md', revision: 'old' }] }),
        },
      }),
      getStatus: async () => ({ state: 'online', capabilities: { file: { read: true } } }),
      listFileTree: async ({ path }: { path: string }) => ({
        success: true,
        tree: {
          path,
          type: 'directory',
          children: (path === ref.path
            ? ['宣发素材库']
            : ['录音.mp3', '笔记.md', '.assets-meta.json']
          ).map((name) => ({
            name,
            lastModified: modified,
            size: 123,
            path: path + '/' + name,
            type: path === ref.path ? 'directory' : 'file',
          })),
        },
      }),
    },
  })
  await mount()
  await choose('录音.mp3')
  expect(find('.pa-stage audio').getAttribute('src')).toBe('stream')
  await choose('笔记.md')
  expect(closeMedia).toHaveBeenCalledOnce()
  expect(find('.pa-main').textContent).toContain('远程文档1')
  const store = assetProjection.getStore(ref)
  expect(store.getState().file).toMatchObject({ revision: 'old', outdated: true })
  modified++
  await act(async () => {
    await store.getState().run({ action: 'scan' }, true)
  })
  expect(store.getState().file).toMatchObject({ revision: 'old', outdated: true })
  expect(find('.pa-main').textContent).toContain('远程文档2')
  expect(find('.pa-main').textContent).toContain('仅显示远程文件的部分内容')
  expect(find('.pa-doc .tiptap').getAttribute('contenteditable')).toBe('false')
  await click('.pa-path')
  expect(copy).toHaveBeenCalledWith('宣发素材库/笔记.md')
  expect(find('.pa-main').textContent).toContain('只读')
  expect(find('.pa-main').textContent).not.toContain('编辑')
  expect(find('.pa-side [aria-label="导入素材文件"]').hasAttribute('disabled')).toBe(true)
  expect(find('.pa-side [aria-label="新建目录"]').hasAttribute('disabled')).toBe(true)
  expect(find('.pa-delete').hasAttribute('disabled')).toBe(true)
  expect(
    await assetProjection.getStore(ref).getState().run({ action: 'create', folder: 'blocked' }),
  ).toBe(false)
  expect(useBoundTab.getState()).toMatchObject({ phase: 'failed', remote: { ref } })
  expect(promotionAssets).not.toHaveBeenCalled()
  expect(renderFile).not.toHaveBeenCalled()
})

it('imports only picker results, shows unknown state on corruption and hands off just the scoped feature identity', async () => {
  const command = vi.fn(async () => ({
    ok: true,
    data: {
      scheduled: [],
      candidates: [],
      features: [{ name: first, count: 0, metadataError: '标记损坏' }],
    },
  }))
  Object.assign(window.cclinkStudio, { promotionTopics: { command, onChanged: () => () => {} } })
  await mount()
  await choose('主图.svg')
  showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  await click('.pa-folder button[title]')
  expect(promotionAssets.mock.calls.some(([input]) => input.command.action === 'import')).toBe(
    false,
  )
  const damaged = library()
  damaged.selected!.metadataError = '标记损坏'
  showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/outside/图.svg'] })
  promotionAssets
    .mockResolvedValueOnce({ success: true, warnings: [] })
    .mockResolvedValueOnce({ ...response(damaged), warnings: ['标记损坏'] })
  await click('.pa-folder button[title]')
  expect(promotionAssets).toHaveBeenCalledWith({
    workspacePath: workspace.path,
    command: {
      action: 'import',
      folder: first,
      paths: ['/outside/图.svg'],
    },
  })
  expect(find('.pa-main').textContent).toContain('标记损坏')

  const listener = vi.fn()
  window.addEventListener(topicSourceEvent, listener, { once: true })
  await press('去选题')
  const source = {
    workspacePath: workspace.path,
    featureId: first,
    relativePath: '宣发素材库/' + first,
  }
  expect(listener.mock.calls[0][0].detail).toEqual(source)
  expect(takeTopicSource(localWorkspaceRef('/other'))).toBeUndefined()
  expect(takeTopicSource(workspace)).toBeUndefined()
  expect(command).toHaveBeenCalledExactlyOnceWith(workspace.path, { type: 'read' })
  expect(find('.topic-source').textContent).toContain(source.relativePath)
  expect(find('.topic-source').textContent).toContain('过期状态未知')
  expect(find('.topic-source').textContent).not.toContain('份可用素材')
  expect(find('[aria-label="核心功能"] [aria-pressed=true]').textContent).toContain(first)
  expect(useUIStore.getState().activePanel).toBe('promotion-topics')
  expect(useTabStore.getState().getActiveTab()?.promotionStage).toBe('topics')
})

it('drops a late scan when a different local workspace becomes active', async () => {
  let finish!: (value: ReturnType<typeof response>) => void
  promotionAssets.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finish = done
      }),
  )
  await mount()
  promotionAssets.mockResolvedValueOnce(response({ folders: [], selected: null }))
  await act(async () => {
    useWorkspaceStore.setState((state) => ({
      activeWorkspaceRef: localWorkspaceRef('/other'),
      generation: state.generation + 1,
      settingsSnapshot: { ...state.settingsSnapshot!, workspacePath: '/other' },
    }))
  })
  await act(async () => finish(response(library())))
  expect(useTabStore.getState().tabs).toHaveLength(0)
  expect(find('.pa-folder')).toBeNull()
  expect(find('.pa-side').textContent).not.toContain(first)
})

it.each([false, true])(
  'hands a selected asset to writing without creating a draft (changed=%s)',
  async (changed) => {
    const writing = vi.fn(async (_input: { command: { action: string } }) => ({
      success: true,
      index: { topics: [], drafts: [] },
    }))
    Object.assign(window.cclinkStudio.fs, { promotionWriting: writing })
    Object.assign(window.cclinkStudio, {
      promotionTopics: {
        command: async () => ({ ok: true, data: { scheduled: [], candidates: [], features: [] } }),
        onChanged: () => () => {},
      },
    })
    await mount()
    await choose('流程.gif')
    const data = library()
    if (changed) data.selected!.assets[1].revision = 'v2'
    promotionAssets.mockResolvedValue(response(data))
    const go = [...container.querySelectorAll('button')].find((b) => b.textContent === '去写稿')!
    await act(async () => go.click())
    expect(useUIStore.getState().activePanel).toBe('promotion-writing')
    expect(find('.pw-box').textContent).toContain(changed ? '素材已变化' : '已选 · 流程.gif')
    expect(useTabStore.getState().getActiveTab()?.writing).toBeUndefined()
    expect(writing.mock.calls.every(([input]) => input.command.action === 'scan')).toBe(true)
  },
)

const rescan = async () =>
  act(async () => {
    await assetProjection.getStore(workspace).getState().run({ action: 'scan' }, true)
  })
const beginDraft = async () => {
  await mount()
  await choose('文档.md')
  await press('编辑')
  await fill('.pa-doc textarea', '不能丢')
}
function withoutDocument() {
  const data = library()
  data.files = data.files!.filter((f) => f.name !== '文档.md')
  return response(data)
}

it('warns before trash and clears the draft only after a confirmed main-process deletion', async () => {
  await beginDraft()
  showMessageBox.mockResolvedValueOnce({ response: 0 })
  await press('删除')
  expect(showMessageBox).toHaveBeenCalledWith(
    expect.objectContaining({ detail: expect.stringContaining('未保存内容') }),
  )
  expect(promotionAssets).toHaveBeenCalledTimes(1)
  expect(draft().value).toBe('不能丢')
  showMessageBox.mockResolvedValue({ response: 1 })
  promotionAssets
    .mockResolvedValueOnce({ success: true, warnings: [], trashed: false })
    .mockResolvedValueOnce(withoutDocument())
  await press('删除')
  expect(find('.pa-doc pre').textContent).toBe('不能丢')
  await rescan()
  expect(draft().value).toBe('不能丢')
  promotionAssets
    .mockResolvedValueOnce({ success: true, warnings: [], trashed: true })
    .mockResolvedValueOnce(withoutDocument())
  await press('删除')
  expect(assetProjection.getStore(workspace).getState().drafts.size).toBe(0)
  expect(find('.pa-side').textContent).not.toContain('文档.md')
})

it('keeps a detached draft reachable after rename and lets the user copy and discard without writing', async () => {
  await beginDraft()
  const renamed = withoutDocument()
  renamed.library.files!.push({
    ...library().files![5],
    name: '新名.md',
    path: '/project/宣发素材库/新名.md',
  })
  promotionAssets.mockResolvedValueOnce(renamed)
  await rescan()
  await choose('新名.md')
  expect(draft()).toBeNull()
  await choose('文档.md')
  expect(find('.pa-side').textContent).toContain('原文件已不存在')
  expect(find('.pa-delete').hasAttribute('disabled')).toBe(true)
  await press('复制草稿')
  expect(copy).toHaveBeenCalledWith('不能丢')
  await press('放弃草稿')
  expect(find('.pa-side').textContent).not.toContain('文档.md')
  expect(promotionAssets.mock.calls.every(([i]) => i.command.action === 'scan')).toBe(true)
})

function pauseScan() {
  let finish!: (value: ReturnType<typeof response>) => void
  promotionAssets.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  return async () => act(async () => finish(response(library())))
}
it('queues save behind a scan without blocking typing or re-rendering the sidebar and retains failures on rescan', async () => {
  await beginDraft()
  const release = pauseScan()
  await act(async () => {
    void assetProjection.getStore(workspace).getState().run({ action: 'scan' }, true)
  })
  expect(draft().disabled).toBe(false)
  sidebarRender.mockClear()
  await fill('.pa-doc textarea', '新草稿')
  expect(sidebarRender).not.toHaveBeenCalled()
  promotionAssets.mockResolvedValueOnce({ success: false, error: { message: '写入失败' } })
  await press('保存文档')
  expect(promotionAssets).toHaveBeenCalledTimes(2)
  await release()
  expect(promotionAssets.mock.calls[2][0].command).toMatchObject({
    action: 'save',
    content: '新草稿',
  })
  await rescan()
  expect(find('.pa-main').textContent).toContain('写入失败')
  expect(draft().value).toBe('新草稿')
  await press('取消')
})

it('rebases continued typing on the saved hash and still detects a subsequent external write', async () => {
  await beginDraft()
  const release = pauseScan()
  const store = assetProjection.getStore(workspace)
  await act(async () => {
    void store.getState().run({ action: 'scan' }, true)
  })
  await press('保存文档')
  await fill('.pa-doc textarea', '保存后继续输入')
  const savedHash = 'b'.repeat(64)
  promotionAssets.mockResolvedValueOnce({ success: true, warnings: [], savedHash })
  readTextDocument.mockResolvedValue({ content: '不能丢', hash: savedHash })
  await release()
  expect(promotionAssets.mock.calls[2][0].command).toMatchObject({
    action: 'save',
    content: '不能丢',
    expectedHash: 'a'.repeat(64),
  })
  expect(draft().value).toBe('保存后继续输入')
  expect(find('.pa-doc [role=alert]')).toBeNull()
  expect(find('.pa-doc .pa-primary').hasAttribute('disabled')).toBe(false)
  expect(store.getState().drafts.get(store.getState().file!.path)?.expectedHash).toBe(savedHash)
  readTextDocument.mockResolvedValue({ content: '外部修改', hash: 'c'.repeat(64) })
  await click('.pa-side [aria-label="刷新素材库"]')
  expect(find('.pa-doc [role=alert]').textContent).toContain('已变化')
  expect(find('.pa-doc .pa-primary').hasAttribute('disabled')).toBe(true)
  expect(draft().value).toBe('保存后继续输入')
  await press('取消')
})

it('queues picker results and selects the actual copy instead of a concurrent addition', async () => {
  await mount()
  await choose('流程.gif')
  const release = pauseScan()
  await act(async () => {
    void assetProjection.getStore(workspace).getState().run({ action: 'scan' }, true)
  })
  const data = library()
  const path = '/project/宣发素材库/文档 副本.md'
  data.files!.push(
    { ...data.files![5], name: '先到.md', path: '/project/宣发素材库/先到.md' },
    { ...data.files![5], name: '文档 副本.md', path },
  )
  showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/other/文档.md'] })
  promotionAssets
    .mockResolvedValueOnce({ success: true, warnings: [], importedPaths: [path] })
    .mockResolvedValueOnce(response(data))
  await click('.pa-side [aria-label="导入素材文件"]')
  expect(promotionAssets).toHaveBeenCalledTimes(2)
  await release()
  expect(promotionAssets.mock.calls[2][0].command.action).toBe('import')
  expect(find('.pa-path').textContent).toContain('文档 副本.md')
})

it('rescans when all observers disappear and remount before the prior scan completes', async () => {
  const release = pauseScan()
  await mount()
  await act(async () => root.render(null))
  promotionAssets.mockResolvedValueOnce(withoutDocument())
  await mount()
  await release()
  expect(promotionAssets).toHaveBeenCalledTimes(2)
  expect(find('.pa-side').textContent).toContain('流程.gif')
  expect(find('.pa-side').textContent).not.toContain('文档.md')
})

it('retries a failed preview on manual refresh and leaves unchanged media mounted on automatic scans', async () => {
  await mount()
  readTextDocument.mockRejectedValueOnce(Error('无法读取'))
  await choose('文档.md')
  expect(find('.pa-stage').textContent).toContain('无法读取')
  await click('.pa-side [aria-label="刷新素材库"]')
  expect(find('.pa-stage').textContent).toContain('说明')
  expect(readTextDocument).toHaveBeenLastCalledWith('/project/宣发素材库/文档.md', ASSET_TEXT_LIMIT)
  await choose('声音.mp3')
  const audio = find('audio')
  expect(audio).toBeTruthy()
  renderFile.mockClear()
  await rescan()
  expect(find('audio')).toBe(audio)
  expect(renderFile).not.toHaveBeenCalled()
})

it('uses an information card and native open for oversized text, with no reads or editing', async () => {
  const data = library()
  for (const file of data.files!)
    if (file.kind === 'text' || file.kind === 'markdown') file.size = ASSET_TEXT_LIMIT + 1
  promotionAssets.mockResolvedValueOnce(response(data))
  await mount()
  for (const name of ['文档.md', '说明.txt']) {
    await choose(name)
    expect(find('.pa-stage').textContent).toContain('超过自动预览上限')
    expect(find('.pa-stage').textContent).not.toContain('编辑')
    await press('用系统应用打开')
    expect(window.cclinkStudio.fs.openPath).toHaveBeenCalledWith('/project/宣发素材库/' + name)
  }
  expect(readTextDocument).not.toHaveBeenCalled()
})

it('refreshes same-size remote PDFs without mtime but preserves live audio and video', async () => {
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    path: '/project',
    endpointId: 'host',
    workspaceId: 'project',
  } as const
  useWorkspaceStore.setState({ activeWorkspaceRef: ref })
  const closeMedia = vi.fn(async () => {})
  const preview = vi.fn(async ({ path }: { path: string }) => ({
    success: true,
    value: path.endsWith('.pdf')
      ? { kind: 'pdf', path, fileName: '分镜.pdf', content: new Uint8Array(1) }
      : {
          kind: 'stream',
          mediaKind: path.endsWith('.mp4') ? 'video' : 'audio',
          url: 'stream',
          id: path,
        },
  }))
  Object.assign(window.cclinkStudio, {
    remote: {
      closeMedia,
      preview,
      getStatus: async () => ({ state: 'online', capabilities: { file: { read: true } } }),
      listFileTree: async ({ path }: { path: string }) => ({
        success: true,
        tree: {
          path,
          type: 'directory',
          children: (path === ref.path ? ['宣发素材库'] : ['分镜.pdf', '录音.mp3', '样片.mp4']).map(
            (name) => ({
              name,
              path: path + '/' + name,
              type: path === ref.path ? 'directory' : 'file',
              size: 123,
            }),
          ),
        },
      }),
    },
  })
  const refresh = async () =>
    act(async () => {
      await assetProjection.getStore(ref).getState().run({ action: 'scan' }, true)
    })
  await mount()
  await choose('分镜.pdf')
  expect(find('[data-pdf]')).toBeTruthy()
  await refresh()
  expect(preview).toHaveBeenCalledTimes(2)
  for (const [name, selector] of [
    ['录音.mp3', 'audio'],
    ['样片.mp4', 'video'],
  ]) {
    await choose(name)
    const media = find(selector)
    expect(media).toBeTruthy()
    closeMedia.mockClear()
    preview.mockClear()
    await refresh()
    expect(find(selector)).toBe(media)
    expect(preview).not.toHaveBeenCalled()
    expect(closeMedia).not.toHaveBeenCalled()
  }
})
