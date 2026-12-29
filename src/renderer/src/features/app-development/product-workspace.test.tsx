// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProductScan } from '@shared/app-development'
import { useFsStore } from '../../stores/fs-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAgentStore } from '../../stores/agent-store'
import { createProjectConversation } from '../agent-conversations/project-conversations'
import { handleAgentOpenSessionRequest } from '../agent-conversations/agent-session-open'
import { useProduct } from './product-view-state'
import { ProductHeader, ProductDetail, useProductSession } from './product-workspace'

const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
let scans: Array<{ path: string; finish: (value: ProductScan) => void; fail: () => void }>

function App({ tab }: { tab: string }) {
  useProductSession(tab)
  return (
    <>
      <ProductDetail />
      <ProductHeader />
    </>
  )
}

const scan = (path: string, name: string): ProductScan => ({
  workspacePath: path,
  productRoot: 'product',
  activationGeneration: 1,
  scanSequence: 1,
  productId: path,
  status: 'ready',
  complete: true,
  issues: [],
  nodes: [
    {
      key: 'f',
      id: 'f',
      kind: 'feature',
      name,
      path: 'product/f',
      parentKey: null,
      featureId: 'f',
      roundId: null,
      issues: [],
      bindable: true,
      description: '',
      references: [],
    },
  ],
})

async function open(path: string, generation: number) {
  await act(async () => {
    useWorkspaceStore.setState({
      activeWorkspaceRef: { kind: 'local', path },
      generation,
    } as never)
    useFsStore.setState({ workspacePath: path })
    useTabStore.setState({
      tabs: [
        {
          id: path,
          type: 'app-development',
          title: 'App 开发',
          productSelection: JSON.stringify([path, 'feature', 'f', 'f']),
        },
      ],
      activeTabId: path,
    } as never)
    root.render(<App tab={path} />)
  })
  await act(async () => void (await vi.waitFor(() => expect(scans.at(-1)?.path).toBe(path))))
}

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  scans = []
  window.cclinkStudio = {
    fs: {
      watchDir: async () => () => {},
      cancelProductScan: async () => true,
      scanProduct: (path: string) =>
        new Promise((finish, reject) => scans.push({ path, finish, fail: () => reject(Error()) })),
    },
  } as never
  Element.prototype.scrollTo = (() => {}) as never
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

it('shows the last content at once when returning to a project, then the fresh scan', async () => {
  await open('/a', 1)
  expect(host.textContent).toContain('正在读取产品资料')
  await act(async () => scans.at(-1)!.finish(scan('/a', '功能甲')))
  expect(host.textContent).toContain('功能甲')

  await open('/b', 2)
  expect(host.textContent).not.toContain('功能甲')

  await open('/a', 3)
  expect(host.textContent).toContain('功能甲')
  expect(host.textContent).toContain('正在核对最新资料')
  await act(async () => scans.at(-1)!.finish(scan('/a', '功能乙')))
  expect(host.textContent).toContain('功能乙')
  expect(host.textContent).not.toContain('功能甲')
  expect(host.textContent).not.toContain('正在核对最新资料')
})

it('marks cached content as expired when the rescan fails', async () => {
  await open('/c', 4)
  await act(async () => scans.at(-1)!.finish(scan('/c', '功能丙')))
  await open('/d', 5)
  await open('/c', 6)
  await act(async () => scans.at(-1)!.fail())
  expect(host.textContent).toContain('功能丙')
  expect(host.textContent).toContain('已过期')
})

it('后台派发保留讨论草稿，胶囊按批次计数，切到过程后可一键返回原讨论', async () => {
  const path = '/process'
  await open(path, 1)
  let discussion = ''
  await act(async () => {
    discussion = createProjectConversation({ kind: 'local', path })
  })
  const data = scan(path, '首页')
  const id = 'agent-12345678-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const job = {
    jobId: 'j',
    status: '开发中',
    label: '首页、弹窗',
    screens: ['a', 'b'],
    outcomes: {},
    canCancel: true,
    canRetry: false,
    conversationId: id,
    runId: 'run',
  }
  data.nodes[0].featureWorkflow = {
    total: 2,
    confirmed: 2,
    completed: 0,
    pendingAsks: 0,
    designDone: true,
    developmentDone: false,
    casesCount: 0,
    gapsCount: 0,
    casesConfirmed: false,
    finalSigned: false,
    badgeText: '开发中',
    badgeTone: 'muted',
    devJobs: [
      job,
      { ...job, jobId: 'peer', label: '另一功能' },
      { ...job, jobId: 'legacy', status: '排队中', conversationId: undefined, runId: undefined },
      { ...job, jobId: 'other', runId: 'old', status: '已结束，未回传' },
      { ...job, jobId: 'done', runId: 'done', reportedAt: 'now', status: '已完成' },
    ],
  }
  await act(async () => scans.at(-1)!.finish(data))
  await act(async () => {
    useAgentStore.getState().setInput('保留的讨论草稿', discussion)
    const result = await handleAgentOpenSessionRequest({
      workspaceKind: 'local',
      workspaceKey: path,
      requestId: id.slice(6),
      sourceConversationId: 'ui-background',
      send: true,
      prompt: '后台指令',
      focus: false,
    })
    expect(result.sessionId).toBe(id)
  })
  expect(useAgentStore.getState().activeConversationId).toBe(discussion)
  const click = async (selector: string) =>
    act(async () => host.querySelector<HTMLButtonElement>(selector)!.click())
  expect(host.querySelector('.appdev-run-status')?.textContent).toContain('1 执行中')
  await click('.appdev-run-status')
  expect(host.querySelectorAll('.appdev-run-row')).toHaveLength(3)
  expect(host.textContent).toContain('已结束，未回传')
  expect(host.textContent).toContain('已回传')
  await click('.appdev-run-row button')
  expect(useAgentStore.getState().activeConversationId).toBe(id)
  expect(host.textContent).toContain('← 返回刚才的讨论')
  await click('.appdev-context.is-process')
  expect(useAgentStore.getState().activeConversationId).toBe(discussion)
  expect(useAgentStore.getState().conversations[discussion].input).toBe('保留的讨论草稿')
  expect(useProduct.getState().process).toBeUndefined()
})
