// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PromotionAssetsInput, PromotionLibrary } from '@shared/promotion-assets'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore, useUIStore, useWorkspaceStore } from '../../stores'
import { useProjectNavigationScope } from '../workspace-open/use-project-navigation-scope'
import { promotionPanel } from './promotion-stages'
import { PromotionSidebar } from './PromotionSidebar'
import { PromotionInfoTab } from './PromotionInfoTab'
import { openPromotionPage, takeTopicSource, topicSourceEvent } from './asset-library'

const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
let workspace = localWorkspaceRef('/project')
const first = '01-会话'
const second = '02-远程'
const promotionAssets = vi.fn()
const showOpenDialog = vi.fn()
const renderFile = vi.fn()
const copy = vi.fn()
function library(folder = first): PromotionLibrary {
  const counts = { image: 1, gif: 1, video: 1 }
  return {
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
  return (
    <>
      <PromotionSidebar stage={stage ?? 'assets'} />
      {projectRef && tab?.type === 'promotion' && tab.workspaceRef === projectRef && (
        <PromotionInfoTab stage={tab.promotionStage} />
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
  renderFile.mockReset().mockImplementation(async (path: string) => {
    if (path.endsWith('mp4'))
      return { kind: 'media', playable: true, content: 'YQ==', mimeType: 'video/mp4' }
    return {
      kind: 'image',
      content: 'YQ==',
      mimeType: path.endsWith('gif') ? 'image/gif' : 'image/svg+xml',
    }
  })
  vi.stubGlobal('cclinkStudio', { fs: { promotionAssets, renderFile }, dialog: { showOpenDialog } })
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

it('creates from an empty library, focuses a single feature and keeps one workbench tab', async () => {
  promotionAssets.mockResolvedValueOnce(response({ folders: [], selected: null }))
  await mount()
  expect(find('.pa-side').textContent).toContain('宣发素材库/')
  expect(find('.pa-main')).toBeNull()
  await click('.pa-new')
  await fill('.pa-side input', '../escape')
  expect(find('.pa-side [type=submit]').hasAttribute('disabled')).toBe(true)
  await fill('.pa-side input', first)
  await click('.pa-side [type=submit]')
  expect(promotionAssets).toHaveBeenCalledWith({
    workspacePath: workspace.path,
    command: { action: 'create', folder: first },
  })
  expect(find('.pa-folder').textContent).toContain('效果图 1 · 动图 1 · 视频 1')
  expect(find('.pa-main').textContent).toContain('宣发素材库/' + first + '/')
  await click('.pa-folder[aria-pressed=false]')
  expect(find('.pa-main').textContent).not.toContain(first)
  expect(find('.pa-main').textContent).toContain(second)
  expect(find('.pa-empty')).toBeTruthy()
  expect(useTabStore.getState().tabs).toHaveLength(1)
})

it('keeps unsaved drafts separate, submits the original hash and retains the draft after a conflict', async () => {
  await mount()
  await click('.pa-folder')
  await click('.pa-doc .pa-end')
  await fill('.pa-doc textarea', '## 新卖点')
  await click('.pa-folder[aria-pressed=false]')
  expect(find('.pa-doc').textContent).toContain('说明 ' + second)
  await click('.pa-folder[aria-pressed=false]')
  expect((find('textarea') as HTMLTextAreaElement).value).toBe('## 新卖点')
  promotionAssets.mockResolvedValueOnce({
    success: false,
    error: { code: 'CONFLICT', message: '说明已修改' },
  })
  await click('.pa-doc [type=submit]')
  expect(find('.pa-main [role=alert]').textContent).toContain('说明已修改')
  expect((find('textarea') as HTMLTextAreaElement).value).toBe('## 新卖点')
  await click('.pa-doc [type=submit]')
  expect(promotionAssets).toHaveBeenCalledWith({
    workspacePath: workspace.path,
    command: {
      action: 'save',
      folder: first,
      content: '## 新卖点',
      expectedHash: 'a'.repeat(64),
    },
  })
  expect(find('textarea')).toBeNull()
})

it('restores the edited folder and original draft per project, including external conflicts', async () => {
  let hashA = 'a'.repeat(64)
  const hashB = 'b'.repeat(64)
  promotionAssets.mockImplementation(async ({ workspacePath, command }: PromotionAssetsInput) => {
    if (command.action !== 'scan') return { success: true, warnings: [] }
    const data = library(command.folder)
    data.selected!.document!.hash = workspacePath === '/a' ? hashA : hashB
    return response(data)
  })
  const activate = async (path: string) => {
    await act(async () => {
      const ref = localWorkspaceRef(path)
      useTabStore.setState(useTabStore.getInitialState())
      useWorkspaceStore.setState((state) => ({
        activeWorkspaceRef: ref,
        settingsSnapshot: {
          workspacePath: ref.path,
          settings: { version: 1 as const, name: '项目', type: 'general' as const },
          revision: null,
          status: 'saved' as const,
        },
        generation: state.generation + 1,
      }))
      openPromotionPage(ref, 'assets')
    })
  }
  const value = () => (find('.pa-doc textarea') as HTMLTextAreaElement).value
  await activate('/a')
  await mount()
  for (const path of ['/a', '/b']) {
    if (path === '/b') await activate(path)
    await click('.pa-folder[aria-pressed=false]')
    expect(find('.pa-doc textarea')).toBeNull()
    await click('.pa-doc .pa-end')
    await fill('.pa-doc textarea', 'draft ' + path)
  }
  await activate('/a')
  expect(find('.pa-path').textContent).toContain(second)
  expect(value()).toBe('draft /a')
  expect(find('.pa-doc [type=submit]').hasAttribute('disabled')).toBe(false)
  await activate('/b')
  expect(value()).toBe('draft /b')
  hashA = 'c'.repeat(64)
  await click('.pa-doc [type=submit]')
  expect(find('.pa-doc textarea')).toBeNull()
  await activate('/a')
  expect(value()).toBe('draft /a')
  expect(find('.pa-doc [role=alert]').textContent).toContain('磁盘上的说明已变化')
  expect(find('footer button').hasAttribute('disabled')).toBe(true)
  expect(find('.pa-doc [type=submit]').hasAttribute('disabled')).toBe(true)
  await click('.pa-doc .pa-end')
  await activate('/b')
  expect(find('.pa-doc textarea')).toBeNull()
  await activate('/a')
  expect(find('.pa-doc textarea')).toBeNull()
  expect(promotionAssets.mock.calls.filter(([input]) => input.command.action === 'save')).toEqual([
    [
      {
        workspacePath: '/b',
        command: { action: 'save', folder: second, content: 'draft /b', expectedHash: hashB },
      },
    ],
  ])
})

it('opens a file directly from the current feature and protects unsaved descriptions on handoff', async () => {
  await mount()
  expect(container.querySelectorAll('.pa-contents button')).toHaveLength(4)
  await click('.pa-contents [title="流程.gif"]')
  expect(find('.pa-drawer img').getAttribute('alt')).toBe('流程.gif')
  await click('.pa-contents button')
  expect(find('.pa-drawer')).toBeNull()
  expect(find('.pa-card')).toBeNull()
  await click('.pa-doc .pa-end')
  await fill('.pa-doc textarea', '手动修改的说明')
  expect(find('footer button').textContent).toContain('保存说明并去选题')
  promotionAssets.mockResolvedValueOnce({ success: false, error: { message: '只读' } })
  await click('footer button')
  expect(useUIStore.getState().activePanel).toBe('promotion-assets')
  expect((find('.pa-doc textarea') as HTMLTextAreaElement).value).toBe('手动修改的说明')
  await click('.pa-doc form [type=button]')
  expect(find('footer button').hasAttribute('disabled')).toBe(false)
  await click('.pa-filters button:first-child')
  await act(async () => find('.pa-card[data-kind="video"]').focus())
  expect(find('.pa-card video').getAttribute('src')).toContain('video/mp4')
  expect(find('.pa-card video').hasAttribute('controls')).toBe(false)
})

it('loads real preview URLs lazily, filters, copies a relative reference and requests guarded actions', async () => {
  await mount()
  await click('.pa-folder')
  expect(container.querySelectorAll('.pa-card')).toHaveLength(3)
  expect(find('img').getAttribute('src')).toBe('data:image/svg+xml;base64,YQ==')
  expect(renderFile.mock.calls.some(([path]) => path.endsWith('mp4'))).toBe(false)
  await click('.pa-filters button:nth-child(3)')
  expect(container.querySelectorAll('.pa-card')).toHaveLength(1)
  expect(find('img').getAttribute('src')).toContain('image/gif')
  await click('.pa-filters button:nth-child(4)')
  await click('.pa-card')
  expect(find('.pa-drawer video').getAttribute('src')).toBe('data:video/mp4;base64,YQ==')
  await click('.pa-drawer .pa-primary')
  expect(copy).toHaveBeenCalledWith('宣发素材库/' + first + '/演示.mp4')
  const marked = library()
  marked.selected!.assets[2].outdated = true
  marked.folders[0].outdatedCount = 1
  promotionAssets
    .mockResolvedValueOnce({ success: true, warnings: [] })
    .mockResolvedValueOnce(response(marked))
  await click('.pa-drawer > button:has(+ .pa-delete)')
  expect(find('.pa-expired').textContent).toBe('已过期需重录')
  expect(find('.pa-folder .pa-outdated-count').textContent).toBe('1 项需重录')
  expect(find('.pa-folder .pa-dot')).toBeTruthy()
  expect(find('.pa-contents [title="演示.mp4"] .pa-dot')).toBeTruthy()
  expect(find('.pa-folder[aria-pressed=false] .pa-outdated-count')).toBeNull()
  expect(find('.pa-drawer').textContent).toContain('取消过期标记')
  await click('.pa-delete')
  expect(promotionAssets).toHaveBeenCalledWith({
    workspacePath: workspace.path,
    command: { action: 'trash', folder: first, name: '演示.mp4', revision: 'v1' },
  })
  await click('[aria-label="关闭预览"]')
  await click('.pa-filters button:nth-child(5)')
  expect(find('.pa-card')).toBeNull()
  expect(find('.pa-doc').textContent).toContain(first)
  await click('[aria-label="清除筛选"]')
  expect(container.querySelectorAll('.pa-card')).toHaveLength(3)
})

it('prunes only vanished drafts, including the retained copy after reopening a same-name folder', async () => {
  await mount()
  await click('.pa-folder')
  await click('.pa-doc .pa-end')
  await fill('.pa-doc textarea', '已移走的草稿')
  await click('.pa-folder[aria-pressed=false]')
  await click('.pa-doc .pa-end')
  await fill('.pa-doc textarea', '另一份草稿')
  const refresh = () => click('.pa-side [aria-label="刷新素材库"]')
  const remaining = library(second)
  remaining.folders = remaining.folders.slice(1)
  promotionAssets.mockResolvedValueOnce(response({ ...remaining, unreadableFolders: [first] }))
  await refresh()
  await refresh()
  expect(find('.pa-folder[aria-pressed=false]').textContent).toContain('说明未保存')
  promotionAssets.mockResolvedValueOnce(response(remaining))
  await refresh()
  expect((find('.pa-doc textarea') as HTMLTextAreaElement).value).toBe('另一份草稿')
  await refresh()
  await click('.pa-folder[aria-pressed=false]')
  expect(find('.pa-doc textarea')).toBeNull()
  expect(find('.pa-doc').textContent).toContain('说明 ' + first)
  await act(async () => {
    useWorkspaceStore.setState((s) => ({ generation: s.generation + 1 }))
  })
  expect(find('.pa-doc textarea')).toBeNull()
  expect(find('.pa-folder[aria-pressed=false]').textContent).toContain('说明未保存')
  await click('.pa-folder[aria-pressed=false]')
  await click('.pa-doc .pa-end')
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
  await click('.pa-folder')
  showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  await click('.pa-main header .pa-primary')
  expect(promotionAssets.mock.calls.some(([input]) => input.command.action === 'import')).toBe(
    false,
  )
  const damaged = library()
  damaged.selected!.metadataError = '标记损坏'
  showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/outside/图.svg'] })
  promotionAssets
    .mockResolvedValueOnce({ success: true, warnings: [] })
    .mockResolvedValueOnce(response(damaged))
  await click('.pa-main header .pa-primary')
  expect(promotionAssets).toHaveBeenCalledWith({
    workspacePath: workspace.path,
    command: {
      action: 'import',
      folder: first,
      paths: ['/outside/图.svg'],
    },
  })
  expect(find('.pa-main').textContent).toContain('标记损坏')
  expect(find('footer').textContent).not.toContain('份可用素材')
  const listener = vi.fn()
  window.addEventListener(topicSourceEvent, listener, { once: true })
  await click('footer .pa-primary')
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
    await click('.pa-contents [title="流程.gif"]')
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
