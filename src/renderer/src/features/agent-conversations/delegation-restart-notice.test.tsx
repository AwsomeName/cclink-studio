// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { InterruptedDelegation } from '@shared/agent-protocol'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { openHomeSession } from '../workspace-open/remote-home'
import { createAgentConversationState } from './conversation-state'
import {
  createConversationRunController,
  type ConversationRunController,
} from './conversation-run-controller'
import { DelegationRestartNotice } from './delegation-restart-notice'
import { cancelImageImport, startImageImport } from './image-import-jobs'
import { visitConversation } from './visit-conversation'

vi.mock('./visit-conversation', () => ({ visitConversation: vi.fn(() => true) }))
vi.mock('../workspace-open/workspace-open-controller', () => ({
  openWorkspaceRef: vi.fn(async (ref) => ref),
}))
vi.mock('../workspace-open/remote-home', () => ({ openHomeSession: vi.fn() }))

const workspaceRef = localWorkspaceRef('/work')
const sessionId = 'agent-1-parent'
const ready: InterruptedDelegation = {
  id: crypto.randomUUID(),
  child: 'agent-2-task',
  at: 1,
  action: 'ready',
  origin: 'local',
}
const review: InterruptedDelegation = {
  ...ready,
  id: crypto.randomUUID(),
  action: 'review',
  reason: 'advanced',
}
const remote: InterruptedDelegation = {
  ...review,
  id: crypto.randomUUID(),
  origin: 'codexhost',
  child: 'ch1:' + 'x'.repeat(43),
  reason: 'authorization',
}
const send = vi.fn<ConversationRunController['send']>()
const query = vi.fn()
const dismiss = vi.fn()
const readSession = vi.fn()
let root: Root
let host: HTMLDivElement
const buttons = (text: string) =>
  Array.from(host.querySelectorAll('button')).filter((b) => b.textContent === text)
const click = (text: string) => act(async () => buttons(text)[0].click())
const parent = () => useAgentStore.getState().conversations[sessionId]
const notice = () => (
  <DelegationRestartNotice sessionId={sessionId} workspaceKey={workspaceRef.path} send={send} />
)
async function show(items = [ready], both = false) {
  query.mockResolvedValue({ items })
  await act(async () =>
    root.render(
      <>
        {notice()}
        {both && notice()}
      </>,
    ),
  )
}
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', {
    agent: { getInterruptedDelegations: query, dismissInterruptedDelegations: dismiss },
    codexHostWorkspace: { readSession },
  })
  useWorkspaceStore.getState().commitActiveWorkspace(workspaceRef)
  useAgentStore.setState({
    activeConversationId: sessionId,
    conversationOrder: [sessionId, ready.child],
    conversations: {
      [sessionId]: createAgentConversationState(sessionId, { workspaceRef }),
      [ready.child]: {
        ...createAgentConversationState(ready.child, { workspaceRef }),
        title: '核对清单',
      },
    },
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  send.mockResolvedValue({ status: 'accepted' })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it.each([
  [{ input: '  未发的草稿  ' }, '文字'],
  [{ pendingImages: [{ id: 'pic', dataUrl: 'data:image/png;base64,AA==' }] }, '图片'],
  [{ mountedResources: [{ id: 'ref' }] }, '挂载资源'],
  [{ mountedSkills: [{ skillId: 'skill' }] }, '技能'],
  [{ queuedMessages: [{ id: 'q', content: '排队消息' }] }, '排队'],
  [{ queuedMessageDispatchId: 'q' }, '排队'],
  [{ messageQueuePauseReason: 'paused' }, '排队'],
  [{ handoff: { switching: true } }, '切换 AI'],
  [{ contextCompaction: { status: 'compacting' } }, '压缩'],
  [{ loading: true }, '正在发送或运行'],
  [{ activeRunId: 'run' }, '正在发送或运行'],
] as const)('protects %j while explaining %s', async (draft, reason) => {
  const before = parent()
  useAgentStore.setState({
    conversations: {
      ...useAgentStore.getState().conversations,
      [sessionId]: { ...before, ...draft } as AgentConversationState,
    },
  })
  const snapshot = structuredClone(parent())
  await show()
  expect(buttons('继续汇总')[0].disabled).toBe(true)
  expect(host.textContent).toContain(reason)
  await click('继续汇总')
  expect(send).not.toHaveBeenCalled()
  expect(parent()).toEqual(snapshot)
  act(() =>
    useAgentStore.setState({
      conversations: { ...useAgentStore.getState().conversations, [sessionId]: before },
    }),
  )
  expect(buttons('继续汇总')[0].disabled).toBe(false)
})

it('tracks pending acceptance even when a terminal event already cleared the run', async () => {
  let finish!: () => void
  const controller = createConversationRunController({
    conversationId: sessionId,
    agentApi: {
      saveMessageImages: vi.fn(),
      abort: vi.fn(),
      compactConversation: vi.fn(),
      sendMessage: () =>
        new Promise((resolve) => {
          finish = () => resolve({ success: false, reason: 'busy' })
        }),
    },
  })
  const sending = controller.send('', undefined, {
    onlyIfIdle: true,
    delegationResume: { ids: [ready.id], operationId: crypto.randomUUID() },
  })
  useAgentStore.getState().finishStreamingMessage(sessionId, parent().activeRunId!)
  await show()
  expect(buttons('继续汇总')[0].disabled).toBe(true)
  await act(async () => {
    finish()
    await sending
  })
  expect(buttons('继续汇总')[0].disabled).toBe(false)
})

it('sends only ready record ids, including a different turn of a review target, once across both views', async () => {
  const second = { ...ready, child: 'agent-3-other', id: crypto.randomUUID() }
  let accept!: () => void
  send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        accept = () => resolve({ status: 'accepted' })
      }),
  )
  await show([ready, review, second, remote], true)
  expect(query).toHaveBeenCalledWith(sessionId)
  expect(host.textContent).toContain('核对清单上次退出时中断')
  expect(host.textContent).toContain('上次退出时仍在进行，请核对')
  expect(readSession).not.toHaveBeenCalled()
  const [a, b] = buttons('继续汇总')
  act(() => {
    a.click()
    a.click()
    b.click()
  })
  expect(send).toHaveBeenCalledExactlyOnceWith('', undefined, {
    onlyIfIdle: true,
    delegationResume: { operationId: expect.any(String), ids: [ready.id, second.id] },
  })
  expect(buttons('忽略')).toHaveLength(8)
  await act(async () => accept())
  expect(buttons('继续汇总')).toHaveLength(0)
  expect(buttons('打开会话核对')).toHaveLength(4)
  expect(buttons('忽略')).toHaveLength(4)
  await act(async () => buttons('打开会话核对')[2].click())
  expect(visitConversation).toHaveBeenCalledWith(ready.child, { workspaceKey: workspaceRef.path })
})

it.each([
  { status: 'ignored', reason: 'busy' },
  { status: 'failed', error: '启动失败' },
] as const)('retains tasks after %j and retries with a fresh operation', async (result) => {
  send.mockResolvedValueOnce(result)
  await show()
  await click('继续汇总')
  expect(host.textContent).toContain(result.status === 'failed' ? result.error : '会话正忙')
  expect(buttons('继续汇总')[0].disabled).toBe(false)
  await click('继续汇总')
  expect(send.mock.calls[0][2]?.delegationResume?.operationId).not.toBe(
    send.mock.calls[1][2]?.delegationResume?.operationId,
  )
  expect(host.innerHTML).toBe('')
})

it.each([true, false])(
  'only allows review and dismissal for unknown delivery (restored=%s)',
  async (restored) => {
    send.mockResolvedValueOnce({ status: 'failed', reason: 'unknown', error: '断开' })
    await show([restored ? { ...review, reason: 'unknown' } : ready])
    if (!restored) await click('继续汇总')
    expect(host.textContent).toContain('上次续接结果不明，请核对')
    expect(Array.from(host.querySelectorAll('button'), (b) => b.textContent)).toEqual([
      '打开会话核对',
      '忽略',
    ])
    await click('打开会话核对')
    expect(visitConversation).toHaveBeenCalledWith(ready.child, { workspaceKey: workspaceRef.path })
    dismiss.mockRejectedValueOnce(Error('写入失败'))
    await click('忽略')
    expect(host.textContent).toContain('写入失败')
    await click('忽略')
    expect(dismiss).toHaveBeenCalledWith(sessionId, [restored ? review.id : ready.id])
    expect(host.innerHTML).toBe('')
    expect(send).toHaveBeenCalledTimes(restored ? 0 : 1)
  },
)

it('only navigates to the exact remote session on request', async () => {
  const session = {
    id: remote.child,
    machineId: 'host',
    workspacePath: '/repo',
    title: '核对远程文档',
    harness: 'codex',
    createdAt: 1,
    updatedAt: 2,
  }
  useCodexHostSessionStore.setState({
    workspaces: {
      test: {
        selectedSessionId: null,
        data: { link: 'online', machineName: 'host', chatEnabled: true, sessions: [session] },
      },
    },
  })
  await show([remote])
  expect(host.textContent).toContain('核对远程文档上次退出时仍在进行，请核对')
  expect(readSession).not.toHaveBeenCalled()
  readSession.mockResolvedValueOnce({
    success: true,
    value: { session: { ...session, id: 'wrong' } },
  })
  await click('打开会话核对')
  expect(openWorkspaceRef).not.toHaveBeenCalled()
  readSession.mockResolvedValueOnce({ success: true, value: { session } })
  await click('打开会话核对')
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'host',
    path: '/repo',
    workspaceId: '/repo',
  }
  expect(openWorkspaceRef).toHaveBeenCalledWith(ref)
  expect(openHomeSession).toHaveBeenCalledWith(ref, remote.child)
  expect(send).not.toHaveBeenCalled()
})

it('dismisses just the selected record without a run', async () => {
  await show([ready, review])
  await click('忽略')
  expect(dismiss).toHaveBeenCalledExactlyOnceWith(sessionId, [ready.id])
  expect(buttons('继续汇总')).toHaveLength(0)
  expect(buttons('打开会话核对')).toHaveLength(1)
  expect(send).not.toHaveBeenCalled()
})

it('leaves no surface on query failure and never auto-sends', async () => {
  query.mockRejectedValueOnce(Error('服务未就绪'))
  await show()
  expect(host.innerHTML).toBe('')
  expect(send).not.toHaveBeenCalled()
})

it('discards a late query after switching away and back to the same session', async () => {
  let late!: () => void
  query.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        late = () => resolve({ items: [ready] })
      }),
  )
  await show()
  await act(async () => root.render(null))
  await show([review])
  await act(async () => late())
  expect(buttons('继续汇总')).toHaveLength(0)
  expect(buttons('打开会话核对')).toHaveLength(1)
})

it('ignores a response without a task list', async () => {
  query.mockResolvedValueOnce({})
  await show()
  expect(host.innerHTML).toBe('')
  expect(send).not.toHaveBeenCalled()
})

it('blocks while an image is being prepared, then observes cancellation', async () => {
  await show()
  const scope = 'local:' + sessionId
  try {
    act(() => {
      void startImageImport(
        scope,
        [],
        () => [],
        () => {},
        () => new Promise(() => {}),
      )
    })
    expect(buttons('继续汇总')[0].disabled).toBe(true)
    expect(host.textContent).toContain('图片正在处理')
    await click('继续汇总')
    expect(send).not.toHaveBeenCalled()
  } finally {
    act(() => cancelImageImport(scope))
  }
  expect(buttons('继续汇总')[0].disabled).toBe(false)
})

it('rechecks a draft entered before the button has repainted', async () => {
  await show()
  const button = buttons('继续汇总')[0]
  act(() => {
    useAgentStore.getState().setInput('刚输入的文字', sessionId)
    button.click()
  })
  expect(send).not.toHaveBeenCalled()
  expect(parent().input).toBe('刚输入的文字')
})

it('keeps both views review-only on a rejected send promise', async () => {
  send.mockRejectedValueOnce(Error('lost reply'))
  await show([ready], true)
  await click('继续汇总')
  expect(buttons('继续汇总')).toHaveLength(0)
  expect(buttons('打开会话核对')).toHaveLength(2)
  expect(host.textContent).toContain('上次续接结果不明')
})

it('retracts refused attempts and leaves exactly one user message after a retry', async () => {
  const sendMessage = vi
    .fn()
    .mockResolvedValueOnce({ success: false, reason: 'busy' })
    .mockResolvedValueOnce({ success: false, error: '明确未提交' })
    .mockImplementation(async (conversationId, { runId }) => ({
      success: true,
      configurationReceipt: {
        conversationId,
        runId,
        roleRef: parent().configuration.roleRef,
        configurationRevision: parent().configuration.revision,
        skills: [],
      },
    }))
  send.mockImplementation(
    createConversationRunController({
      conversationId: sessionId,
      agentApi: {
        sendMessage,
        saveMessageImages: vi.fn(),
        abort: vi.fn(),
        compactConversation: vi.fn(),
      },
    }).send,
  )
  await show([ready, review], true)
  const messages = () => parent().messages.filter((m) => m.role === 'user')
  for (const reason of ['会话正忙', '明确未提交']) {
    await click('继续汇总')
    expect(host.textContent).toContain(reason)
    expect(messages()).toHaveLength(0)
    expect(buttons('继续汇总')).toHaveLength(2)
  }
  await act(async () => {
    const [a, b] = buttons('继续汇总')
    a.click()
    b.click()
    useAgentStore.getState().setInput('稍后发送', sessionId)
  })
  expect(sendMessage).toHaveBeenCalledTimes(3)
  expect(messages()).toMatchObject([{ rawText: '续接委派并汇总结果' }])
  expect(parent().input).toBe('稍后发送')
  expect(buttons('继续汇总')).toHaveLength(0)
  expect(buttons('打开会话核对')).toHaveLength(2)
})
