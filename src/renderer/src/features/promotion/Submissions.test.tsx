// @vitest-environment jsdom
import React, { act } from 'react'
import { webcrypto } from 'node:crypto'
import { activatePromotion } from './promotion-navigation'
import { useBoundTabNavigation } from '../agent-conversations/use-bound-tab-agent'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import type { WebAffairProjectSnapshot } from '@shared/web-affairs/web-affair-types'
import type { ManuscriptPlatform, SubmissionRef } from '@shared/article-publishing/submission'
import { useTabStore, useUIStore, useWorkspaceStore, useAgentStore } from '../../stores'
import { buildAgentConversationWorkspaceSnapshot } from '../agent-conversations/conversation-workspace-state'
import { ArticlePublishingTab } from '../article-publishing/ArticlePublishingTab'
import { WebAffairsSidebar } from '../web-affairs/WebAffairsSidebar'
import {
  PublishingHistoryProvider,
  publishingHistory,
  isTerminal,
} from '../article-publishing/publishing-history'
import {
  createArticlePublishingPrefillTab,
  publishingTabConversation,
  restorablePublishingTab,
} from '../article-publishing/article-publishing-tab'
import {
  captureClosedTabEntry,
  normalizeRecentlyClosedSection,
} from '../tab-recovery/recently-closed-model'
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
  useBoundTabNavigation(tab)
  if (tab?.promotionStage === 'publish') return <SubmissionRecords tabId={tab.id} />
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
    fs: {
      promotionWriting: vi.fn(async () => ({
        success: true,
        index: { version: 1, topics: [], drafts: [] },
      })),
    },
    dialog: { showOpenDialog: vi.fn(async () => ({ filePaths: [first.path] })) },
    webResources: {
      resolveLaunch: vi.fn(async () => ({
        success: false,
        error: { message: '原账号已移除，请检查网站与账号' },
      })),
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
it('starts company prefill with the chosen account and original file, keeping a refused task local', async () => {
  const prefill = { markdownPath: first.markdownPath, platform: 'csdn', accountId: 'account' }
  const saved = { ...record(first, 'draft'), id: 'company-affair', submission: undefined }
  useTabStore.getState().openTab(createArticlePublishingPrefillTab(workspaceRef, prefill))
  await render(<Workbench />)
  getSnapshot.mockResolvedValue({ success: true, data: { affairs: [saved] } })
  createTask.mockResolvedValue({ success: true, data: saved })
  startTask.mockResolvedValue({ success: false, error: { message: '未授权公开发布' } })
  await click('.article-publishing-footer .primary')
  expect(createTask).toHaveBeenCalledWith(
    expect.objectContaining({ markdownPath: first.markdownPath, accountId: 'account' }),
  )
  expect(createTask.mock.calls[0][0].submission).toBeUndefined()
  expect(startTask).toHaveBeenCalledWith({ workspaceRef, affairId: saved.id })
  expect(active().articlePublishing).toEqual({ affairId: saved.id })
  expect(find('.article-publishing-alert.error').textContent).toContain('未授权公开发布')
  expect(useUIStore.getState().activePanel).not.toBe('promotion')
})

it('restores the submission chat independently of the project publishing overview', async () => {
  vi.stubGlobal('crypto', webcrypto)
  useWorkspaceStore.setState({
    settingsSnapshot: {
      workspacePath: workspaceRef.path,
      settings: { version: 1, name: '项目', type: 'general' },
      revision: null,
      status: 'saved',
    },
  })
  await render(<Workbench />)
  await act(async () => activatePromotion(workspaceRef, 'publish'))
  await vi.waitFor(() => expect(chat()).toMatch(/^publish-/))
  const overview = active()
  const overviewId = chat()
  await act(async () => openSubmission(workspaceRef, first))
  const task = active()
  const taskId = publishingTabConversation(task.articlePublishing!)
  expect(chat()).toBe(taskId)
  useAgentStore.getState().setInput('任务草稿', chat())
  await act(async () => activatePromotion(workspaceRef, 'publish'))
  await vi.waitFor(() => expect(chat()).toBe(overviewId))
  expect(active().id).toBe(overview.id)
  await act(async () => useTabStore.getState().activateTab(task.id))
  expect(chat()).toBe(taskId)
  expect(useAgentStore.getState().input).toBe('任务草稿')
  expect(useTabStore.getState().tabs).toHaveLength(2)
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
  expect(useUIStore.getState().activePanel).toBe('promotion-publish')
  expect(find('.submission-manuscript h2').textContent).toBe('1. 本次投递稿件文件夹')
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
  expect(find('.article-publishing-footer button').textContent).toBe('仅保存本地任务')
  await click('.article-publishing-footer button')
  expect(createTask).toHaveBeenCalledWith(
    expect.objectContaining({ accountId: 'account', submission: first }),
  )
  expect(startTask).not.toHaveBeenCalled()
  expect(active().articlePublishing?.affairId).toBe(saved.id)
  expect(find('.article-publishing-page').textContent).toContain('已保存并核对本地任务')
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
it.each([undefined, first])(
  'opens web history in a diary without activating promotion, binding %j',
  async (submission) => {
    useWorkspaceStore.setState({
      settingsSnapshot: {
        workspacePath: workspaceRef.path,
        customSpace: false,
        revision: null,
        status: 'saved',
        settings: { name: '日记', version: 1, type: 'diary' },
      },
    })
    const old = {
      ...record(first, 'interrupted'),
      submission,
      flow: { nodes: [] },
      status: 'running',
    }
    getSnapshot.mockResolvedValue({ success: true, data: { affairs: [old] } })
    useUIStore.setState({ activePanel: 'affairs' })
    await render(
      <>
        <WebAffairsSidebar workspaceRef={workspaceRef} />
        <Workbench />
      </>,
    )
    await click('.web-affair-row')
    expect(active()).toMatchObject({
      type: 'article-publishing',
      articlePublishing: { affairId: first.key },
    })
    expect(active().articlePublishing?.submission).toEqual(submission)
    expect(find('.article-publishing-page')).toBeTruthy()
    expect(useUIStore.getState().activePanel).toBe('affairs')
  },
)

it('projects actionable dots, live terminal history, and restores a saved task from the folder picker and submission history', async () => {
  await render(
    <PublishingHistoryProvider workspaceRef={workspaceRef}>
      <SubmissionSidebar workspaceRef={workspaceRef} />
    </PublishingHistoryProvider>,
  )
  expect(container.querySelectorAll('.submission-platforms [role=status]')).toHaveLength(1)
  expect(find('button[aria-label="CSDN"] .danger')).toBeTruthy()
  await click('button[aria-label="CSDN"]')
  await click('.submission-choices button')
  await click('.submission-open')
  expect(active().articlePublishing).toMatchObject({ submission: first, affairId: first.key })
  await click('.submission-sidebar .article-publishing-history-row')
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
  expect(find('.submission-files')).toBeNull()
  await click('button[aria-label="CSDN"]')
  expect(find('.submission-files strong').title).toBe(first.path)
  await click('[aria-label="全部投稿记录"]')
  expect(find('.submission-summary').textContent).toContain('全部投稿记录 · 2')
  expect(find('.submission-pick')).toBeNull()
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
  await render(<SubmissionRecords tabId="records" />)
  expect(container.querySelectorAll('tbody tr')).toHaveLength(2)
  expect(container.querySelectorAll('tbody button[title]')).toHaveLength(1)
  await click('tbody button[title]')
  expect(writeText).toHaveBeenCalledWith(url)
  await click('tbody tr')
  expect(find('tbody .submission-path').title).toBe(second.path)
  expect(find('aside .submission-path').title).toBe(second.markdownPath)
  expect(find('aside').textContent).toContain('平台回读证据')
  expect(find('aside summary').textContent).toContain('核验公开页 · 已完成')
  expect(find('aside').textContent).toContain('投稿证据快照')
  await click('aside div button:last-child')
  expect(active().articlePublishing?.submission).toEqual(second)
})

it('follows a legacy task opened from records without inventing a submission or a CSDN conversation', async () => {
  const legacy = { ...record(third, 'cancelled'), submission: undefined, title: '旧稿件' }
  const snapshot = { affairs: [record(first, 'failed'), legacy] }
  getSnapshot.mockResolvedValue({ success: true, data: snapshot })
  await render(
    <PublishingHistoryProvider workspaceRef={workspaceRef}>
      <SubmissionSidebar workspaceRef={workspaceRef} />
      <Workbench />
    </PublishingHistoryProvider>,
  )
  await click('button[aria-label="CSDN"]')
  const row = publishingHistory(snapshot as unknown as WebAffairProjectSnapshot).tasks.find(
    (r) => r.id === legacy.id,
  )!
  await act(async () => openSubmission(workspaceRef, row))
  expect(find('.submission-platforms [aria-pressed=true]').getAttribute('aria-label')).toBe('知乎')
  expect(find('.article-publishing-history-row small').textContent?.trim()).not.toMatch(/^·/)
  expect(find('.article-publishing-header .submission-path').title).toBe(third.markdownPath)
  expect(useAgentStore.getState().conversations[chat()].title).toBe('知乎 · 旧稿件')
  expect(active().articlePublishing?.submission).toBeUndefined()
  expect(startTask).not.toHaveBeenCalled()
})

it('offers to reopen the pending tab when selecting its body instead of the folder', async () => {
  getSnapshot.mockResolvedValue({ success: true, data: { affairs: [] } })
  const single = { ...first, key: 'submission-' + 'e'.repeat(64), path: first.markdownPath }
  openSubmission(workspaceRef, single)
  const id = active().id
  await render(
    <PublishingHistoryProvider workspaceRef={workspaceRef}>
      <SubmissionSidebar workspaceRef={workspaceRef} />
    </PublishingHistoryProvider>,
  )
  await click('.submission-choices button')
  expect(find('.submission-open').textContent).toMatch(/^打开/)
  await click('.submission-open')
  expect(active().id).toBe(id)
  expect(useTabStore.getState().tabs).toHaveLength(1)
})
it('synchronizes the archive summary with the records table and resets all filters', async () => {
  openRecords(workspaceRef)
  await render(
    <PublishingHistoryProvider workspaceRef={workspaceRef}>
      <SubmissionSidebar workspaceRef={workspaceRef} />
      <SubmissionRecords tabId={active().id} />
    </PublishingHistoryProvider>,
  )
  await click('.submission-summary button:nth-child(2)')
  expect((find('[aria-label="按状态筛选"]') as HTMLSelectElement).value).toBe('published')
  expect(container.querySelectorAll('tbody tr')).toHaveLength(1)
  await click('.submission-summary button:first-child')
  expect(container.querySelectorAll('tbody tr')).toHaveLength(2)
})

it.each(['csdn', 'toutiao'] as const)(
  'shows the host review and only verifies the original %s dispatch',
  async (platform) => {
    const draft = record(ref('/demo/a', platform), 'waiting-human')
    const saved = {
      ...draft,
      attempts: [{ id: 'a', status: 'waiting-human' }],
      articlePublishing: {
        ...draft.articlePublishing,
        execution: {
          status: 'waiting-human',
          currentGeneration: 1,
          currentAttemptId: 'a',
          currentStepId: 'verify-publication',
        },
        publication: { status: 'dispatched', reviewEffectKey: 'dispatch' },
        sideEffects: [
          {
            kind: 'publish',
            key: 'dispatch',
            status: 'verified',
            attemptId: 'a',
            dispatchedAt: '2026-01-01',
          },
        ],
        checkpoints: [
          {
            ...draft.articlePublishing.checkpoints[0],
            status: 'waiting-human',
            error: { code: 'PLATFORM_REVIEW_BLOCKED', message: '等待平台审核' },
          },
        ],
      },
    }
    getSnapshot.mockResolvedValue({ success: true, data: { affairs: [saved] } })
    const [row] = publishingHistory({
      affairs: [saved],
    } as unknown as WebAffairProjectSnapshot).tasks
    expect(row.reviewLabel).toBe('等待平台审核')
    openSubmission(workspaceRef, row)
    await render(<Workbench />)
    expect(find('.article-publishing-footer').textContent).toContain('等待平台审核')
    expect(find('.article-publishing-footer .primary').textContent).toBe('核验发布结果')
    expect(find('.article-publishing-retry-review')).toBeNull()
    startTask.mockResolvedValue({
      success: true,
      data: {
        affair: saved,
        resumed: true,
        conversationId: 'article-publishing-' + saved.id,
        browserTabId: 'tab',
      },
    })
    await click('.article-publishing-footer .primary')
    expect(startTask).toHaveBeenCalledWith(expect.objectContaining({ affairId: saved.id }))
    expect(startTask.mock.calls[0][0].csdnRetry).toBeUndefined()
    expect(find('.article-publishing-alert.error').textContent).toContain('等待平台审核')
    expect(find('.article-publishing-footer').textContent).not.toContain('结果未知')
    expect(find('.article-publishing-detail:last-child summary em').textContent).toBe(
      '等待平台审核',
    )
  },
)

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
  await click('.article-publishing-footer button')
  expect(find('.article-publishing-alert.error').textContent).toContain('原账号已移除')
  await click('.article-publishing-header .article-publishing-actions button:nth-child(2)')
  expect(window.cclinkStudio.webResources.resolveLaunch).toHaveBeenCalledTimes(2)
  expect(find('.article-publishing-alert.error').textContent).toContain('原账号已移除')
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
          <SubmissionSidebar workspaceRef={workspaceRef} />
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
  expect(tab.title).toBe('掘金投稿 · 联测')
  expect(tab.articlePublishing?.submission).toMatchObject({
    platform: 'juejin',
    markdownPath: '/demo/宣发稿件/掘金/联测/正文.md',
  })
  expect(find('.article-publishing-history-row').textContent).toContain('未提交')
  await click('[aria-label="知乎"]')
  expect(find('.submission-files')).toBeNull()
  expect(find('.submission-open')).toBeNull()
  await click('[aria-label="掘金"]')
  expect(find('.submission-files strong').title).toBe('/demo/宣发稿件/掘金/联测')
  await click('[aria-label="知乎"]')
  await click('#send')
  await click('.submission-open')
  expect(active().id).toBe(tab.id)
  expect(useTabStore.getState().tabs).toHaveLength(1)
  expect(startTask).not.toHaveBeenCalled()
})

it('shares one live snapshot across the platform dot, queue and records including out-of-order refreshes', async () => {
  await render(
    <PublishingHistoryProvider workspaceRef={workspaceRef}>
      <SubmissionSidebar workspaceRef={workspaceRef} />
      <SubmissionRecords tabId="records" />
    </PublishingHistoryProvider>,
  )
  expect(getSnapshot).toHaveBeenCalledOnce()
  await click('button[aria-label="CSDN"]')
  let resolve!: () => void
  getSnapshot.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = () => done({ success: true, data: { affairs: listed() } })
      }),
  )
  const old = changed()
  for (const [status, pending, terminal] of [
    ['waiting-human', true, false],
    ['result-unknown', true, false],
    ['failed', true, true],
    ['cancelled', false, true],
    ['published', false, true],
  ] as const) {
    getSnapshot.mockResolvedValue({ success: true, data: { affairs: [record(first, status)] } })
    await act(async () => changed())
    expect(!!find('button[aria-label="CSDN"] [role=status]')).toBe(pending)
    expect(find('.submission-segments').textContent).toContain('进行中 (' + Number(!terminal) + ')')
    expect(find('.submission-segments').textContent).toContain(
      '投稿记录 (' + Number(terminal) + ')',
    )
    expect(container.querySelectorAll('tbody tr')).toHaveLength(Number(terminal))
  }
  await act(async () => {
    resolve()
    await old
  })
  expect(container.querySelectorAll('tbody tr')).toHaveLength(1)
  expect(find('.submission-platforms [role=status]')).toBeNull()
})

it('shows a changed original and disables the frozen submission after returning to the tab', async () => {
  const saved = record(first, 'draft')
  Object.assign(saved.articlePublishing.source, { hash: 'a'.repeat(64), size: 12, modifiedAt: 1 })
  getSnapshot.mockResolvedValue({ success: true, data: { affairs: [saved] } })
  const check = vi.spyOn(window.cclinkStudio.articlePublishing, 'inspectSource')
  check.mockResolvedValue({
    success: true,
    data: {
      title: '标题',
      summary: '',
      assets: [],
      warnings: [],
      blockers: [],
      source: {
        markdownPath: first.markdownPath,
        hash: 'b'.repeat(64),
        size: 12,
        modifiedAt: 1,
      },
    },
  })
  openSubmission(
    workspaceRef,
    publishingHistory({ affairs: [saved] } as unknown as WebAffairProjectSnapshot).tasks[0],
  )
  await render(<Workbench />)
  expect(container.textContent).toContain('原稿已变化')
  expect((find('.article-publishing-footer button.primary') as HTMLButtonElement).disabled).toBe(
    true,
  )
  expect(startTask).not.toHaveBeenCalled()
})

it('captures and rehydrates a pending submission before the first affair exists', () => {
  openSubmission(workspaceRef, third)
  const tab = active()
  const entry = captureClosedTabEntry(tab, 0, undefined)
  expect(entry?.snapshot?.articlePublishing).toEqual({ submission: third, affairId: null })
  const batches = normalizeRecentlyClosedSection(
    JSON.parse(
      JSON.stringify({
        version: 1,
        batches: [
          {
            id: 'test',
            reason: 'close',
            closedAt: 123,
            entries: [entry],
            activeTabIdBefore: tab.id,
          },
        ],
      }),
    ),
  )
  expect(batches[0].entries[0].snapshot?.articlePublishing).toEqual(tab.articlePublishing)
})
