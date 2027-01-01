import { expect, it, vi } from 'vitest'
import type { CodexHostSessionView, CodexHostTurnState } from '../../shared/codexhost-session'
import { remoteWorkspaceRef, workspaceRefKey } from '../../shared/workspace-ref'
import { CodexHostSessionNotifications } from './codexhost-session-notifications'

const ref = remoteWorkspaceRef(
  { endpointId: 'host', workspaceId: 'opaque', path: '/project' },
  'codexhost',
)
const id = 'ch1:' + 'x'.repeat(43)
const target = { kind: 'codexhost', id, workspaceKey: workspaceRefKey(ref) }
function snapshot(state: CodexHostTurnState, turn = 'one'): CodexHostSessionView {
  return {
    session: {
      id,
      machineId: 'host',
      workspacePath: ref.path,
      title: 'private',
      createdAt: 1,
      updatedAt: 1,
      harness: 'codex',
    },
    link: 'online',
    interactions: [],
    turns: [{ id: turn, state, items: [] }],
  }
}
function fixture(full = false) {
  const send = vi.fn(() => 'ok')
  const observer = new CodexHostSessionNotifications({ send, fullAccess: () => full })
  observer.setOpen([ref])
  const observe = (view: CodexHostSessionView, epoch = 'epoch', automatic = true) =>
    observer.observe(view, epoch, automatic)
  return { observer, observe, send }
}
it('baselines 50 sessions, ignores unobserved history, stops and unknown outcomes', () => {
  const { observe, send } = fixture()
  for (let i = 0; i < 50; i++) {
    const view = snapshot('completed')
    view.session.id += i
    observe(view)
  }
  observe(snapshot('completed'))
  observe(snapshot('failed', 'history'))
  observe(snapshot('running'))
  observe(snapshot('interrupted'))
  observe(snapshot('running', 'next'))
  observe(snapshot('unknown', 'next'))
  expect(send).not.toHaveBeenCalled()
})
it('keeps the same epoch over reconnect, resets after a restart, and forgets closed projects', () => {
  const { observe, observer, send } = fixture()
  observe(snapshot('running'))
  observer.setOpen([{ ...ref }])
  observe(snapshot('completed'))
  observe(snapshot('completed'))
  expect(send).toHaveBeenCalledWith(
    'notifySuccess',
    '远程 Agent 已回复',
    '点击查看本轮结果',
    target,
  )
  observe(snapshot('running', 'two'))
  observe(snapshot('completed', 'two'), 'new')
  observe(snapshot('running', 'three'), 'new')
  observer.setOpen([{ ...ref, endpointId: 'other' }])
  observe(snapshot('completed', 'three'), 'new')
  observer.setOpen([ref])
  observe(snapshot('completed', 'three'), 'new')
  expect(send).toHaveBeenCalledOnce()
})
it('requires live evidence for short turns and deduplicates both ids of a renamed turn', () => {
  const { observe, observer, send } = fixture()
  observe(snapshot('completed'))
  observer.liveTurn(id, 'other', 'two')
  observe(snapshot('completed', 'two'))
  observer.liveTurn(id, 'epoch', 'three')
  observe(snapshot('completed', 'three'))
  observer.liveTurn(id, 'epoch', 'three')
  observe(snapshot('completed', 'three'))
  expect(send).toHaveBeenCalledOnce()
  observe(snapshot('running', 'temp'))
  observe(snapshot('completed', 'permanent'))
  observe(snapshot('running', 'temp'))
  observe(snapshot('completed', 'temp'))
  observe(snapshot('running', 'permanent'))
  observe(snapshot('completed', 'permanent'))
  expect(send).toHaveBeenCalledTimes(2)
})
it.each([
  { studioDelegated: true as const },
  { delegation: { client: 'other' } },
  { branch: { sourceId: 'source' } },
])('excludes child success but keeps failures %j', (relation) => {
  const { observe, send } = fixture()
  for (const state of ['running', 'completed', 'running', 'failed'] as const) {
    const view = snapshot(state)
    Object.assign(view.session, relation)
    observe(view)
  }
  expect(send).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledWith('notifyFailure', '远程会话运行失败', '点击查看失败原因', target)
})
it('drops archived, deleted, internal and foreign sessions', () => {
  const { observe, send } = fixture()
  for (const row of [
    { archivedAt: 1 },
    { annotation: 'studio:daily-report' },
    { machineId: 'other' },
    { workspacePath: '/other' },
  ]) {
    observe(snapshot('running'))
    const view = snapshot('failed')
    Object.assign(view.session, row)
    observe(view)
  }
  observe(snapshot('running'))
  observe({ ...snapshot('completed'), removed: true })
  expect(send).not.toHaveBeenCalled()
})
const request = {
  requestId: 1,
  title: 'private',
  description: 'private',
  native: true,
  actions: [],
}
it.each([true, false])('deduplicates wake and projection, wake first %s', (wakeFirst) => {
  const { observe, observer, send } = fixture()
  observe(snapshot('running'))
  const wait = () =>
    observer.waiting({ sessionId: id, turnId: 'one', status: 'waiting_approval', requests: [1] })
  const view = { ...snapshot('waiting-approval'), interactions: [request] }
  if (wakeFirst) wait()
  observe(view)
  wait()
  expect(send).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledWith(
    'notifyApproval',
    '远程会话等待审批',
    expect.any(String),
    target,
  )
  observe({ ...view, interactions: [{ ...request, requestId: '1' }] })
  expect(send).toHaveBeenCalledTimes(2)
  observer.setOpen([])
  observer.waiting({ sessionId: id, turnId: 'other', status: 'waiting_question', requests: [2] })
  expect(send).toHaveBeenLastCalledWith('notifyApproval', '远程会话等待回答', expect.any(String), {
    kind: 'codexhost',
    id,
  })
})
it('does not consume a live delegated wake in the first waiting snapshot', () => {
  const { observe, observer, send } = fixture()
  const view = { ...snapshot('waiting-approval'), interactions: [request] }
  observe(snapshot('waiting-approval'))
  observe(view)
  expect(send).not.toHaveBeenCalled()
  const wake = () =>
    observer.waiting({ sessionId: id, turnId: 'one', status: 'waiting_approval', requests: [1] })
  wake()
  observe(view)
  wake()
  expect(send).toHaveBeenCalledOnce()
})
it('absorbs the first late request id, baselines existing waits and never confuses numeric ids with strings', () => {
  const { observe, send } = fixture()
  observe(snapshot('waiting-question'))
  observe(snapshot('waiting-question'))
  expect(send).not.toHaveBeenCalled()
  observe(snapshot('waiting-approval', 'next'))
  const view = { ...snapshot('waiting-approval', 'next'), interactions: [request] }
  observe(view)
  expect(send).toHaveBeenCalledOnce()
  observe({ ...view, interactions: [{ ...request, requestId: '1' }] })
  expect(send).toHaveBeenCalledTimes(2)
})
it('suppresses full access approval races but keeps questions and protected manual requests', () => {
  const { observe, send } = fixture(true)
  observe(snapshot('running'))
  const view = { ...snapshot('waiting-approval'), interactions: [request] }
  observe(view, 'epoch', false)
  const approval = { mode: 'full', owned: true, outcome: 'pending' }
  observe({ ...view, approval })
  expect(send).not.toHaveBeenCalled()
  observe({ ...view, approval, interactions: [{ ...request, requestId: 2, questions: [] }] })
  observe({ ...view, approval: { ...approval, protected: true } })
  expect(send).toHaveBeenCalledTimes(2)
})
it('evicts old outcomes and waits after 512 distinct entries', () => {
  const { observe, send, observer } = fixture()
  for (let i = 0; i <= 512; i++) {
    observe(snapshot('running', String(i)))
    observe(snapshot('completed', String(i)))
    observer.waiting({
      sessionId: id,
      turnId: String(i),
      requests: [i],
      status: 'waiting_approval',
    })
  }
  expect(observer['outcomes'].size).toBe(512)
  expect(observer['requests'].size).toBe(512)
  expect(observer['waits'].size).toBe(512)
  expect(send).toHaveBeenCalledTimes(1026)
})

it('does not mistake the previously visible result for a renamed active turn', () => {
  const { observe, send } = fixture()
  observe({ ...snapshot('completed', 'old'), activeTurnId: 'running' })
  observe(snapshot('completed', 'old'))
  expect(send).not.toHaveBeenCalled()
  observe(snapshot('completed', 'new'))
  expect(send).toHaveBeenCalledOnce()
})
