// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import type { WebAffairProjectSnapshot } from '@shared/web-affairs/web-affair-types'
import type { ManuscriptPlatform, SubmissionRef } from '@shared/article-publishing/submission'
import { useTabStore, useUIStore, useWorkspaceStore, useAgentStore } from '../../stores'
import { buildAgentConversationWorkspaceSnapshot } from '../agent-conversations/conversation-workspace-state'
import { ArticlePublishingTab } from '../article-publishing/ArticlePublishingTab'
import { ArticlePublishingSidebar } from '../article-publishing/ArticlePublishingSidebar'
import {
  PublishingHistoryProvider,
  publishingHistory,
  isTerminal,
} from '../article-publishing/publishing-history'
import {
  publishingTabConversation,
  restorablePublishingTab,
} from '../article-publishing/article-publishing-tab'
import { useWriting } from './writing-store'
import { SubmissionSidebar } from './SubmissionSidebar'
import { SubmissionRecords, filterRecords } from './SubmissionRecords'
import { openSubmission, openRecords } from './submission-navigation'

const workspaceRef = localWorkspaceRef('/demo')
function ref(path: string, platform: ManuscriptPlatform): SubmissionRef {
  const index = path.endsWith('/b')
    ? 'b'
    : platform === 'zhihu'
      ? 'c'
      : platform === 'xiaohongshu'
        ? 'd'
        : 'a'
  return { path, markdownPath: path + '/正文.md', platform, key: 'submission-' + index.repeat(64) }
}
const first = ref('/demo/a', 'csdn')
const second = ref('/demo/b', 'csdn')
const third = ref('/demo/a', 'zhihu')
const phone = ref('/demo/c', 'xiaohongshu')
const url = 'https://example.test/published'
function record(submission: SubmissionRef, status: string) {
  return {
    kind: 'article-publishing',
    id: submission.key,
    title: '投递 ' + submission.path,
    updatedAt: '2026-12-10',
    submission,
    workspaceRef,
    attempts: [],
    events: [],
    articlePublishing: {
      source: { markdownPath: submission.markdownPath },
      adapterId: submission.platform,
      accountId: 'account',
      execution: { status, currentGeneration: 0 },
      publication: { status, url },
      fields: { title: '标题', summary: '', tags: [], category: '' },
      assets: [],
      executionProtocol: { version: 1, recentTransitions: [] },
      sideEffects: [],
      checkpoints: [
        {
          stepId: 'verify-publication',
          label: '核验公开页',
          status: 'completed',
          evidence: ['平台回读证据'],
        },
      ],
    },
  }
}
const listed = () => [
  record(first, 'result-unknown'),
  record(second, 'published'),
  record(third, 'cancelled'),
]
const getSnapshot = vi.fn()
const startTask = vi.fn()
const createTask = vi.fn()
const writeText = vi.fn()
const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
let changed: () => Promise<void>
const find = (selector: string) => container.querySelector<HTMLElement>(selector)!
const click = async (selector: string) => act(async () => find(selector).click())
const active = () => useTabStore.getState().getActiveTab()!
const chat = () => useAgentStore.getState().activeConversationId
const render = async (node: React.ReactNode) => act(async () => root.render(node))
function Workbench() {
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  return tab?.articlePublishing ? <ArticlePublishingTab key={tab.id} tab={tab} /> : null
}
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  getSnapshot.mockReset().mockResolvedValue({ success: true, data: { affairs: listed() } })
  startTask.mockReset()
  createTask.mockReset()
  writeText.mockReset()
  vi.stubGlobal('cclinkStudio', {
    dialog: { showOpenDialog: vi.fn(async () => ({ filePaths: [first.path] })) },
    webResources: {
      getSnapshot: async () => ({
        success: true,
        data: {
          accounts: [{ id: 'account', label: '全局账号', websiteId: 's' }],
          websites: [{ id: 's', name: 'CSDN', origin: 'https://www.csdn.net' }],
        },
      }),
    },
    webAffairs: {
      getSnapshot,
      onChanged: (fn: typeof changed) => {
        changed = fn
        return () => {}
      },
    },
    articlePublishing: {
      startTask,
      createTask,
      inspectManuscript: async ({ path, platform }: SubmissionRef) => ({
        success: true,
        data: {
          ref: ref(path, platform),
          files: [
            { name: '正文.md', kind: 'markdown', path: path + '/正文.md', size: 12 },
            { name: '图.gif', kind: 'gif', path: path + '/图.gif', size: 100 },
          ],
        },
      }),
      inspectSource: async ({ markdownPath }: SubmissionRef) => ({
        success: true,
        data: {
          source: { markdownPath },
          title: '标题',
          summary: '',
          assets: [],
          warnings: [],
          blockers: [],
        },
      }),
    },
  })
  useTabStore.setState(useTabStore.getInitialState(), true)
  useUIStore.setState(useUIStore.getInitialState(), true)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useWorkspaceStore.getState().commitActiveWorkspace(workspaceRef)
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})
it('keeps the dedicated conversation, input and history through tab selection, save and workspace hydration', async () => {
  await render(<Workbench />)
  const open = async (r: SubmissionRef) => act(async () => openSubmission(workspaceRef, r))
  await open(first)
  const tab = active()
  expect(
    restorablePublishingTab({
      ...tab,
      articlePublishing: {
        affairId: null,
        submission: { ...first, markdownPath: '/demo/../outside.md' },
      },
    }),
  ).toBe(false)
  const firstId = chat()
  expect(firstId).toBe(publishingTabConversation(tab.articlePublishing!))
  expect(useUIStore.getState().promotionStage).toBe('publish')
  expect(find('.submission-files').textContent).toContain('图.gif')
  expect(find('[contenteditable]')).toBeNull()
  expect(find('.article-publishing-page').textContent).not.toContain('重新选择 Markdown')
  useAgentStore.getState().setInput('未发 A', firstId)
  useAgentStore.getState().addUserMessage('历史 A', firstId)
  await open(second)
  const secondId = chat()
  expect(secondId).not.toBe(firstId)
  expect(useAgentStore.getState().conversations[secondId].input).toBe('')
  useAgentStore.getState().setInput('未发 B', secondId)
  await open(third)
  expect(new Set([firstId, secondId, chat()]).size).toBe(3)
  await open(first)
  expect(active().id).toBe(tab.id)
  expect(chat()).toBe(firstId)
  expect(useAgentStore.getState().conversations[chat()].input).toBe('未发 A')
  const saved = { ...record(first, 'draft'), id: 'saved-affair' }
  getSnapshot.mockResolvedValue({ success: true, data: { affairs: [saved] } })
  createTask.mockResolvedValue({ success: true, data: saved })
  await click('.article-publishing-choice-grid button')
  await click('.article-publishing-footer button')
  expect(createTask).toHaveBeenCalledWith(
    expect.objectContaining({ accountId: 'account', submission: first }),
  )
  expect(startTask).not.toHaveBeenCalled()
  expect(active().articlePublishing?.affairId).toBe(saved.id)
  expect(chat()).toBe(firstId)
  expect(find('.article-publishing-page').textContent).toContain('进入条件')
  const snapshot = buildAgentConversationWorkspaceSnapshot(
    useAgentStore.getState(),
    workspaceRef.path,
  )
  const tabs = structuredClone(useTabStore.getState().tabs)
  expect(tabs).toHaveLength(3)
  await act(async () => {
    useAgentStore.setState(useAgentStore.getInitialState(), true)
    useTabStore.setState(useTabStore.getInitialState(), true)
    useAgentStore.getState().hydrateFromWorkspaceState(snapshot, { workspaceRef })
    useTabStore
      .getState()
      .hydrateFromWorkspaceState({ tabs, activeTabId: tab.id }, { workspaceRef })
  })
  await open(second)
  expect(chat()).toBe(secondId)
  expect(useAgentStore.getState().conversations[chat()].input).toBe('未发 B')
  await open(first)
  const restored = useAgentStore.getState().conversations[firstId]
  expect(restored.input).toBe('未发 A')
  expect(
    restored.messages.some((item) =>
      item.content.some((block) => block.type === 'text' && block.text === '历史 A'),
    ),
  ).toBe(true)
  expect(useTabStore.getState().tabs.filter((t) => t.articlePublishing)).toHaveLength(3)
})
it('projects actionable dots, live terminal history, and restores a saved task from the folder picker and the legacy sidebar', async () => {
  await render(
    <PublishingHistoryProvider workspaceRef={workspaceRef}>
      <SubmissionSidebar workspaceRef={workspaceRef} onNewPublishing={vi.fn()} />
      <ArticlePublishingSidebar workspaceRef={workspaceRef} showDraftAction={false} />
    </PublishingHistoryProvider>,
  )
  expect(container.querySelectorAll('.submission-platforms [role=status]')).toHaveLength(1)
  expect(find('button[aria-label="CSDN"] .danger')).toBeTruthy()
  await click('button[aria-label="CSDN"]')
  await click('.submission-choices button')
  await click('.submission-open')
  expect(active().articlePublishing).toMatchObject({ submission: first, affairId: first.key })
  await click('.article-publishing-sidebar .article-publishing-history-row')
  expect(useTabStore.getState().tabs).toHaveLength(1)
  getSnapshot.mockResolvedValue({
    success: true,
    data: { affairs: [record(first, 'failed'), record(second, 'published')] },
  })
  await act(async () => changed())
  await click('.submission-segments button:last-child')
  expect(
    container.querySelectorAll('.submission-sidebar .article-publishing-history-row'),
  ).toHaveLength(2)
  await click('button[aria-label="知乎"]')
  expect(find('.submission-sidebar').textContent).not.toContain('投递 /demo/a')
  await click('[aria-label="全部投稿记录"]')
  await act(async () => openRecords(workspaceRef))
  expect(useTabStore.getState().tabs.filter((t) => t.promotionStage === 'publish')).toHaveLength(1)
})
it('filters terminal records, copies only a verified URL and reads evidence by affair ID', async () => {
  const rows = publishingHistory({ affairs: listed() } as unknown as WebAffairProjectSnapshot).tasks
  expect(rows.filter(isTerminal)).toHaveLength(2)
  expect(
    filterRecords(rows, 'csdn', 'published', '全局', new Map([['account', '全局账号']])).map(
      (r) => r.id,
    ),
  ).toEqual([second.key])
  expect(filterRecords(rows, 'zhihu', 'published', '', new Map())).toEqual([])
  expect(filterRecords(rows, '', 'cancelled', 'demo/a', new Map())).toHaveLength(1)
  await render(<SubmissionRecords />)
  expect(container.querySelectorAll('tbody tr')).toHaveLength(2)
  expect(container.querySelectorAll('tbody button[title]')).toHaveLength(1)
  await click('tbody button[title]')
  expect(writeText).toHaveBeenCalledWith(url)
  await click('tbody tr')
  expect(find('aside').textContent).toContain('平台回读证据')
  await click('aside div button:last-child')
  expect(active().articlePublishing?.submission).toEqual(second)
})
it('keeps result unknown read-only and separates phone self-report from verified publication', async () => {
  const rows = publishingHistory({
    affairs: [
      ...listed(),
      {
        kind: 'generic',
        id: 'phone',
        title: '手机',
        accountIds: ['account'],
        updatedAt: '2026-12-11',
        status: 'completed',
        materials: [{ path: phone.markdownPath }],
        phoneDelivery: { platform: 'xiaohongshu', packageName: 'com.xingin.xhs' },
        flow: { nodes: Array.from({ length: 4 }, () => ({ status: 'completed' })) },
      },
    ],
  } as unknown as WebAffairProjectSnapshot).tasks
  expect(rows[0]).toMatchObject({ status: 'unverified' })
  expect(rows[0].url).toBeUndefined()
  expect(rows.find((item) => item.id === first.key)?.url).toBeUndefined()
  openSubmission(workspaceRef, rows.find((item) => item.id === first.key)!)
  await render(<Workbench />)
  expect(find('.article-publishing-footer').textContent).toContain('只读核查')
  expect(container.querySelectorAll('.article-publishing-footer button')).toHaveLength(1)
  expect(find('.article-publishing-retry-review')).toBeNull()
  await act(async () => openSubmission(workspaceRef, phone))
  expect(container.textContent).toContain('Android 真机')
  expect(container.textContent).not.toContain('保存并开始执行')
  expect(startTask).not.toHaveBeenCalled()
})

it('keeps unknown legacy image actions read-only in promotion and opens the same tab for a revised affair', async () => {
  const legacy = record(first, 'result-unknown')
  const saved = {
    ...legacy,
    submission: undefined,
    articlePublishing: {
      ...legacy.articlePublishing,
      publication: { status: 'not-started' },
      assets: [
        {
          id: 'unknown',
          kind: 'local',
          sourcePath: '/demo/a/photo.png',
          displayPath: 'photo.png',
          uploadAttempts: [],
          occurrences: [],
          status: 'result-unknown',
        },
      ],
    },
  }
  getSnapshot.mockResolvedValue({ success: true, data: { affairs: [saved] } })
  const [row] = publishingHistory({ affairs: [saved] } as unknown as WebAffairProjectSnapshot).tasks
  openSubmission(workspaceRef, row)
  await render(<Workbench />)
  expect(find('.article-publishing-page').textContent).not.toContain('重新上传')
  expect(find('.article-publishing-footer').textContent).toContain('只读核查')
  expect(chat()).toBe('article-publishing-' + saved.id)
  const prior = record(second, 'failed')
  const revised = { ...record(second, 'draft'), id: 'revision', title: '修订稿' }
  getSnapshot.mockResolvedValue({ success: true, data: { affairs: [prior, revised] } })
  const [original] = publishingHistory({
    affairs: [prior],
  } as unknown as WebAffairProjectSnapshot).tasks
  await act(async () => openSubmission(workspaceRef, original))
  const old = active().id
  const conversation = chat()
  await act(async () => openSubmission(workspaceRef, { ...original, id: 'revision' }))
  expect(active().id).toBe(old)
  expect(active().articlePublishing?.affairId).toBe('revision')
  expect(find('.article-publishing-header h1').textContent).toBe('修订稿')
  expect(chat()).toBe(conversation)
})

it('keeps official account manuscripts in a dedicated manual tab with no web start', async () => {
  const manual = ref('/demo/manual', 'wechat')
  await render(<Workbench />)
  await act(async () => openSubmission(workspaceRef, manual))
  expect(restorablePublishingTab(active())).toBe(true)
  expect(chat()).toBe('article-publishing-' + manual.key)
  expect(container.textContent).toContain('公众号 · 手动投稿')
  expect(find('.article-publishing-footer')).toBeNull()
  expect(startTask).not.toHaveBeenCalled()
})

it('binds the promotion plus entry to the verified source before saving the first WebAffair', async () => {
  const picked = { ...first, path: first.markdownPath }
  vi.mocked(window.cclinkStudio.dialog.showOpenDialog).mockResolvedValueOnce({
    canceled: false,
    filePaths: [picked.path],
  })
  window.cclinkStudio.articlePublishing.inspectManuscript = async () => ({
    success: true,
    data: { ref: picked, files: [] },
  })
  const saved = { ...record(picked, 'draft'), id: 'new-promotion-affair' }
  createTask.mockResolvedValue({ success: true, data: saved })
  getSnapshot.mockResolvedValue({ success: true, data: { affairs: [saved] } })
  useTabStore.getState().openTab({
    type: 'article-publishing',
    workspaceRef,
    title: '新建文章发布',
    icon: '📰',
    articlePublishing: { affairId: null, fromPromotion: true },
  })
  await render(<Workbench />)
  await click('.article-publishing-card button')
  await click('[aria-label="CSDN账号快捷选择"] button')
  await click('.article-publishing-footer button')
  expect(createTask).toHaveBeenCalledWith(
    expect.objectContaining({ submission: picked, markdownPath: picked.markdownPath }),
  )
  expect(active().articlePublishing).toMatchObject({ submission: picked, affairId: saved.id })
  expect(chat()).toBe('article-publishing-' + first.key)
  expect(startTask).not.toHaveBeenCalled()
})

it('routes a fresh finalization and a later re-selection through the same verified folder picker', async () => {
  function Handoff() {
    const { send } = useWriting(workspaceRef)
    return (
      <>
        <button id="send" onClick={() => send({ platformId: 'juejin', folder: '联测' })}>
          送入
        </button>
        <PublishingHistoryProvider workspaceRef={workspaceRef}>
          <SubmissionSidebar workspaceRef={workspaceRef} onNewPublishing={vi.fn()} />
        </PublishingHistoryProvider>
      </>
    )
  }
  getSnapshot.mockResolvedValue({ success: true, data: { affairs: [] } })
  await render(<Handoff />)
  await click('#send')
  expect(find('[aria-label="掘金"]').getAttribute('aria-pressed')).toBe('true')
  expect(find('.submission-files strong').title).toBe('/demo/宣发稿件/掘金/联测')
  await click('.submission-open')
  const tab = active()
  expect(tab.articlePublishing?.submission).toMatchObject({
    platform: 'juejin',
    markdownPath: '/demo/宣发稿件/掘金/联测/正文.md',
  })
  await click('[aria-label="知乎"]')
  await click('#send')
  await click('.submission-open')
  expect(active().id).toBe(tab.id)
  expect(useTabStore.getState().tabs).toHaveLength(1)
  expect(startTask).not.toHaveBeenCalled()
})
