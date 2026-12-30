// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConversationMessageRenderer } from '../../components/common/ConversationMessageRenderer'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAgentStore } from '../../stores/agent-store'
import { createAgentConversationState } from './conversation-state'
import { branchActions, CheckBranchList, useBranchFeedback } from './branch-actions'
import {
  BranchProvider,
  localBranches,
  remoteBranches,
  type ConversationBranches,
} from './conversation-branch'

const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useBranchFeedback.setState(new Map(), true)
  vi.unstubAllGlobals()
})

const id = 'agent-1-source'
it('checks local facts again before dispatch and distinguishes missing bindings from unsupported runtimes', async () => {
  const c = createAgentConversationState(id, { workspaceRef: { kind: 'local', path: '/test' } })
  c.sessionId = 's'
  c.sessionCompatibilityFingerprint = 'f'
  c.messages[0]!.id = 'reply'
  c.branchPoints = [{ messageId: 'reply', runId: 'r' }]
  const check = (patch: Partial<typeof c> = {}) => {
    useAgentStore.setState({ conversations: { [id]: { ...c, ...patch } } })
    return localBranches.availability(id, 'reply')
  }
  expect(check()).toEqual({ ok: true })
  expect(check({ loading: true })).toMatchObject({ code: 'running' })
  expect(check({ queuedMessageDispatchId: 'queued' })).toMatchObject({ code: 'queued' })
  expect(check({ archivedAt: 1 })).toMatchObject({ code: 'archived' })
  expect(check({ handoff: { switching: true } })).toMatchObject({ code: 'handoff' })
  expect(check({ runtimeBinding: { kind: 'acp', implementationId: 'agy' } })).toMatchObject({
    code: 'unsupported',
  })
  expect(check({ runtimeBinding: undefined })).toMatchObject({ code: 'unavailable' })
  for (const patch of [
    { sessionId: null },
    { sessionCompatibilityFingerprint: null },
    { branchPoints: [] },
    { messages: [...c.messages, ...c.messages] },
    { messages: [{ ...c.messages[0]!, isStreaming: true }] },
  ])
    expect(check(patch)).toMatchObject({ code: 'missing' })
  useAgentStore.setState({
    pendingConfirmations: [
      { id: 'q', conversationId: id, toolName: 'question', riskLevel: 'read', summary: [] },
    ],
  })
  expect(check({ loading: true })).toMatchObject({ code: 'waiting' })
  await expect(localBranches.create(id, 'reply', 'side')).rejects.toThrow('审批或提问')
})

const render = async (adapter: ConversationBranches, conversationId = id) =>
  act(async () =>
    root.render(
      <BranchProvider adapter={adapter}>
        {['welcome', 'old', 'new', 'stream'].map((key) => (
          <ConversationMessageRenderer
            key={key}
            panelId="panel"
            conversationId={conversationId}
            detached
            workspaceKey={null}
            message={{
              id: key,
              role: 'assistant',
              timestamp: 0,
              rawText: key === 'old' ? '' : '正文',
              isStreaming: key === 'stream',
              content: key === 'old' ? [] : [{ type: 'text', text: '正文' }],
            }}
          />
        ))}
      </BranchProvider>,
    ),
  )
const row = (id: string) => host.querySelector<HTMLElement>('[data-scroll-message="' + id + '"]')!
const button = (id: string) => row(id).querySelector<HTMLButtonElement>('.message-branch')!

it('keeps CCLink disabled and focusable, omits welcome and streaming actions and handles empty replies', async () => {
  await render(remoteBranches)
  expect(button('welcome')).toBeNull()
  expect(row('stream').querySelector('.message-footer-row')).not.toBeNull()
  expect(row('stream').querySelector('button')).toBeNull()
  expect(row('old').querySelectorAll('button')).toHaveLength(1)
  expect(Array.from(row('new').querySelectorAll('button'), (b) => b.ariaLabel)).toEqual([
    '复制整条消息',
    '朗读此消息',
    '从这里新建分支',
  ])
  const el = button('new')
  el.focus()
  expect(document.activeElement).toBe(el)
  expect(el.getAttribute('aria-disabled')).toBe('true')
  expect(document.getElementById(el.getAttribute('aria-describedby')!)?.textContent).toBe(
    '暂不支持分支',
  )
  el.click()
  expect(useBranchFeedback.getState().size).toBe(0)
})

it.each([false, true])(
  'uses the local retryable flag even with identical error text (%s)',
  async (retryable) => {
    const ref = { kind: 'local' as const, path: '/test' }
    const c = createAgentConversationState(id, { workspaceRef: ref })
    c.sessionId = 'session'
    c.sessionCompatibilityFingerprint = 'fp'
    c.messages[0]!.id = 'reply'
    c.branchPoints = [{ messageId: 'reply', runId: 'run' }]
    useWorkspaceStore.setState({ activeWorkspaceRef: ref })
    useAgentStore.setState({ conversations: { [id]: c } })
    const branchConversation = vi
      .fn()
      .mockResolvedValue({ success: false, retryable, error: '分支请求被拒绝' })
    vi.stubGlobal('cclinkStudio', { agent: { branchConversation } })
    await act(async () =>
      root.render(
        <ConversationMessageRenderer
          panelId="p"
          conversationId={id}
          workspaceKey={workspaceRefKey(ref)}
          message={c.messages[0]!}
        />,
      ),
    )
    await act(async () => button('reply').click())
    const alert = row('reply').querySelector('[role=alert]')!
    expect(alert.textContent).toContain('分支请求被拒绝')
    expect(Array.from(alert.querySelectorAll('button'), (el) => el.textContent)).toEqual(
      retryable ? ['重试', '关闭'] : ['关闭'],
    )
    await act(async () => alert.querySelector('button')!.click())
    expect(branchConversation).toHaveBeenCalledTimes(retryable ? 2 : 1)
    if (!retryable) expect(host.querySelector('[role=alert]')).toBeNull()
  },
)

it.each([true, false])(
  'scopes pending and failed actions to the clicked reply, uncertain=%s',
  async (uncertain) => {
    let reject!: (error: Error) => void
    const execute = vi.fn(
      () =>
        new Promise<void>((_, fail) => {
          reject = fail
        }),
    )
    const refresh = vi.fn(async () => {})
    const adapter = {
      ...branchActions(
        (id) => id,
        () => undefined,
        execute,
        refresh,
      ),
      row: () => undefined,
    }
    await render(adapter)
    await act(async () => {
      button('old').click()
      button('new').click()
    })
    expect(execute).toHaveBeenCalledExactlyOnceWith(id, 'old', 'center')
    expect(button('old').getAttribute('aria-busy')).toBe('true')
    expect(button('new').getAttribute('aria-busy')).not.toBe('true')
    expect(button('new').getAttribute('aria-disabled')).toBe('true')
    await render(adapter, 'other')
    await act(async () => reject(uncertain ? new CheckBranchList('未收到结果') : Error('操作失败')))
    expect(host.querySelector('[role=alert]')).toBeNull()
    await render(adapter)
    expect(row('new').querySelector('[role=alert]')).toBeNull()
    const alert = row('old').querySelector('[role=alert]')!
    expect(alert.textContent).toContain(uncertain ? '核对远端会话列表' : '操作失败')
    expect(alert.textContent?.includes('重试')).toBe(!uncertain)
    if (uncertain) {
      await act(async () => button('old').click())
      expect(execute).toHaveBeenCalledTimes(1)
      await act(async () => alert.querySelector('button')!.click())
      expect(refresh).toHaveBeenCalledOnce()
      expect(host.querySelector('[role=alert]')).toBeNull()
    }
  },
)

it('skips unchanged history on new projected snapshots but updates the live branch reason', async () => {
  const readAuthor = vi.fn(() => '历史助手')
  const author = {
    get name() {
      return readAuthor()
    },
  }
  async function update(text: string, waiting = false) {
    const adapter = {
      ...branchActions(
        (id) => id,
        () => (waiting ? 'waiting' : 'running'),
        vi.fn(),
      ),
      row: () => undefined,
    }
    await act(async () =>
      root.render(
        <BranchProvider adapter={adapter}>
          {['history', 'current'].map((key) => (
            <ConversationMessageRenderer
              key={key}
              panelId="panel"
              conversationId={id}
              detached
              workspaceKey={null}
              author={key === 'history' ? author : undefined}
              message={{
                id: key,
                role: 'assistant',
                timestamp: 0,
                rawText: '',
                isStreaming: key === 'current',
                content: [{ type: 'text', text: key === 'history' ? '上一轮' : text }],
              }}
            />
          ))}
        </BranchProvider>,
      ),
    )
  }
  await update('起')
  expect(readAuthor).toHaveBeenCalled()
  readAuthor.mockClear()
  await update('起草中')
  expect(row('current').textContent).toContain('起草中')
  expect(readAuthor).not.toHaveBeenCalled()
  await update('等待', true)
  expect(row('history').textContent).toContain('有待处理的审批或提问')
})
