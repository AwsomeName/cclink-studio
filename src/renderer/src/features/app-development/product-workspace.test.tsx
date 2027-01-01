import { useCclinkStore } from '../../stores/cclink-store'
import { localWorkspaceRef, remoteWorkspaceRef, type ProjectRef } from '@shared/workspace-ref'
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
let scans: Array<{
  displayed?: number
  path: string
  finish: (value: ProductScan) => void
  fail: () => void
}>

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
  workspaceRef: localWorkspaceRef(path),
  canReadBinary: true,
  documents: {},
  productRoot: 'product',
  activationGeneration: useWorkspaceStore.getState().generation,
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
      acceptProductScan: vi.fn(async () => true),
      cancelProductScan: async () => true,
      scanProduct: ({ path }: ProjectRef, _id: string, displayed?: number) =>
        new Promise((finish, reject) =>
          scans.push({ displayed, path, finish, fail: () => reject(Error()) }),
        ),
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

it.each(['codexhost', 'cclink'] as const)(
  'opens %s in view-only mode and keeps the last confirmed state on failure',
  async (transport) => {
    const ref = remoteWorkspaceRef(
      { workspaceId: 'id', endpointId: 'host', path: '/remote' },
      transport,
    )
    const tab = {
      id: 'remote',
      type: 'app-development',
      workspaceRef: ref,
      productSelection: JSON.stringify([ref.path, 'feature', 'f', 'f']),
    }
    const original = useCclinkStore.getState().session
    const account = (id: string) =>
      useCclinkStore.setState({ session: { ...original, loggedIn: true, user: { id } } } as never)
    try {
      await act(async () => {
        account('first')
        useWorkspaceStore.setState({ activeWorkspaceRef: ref, generation: 9 })
        useTabStore.setState({ tabs: [tab], activeTabId: tab.id } as never)
        root.render(<App tab={tab.id} />)
      })
      await vi.waitFor(() => expect(scans).toHaveLength(1))
      const result = {
        ...scan(ref.path, '远端功能'),
        workspaceRef: ref,
        canReadBinary: transport === 'codexhost',
      }
      result.nodes[0].featureWorkflow = {
        total: 1,
        confirmed: 1,
        designDone: true,
        completed: 0,
        pendingAsks: 0,
        developmentDone: false,
        casesCount: 0,
        gapsCount: 0,
        casesConfirmed: false,
        finalSigned: false,
        badgeText: '1/1',
        badgeTone: 'done',
      }
      await act(async () => scans[0].finish(result))
      expect(host.textContent).toContain('远端功能')
      expect(host.textContent).toContain('远程项目目前仅支持查看')
      expect(host.textContent?.includes('当前连接不支持读取图片')).toBe(!result.canReadBinary)
      const view = useProduct.getState()
      for (const action of [
        view.onTreeAction,
        view.onDefineAction,
        view.onDevelopAction,
        view.onCasesAction,
        view.onIterateAction,
        view.onPreviewRound,
        view.onViewRun,
      ])
        expect(action).toBeUndefined()
      act(() => view.onRefresh())
      await vi.waitFor(() => expect(scans).toHaveLength(2))
      await act(async () => scans[1].fail())
      expect(host.textContent).toContain('已过期')
      expect(useProduct.getState().selected?.featureWorkflow?.confirmed).toBe(1)
      act(() => view.onRefresh())
      await vi.waitFor(() => expect(scans).toHaveLength(3))
      if (transport === 'cclink') {
        await act(async () => account('second'))
        expect(host.textContent).not.toContain('远端功能')
        await act(async () => scans[2].finish(result))
        expect(host.textContent).not.toContain('远端功能')
      } else {
        await act(async () => scans[2].finish(result))
        expect(host.textContent).not.toContain('已过期')
        expect(host.textContent).toContain('远端功能')
      }
    } finally {
      act(() => useCclinkStore.setState({ session: original }))
    }
  },
)

it('acknowledges only results actually displayed across focus, rejection and failure', async () => {
  const path = '/published'
  await open(path, 23)
  const first = { ...scan(path, '已展示'), mockupOrigin: 'preview-1' }
  await act(async () => scans[0].finish(first))
  const refresh = () => window.dispatchEvent(new Event('focus'))
  act(() => {
    refresh()
  })
  await vi.waitFor(() => expect(scans).toHaveLength(2))
  await act(async () => {
    refresh()
    scans[1].finish({ ...first, scanSequence: 2, mockupOrigin: 'preview-2' })
  })
  await vi.waitFor(() => expect(scans).toHaveLength(3))
  await act(async () => scans[2].fail())
  expect(useProduct.getState().mockupOrigin).toBe('preview-1')
  expect(host.textContent).toContain('已过期')
  expect(window.cclinkStudio.fs.acceptProductScan).toHaveBeenCalledExactlyOnceWith(1)
  act(() => {
    refresh()
  })
  await vi.waitFor(() => expect(scans).toHaveLength(4))
  await act(async () => scans[3].finish({ ...first, scanSequence: 4 }))
  expect(window.cclinkStudio.fs.acceptProductScan).toHaveBeenLastCalledWith(4)
  act(() => {
    refresh()
  })
  await vi.waitFor(() => expect(scans).toHaveLength(5))
  await act(async () => scans[4].finish({ ...first, scanSequence: 5, nodes: [] }))
  // A suspicious removal is rechecked by the product view before publication.
  expect(window.cclinkStudio.fs.acceptProductScan).toHaveBeenCalledTimes(2)
  await vi.waitFor(() => expect(scans).toHaveLength(6))
  await act(async () => scans[5].finish({ ...first, scanSequence: 6 }))
  expect(window.cclinkStudio.fs.acceptProductScan).toHaveBeenLastCalledWith(6)
})

it('resends the actually displayed sequence on focus and manual retry after lost acknowledgement', async () => {
  const path = '/ack-lost'
  await open(path, 29)
  vi.mocked(window.cclinkStudio.fs.acceptProductScan).mockRejectedValueOnce(Error('reply lost'))
  await act(async () => scans[0].finish({ ...scan(path, '甲'), scanSequence: 7 }))
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  await vi.waitFor(() => expect(scans).toHaveLength(2))
  expect(scans[1].displayed).toBe(7)
  await act(async () => scans[1].fail())
  act(() => useProduct.getState().onRefresh())
  await vi.waitFor(() => expect(scans).toHaveLength(3))
  expect(scans[2].displayed).toBe(7)
  await open('/changed', 30)
  expect(scans.at(-1)?.displayed).toBeUndefined()
})

it('retains a step reported only by the live frame when the origin is unchanged', async () => {
  const path = '/live-state'
  await open(path, 34)
  const snapshot = (sequence: number) => {
    const data = scan(path, '原型')
    data.mockupOrigin = 'https://mockup.test'
    data.scanSequence = sequence
    data.nodes.push({
      ...data.nodes[0],
      key: 'page',
      id: 'page',
      kind: 'screen',
      parentKey: 'f',
      path: 'product/f/screens/page.yaml',
      mockupPath: 'product/f/mockups/page.html',
      screenSpec: { states: [{ name: '初始' }], happen: [], look: [] },
    })
    return data
  }
  const initial = snapshot(1)
  await act(async () => scans[0].finish(initial))
  act(() => useProduct.getState().onSelect(initial.nodes[1], undefined, '动态步骤'))
  expect(useProduct.getState().selectedState).toBe('动态步骤')
  const frame = host.querySelector('iframe')
  expect(frame).toBeTruthy()
  act(() => useProduct.getState().onRefresh())
  await vi.waitFor(() => expect(scans).toHaveLength(2))
  await act(async () => scans[1].finish(snapshot(2)))
  expect(host.querySelector('iframe')).toBe(frame)
  expect(useProduct.getState().selectedState).toBe('动态步骤')
})
