// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { useCodexHostSessionStore } from '../../features/codexhost-workspace/codexhost-session-store'
import { composerCommandTarget } from '../../features/shortcuts/use-shortcut-router'
import { remoteAgentComposerKey } from '../../features/cclink-remote/remote-message-queue-state'
import { RemoteAgentController } from '../../features/cclink-remote/remote-agent-controller'
import { AgentPanel } from './AgentPanel'

// Exercise both real routes, including provider projection, shortcuts' DOM targets and toolbar.
vi.mock('../../features/codexhost-workspace/codexhost-session-store', async (original) => ({
  ...(await original<
    typeof import('../../features/codexhost-workspace/codexhost-session-store')
  >()),
  startCodexHostSessionSync: vi.fn(),
}))
const ref: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'test-host',
  workspaceId: '/test',
  path: '/test',
}
const key = workspaceRefKey(ref)!
const ok = (value: unknown) => ({ success: true, value })
const summary = (id: string) => ({
  id,
  machineId: ref.endpointId,
  workspacePath: ref.path,
  harness: 'codex',
  title: id,
  origin: 'studio',
  createdAt: 1,
  updatedAt: 1,
})
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let chatEnabled = true
const setChatEnabled = vi.fn(async () => ok(null))
const createSession = vi.fn(async () => ok(summary('created')))
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('requestAnimationFrame', () => 0)
  chatEnabled = true
  setChatEnabled.mockClear()
  createSession.mockClear()
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      window: { focusRenderer: async () => {} },
      remote: {
        getStatus: async () => ({
          state: 'online',
          compatibility: 'compatible',
          capabilities: { agent: { session: true, stream: true, imageInput: true } },
        }),
      },
      codexHostWorkspace: {
        listSessions: async () =>
          ok({
            link: 'online',
            machineName: 'Test',
            chatEnabled,
            sessions: [],
            harnesses: [],
          }),
        readSession: async ({ sessionId }: { sessionId: string }) =>
          ok({ session: summary(sessionId), turns: [], interactions: [], epoch: 'test' }),
        setChatEnabled,
        createSession,
      },
    },
  })
  useCclinkStore.setState({ connectRealtime: async () => true, realtime: { state: 'online' } })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
  useCclinkStore.setState(useCclinkStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  Reflect.deleteProperty(window, 'cclinkStudio')
  vi.unstubAllGlobals()
})
async function show(workspace: RemoteWorkspaceRef) {
  await act(async () => {
    useWorkspaceStore.getState().commitActiveWorkspace(workspace)
    root.render(<AgentPanel variant="center" />)
  })
}
it.each(['cclink', 'codexhost'] as const)(
  'uses the local scope row and common action order for %s',
  async (transport) => {
    await show({ ...ref, transport })
    expect(host.querySelectorAll('textarea.agent-input')).toHaveLength(1)
    expect(host.querySelector('textarea.agent-input')?.getAttribute('aria-label')).toBe('对话消息')
    expect(
      Array.from(host.querySelectorAll('.agent-context-chip-main'), (el) => el.textContent),
    ).toEqual(['全部'])
    expect(
      Array.from(host.querySelectorAll('[data-agent-action]'), (el) =>
        el.getAttribute('data-agent-action'),
      ),
    ).toEqual([
      'diagnostics',
      'addContext',
      'role',
      'permissionMode',
      'contextUsage',
      'runtime',
      'voice-input',
      'send',
    ])
  },
)
it('leaves the selected session and the next draft alone when session creation finishes late', async () => {
  let finish!: () => void
  createSession.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(ok(summary('late')))
      }),
  )
  await show(ref)
  const store = useCodexHostSessionStore.getState
  await act(async () => store().updateDraft('new:' + key, (d) => ({ ...d, text: 'first' })))
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!.click(),
  )
  expect(createSession).toHaveBeenCalledTimes(1)
  await act(async () => {
    store().select(ref, 'other')
    store().updateDraft('other', (d) => ({ ...d, text: 'keep me' }))
  })
  expect(composerCommandTarget(host.querySelector('textarea'))).toMatchObject({
    kind: 'codexhost-thread',
    workspaceKey: key,
    sessionId: 'other',
    epoch: 'test',
  })
  expect(host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')?.disabled).toBe(false)
  await act(async () => finish())
  expect(store().workspaces[key]?.selectedSessionId).toBe('other')
  expect(host.querySelector('textarea')?.value).toBe('keep me')
})

it('isolates answers to identically numbered CCLink questions and disables offline submission', async () => {
  const workspace = { ...ref, transport: 'cclink' as const }
  const question = {
    type: 'userQuestion' as const,
    id: 'same-id',
    requestId: 'turn-1',
    toolUseId: 'tool-1',
    timestamp: 1,
    questions: [{ id: 'q', question: '范围', options: [{ label: '当前项目' }] }],
  }
  useCclinkStore.setState({
    activeSessionsRef: workspace,
    selectedSessionId: 'a',
    sessions: ['a', 'b'].map((id) => ({
      id,
      name: id,
      serverId: workspace.endpointId,
      workspaceId: workspace.workspaceId,
      workspacePath: workspace.path,
      status: 'active' as const,
      createdAt: 1,
      updatedAt: 1,
      contextUsage: 0,
      messageCount: 1,
    })),
    messages: { a: [question], b: [{ ...question }] },
  })
  await show(workspace)
  expect(composerCommandTarget(host.querySelector('textarea'))).toBeUndefined()
  const select = () => host.querySelector<HTMLSelectElement>('.agent-question-card select')!
  await act(async () => {
    select().value = '当前项目'
    select().dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(select().value).toBe('当前项目')
  await act(async () => useCclinkStore.setState({ selectedSessionId: 'b' }))
  expect(select().value).toBe('')
  await act(async () => useCclinkStore.setState({ realtime: { state: 'offline' } }))
  expect(select().disabled).toBe(true)
  expect(host.querySelector('.agent-panel-status')?.textContent).toContain('离线')
  expect(host.querySelector<HTMLButtonElement>('[data-agent-action=send]')?.disabled).toBe(true)
})

it('does not send after a workspace switch during first-use authorization', async () => {
  chatEnabled = false
  let grant!: () => void
  setChatEnabled.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        grant = () => {
          chatEnabled = true
          resolve(ok(null))
        }
      }),
  )
  await show(ref)
  const store = useCodexHostSessionStore.getState
  const draftKey = 'new:' + key
  await act(async () => store().updateDraft(draftKey, (d) => ({ ...d, text: 'wait' })))
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!.click(),
  )
  await act(async () => host.querySelector<HTMLInputElement>('.chs-dialog input')!.click())
  await act(async () =>
    host.querySelector<HTMLButtonElement>('.chs-dialog-actions button:last-child')!.click(),
  )
  expect(setChatEnabled).toHaveBeenCalledTimes(1)
  await show({ ...ref, endpointId: 'other-machine' })
  await show(ref)
  await act(async () => grant())
  expect(createSession).not.toHaveBeenCalled()
  expect(store().drafts[draftKey]?.text).toBe('wait')
})

it('keeps a pending CodexHost send locked across project remounts', async () => {
  let finish!: () => void
  createSession.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(ok(summary('late')))
      }),
  )
  await show(ref)
  const store = useCodexHostSessionStore.getState
  const draftKey = 'new:' + key
  const send = () => host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!
  await act(async () => store().updateDraft(draftKey, (d) => ({ ...d, text: 'once' })))
  await act(async () => send().click())
  await show({ ...ref, endpointId: 'other-machine' })
  await show(ref)
  const disabled = send().disabled
  await act(async () => send().click())
  await act(async () => finish())
  expect(createSession).toHaveBeenCalledTimes(1)
  expect(disabled).toBe(true)
  expect(store().drafts[draftKey]).toBeUndefined()
  await act(async () => store().updateDraft(draftKey, (d) => ({ ...d, text: 'next' })))
  expect(send().disabled).toBe(false)
})

it('does not ask for elevated execution or retry an old send after switching sessions', async () => {
  let reject!: () => void
  const sendMessage = vi.fn(
    () =>
      new Promise((resolve) => {
        reject = () =>
          resolve({ success: false, error: { code: 'UNATTENDED', message: 'confirm' } })
      }),
  )
  Object.assign(window.cclinkStudio.codexHostWorkspace, { sendMessage })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  try {
    await show(ref)
    const store = useCodexHostSessionStore.getState
    await act(async () => {
      store().select(ref, 'a')
      store().updateDraft('a', (d) => ({ ...d, text: 'first' }))
    })
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!.click(),
    )
    expect(sendMessage).toHaveBeenCalledTimes(1)
    await act(async () => store().select(ref, 'b'))
    await act(async () => reject())
    expect(confirm).not.toHaveBeenCalled()
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(store().drafts.a?.text).toBe('first')
  } finally {
    confirm.mockRestore()
  }
})

it('keeps the last edited CodexHost queue item paused until explicit resume', async () => {
  const sendMessage = vi.fn(async () => ok(null))
  Object.assign(window.cclinkStudio.codexHostWorkspace, { sendMessage })
  await show(ref)
  const store = useCodexHostSessionStore.getState
  await act(async () => {
    store().select(ref, 'queue')
    store().updateOutbox('queue', () => ({
      items: [{ id: 'item', content: 'edit this', pendingImages: [] }],
      pauseReason: 'paused',
    }))
  })
  const edit = Array.from(
    host.querySelectorAll<HTMLButtonElement>('.agent-message-queue button'),
  ).find((button) => button.textContent === '编辑')!
  await act(async () => edit.click())
  expect(host.querySelector('textarea')?.value).toBe('edit this')
  expect(host.querySelector('.agent-composer-queue-hint')?.textContent).toContain('加入队列后')
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!.click(),
  )
  expect(sendMessage).not.toHaveBeenCalled()
  expect(store().outboxes.queue?.items[0]?.content).toBe('edit this')
  const resume = host.querySelector<HTMLButtonElement>('.agent-message-queue-heading button')!
  expect(resume.textContent).toBe('继续队列')
  await act(async () => {
    const entry = store().workspaces[key]!
    useCodexHostSessionStore.setState({
      workspaces: {
        [key]: { ...entry, data: { ...entry.data!, sessions: [store().views.queue!.session] } },
      },
    })
  })
  await act(async () => resume.click())
  expect(sendMessage).toHaveBeenCalledTimes(1)
  expect(sendMessage).toHaveBeenCalledWith({ sessionId: 'queue', text: 'edit this' })
  expect(store().outboxes.queue).toBeUndefined()
})

it.each(['codexhost', 'cclink'] as const)(
  'keeps a paused queue paused when offline and permits editing the draft on %s',
  async (transport) => {
    const workspace = { ...ref, transport }
    const item = { id: 'pending', content: 'offline edit', pendingImages: [] }
    const box = { items: [item], pauseReason: '已手动暂停队列' }
    const cclinkKey = remoteAgentComposerKey(workspace, 's')
    if (transport === 'cclink') {
      useCclinkStore.setState({
        activeSessionsRef: workspace,
        selectedSessionId: 's',
        sessions: [
          {
            id: 's',
            name: 's',
            serverId: workspace.endpointId,
            workspaceId: workspace.workspaceId,
            workspacePath: workspace.path,
            status: 'idle',
            createdAt: 1,
            updatedAt: 1,
            contextUsage: 0,
            messageCount: 0,
          },
        ],
        remoteMessageQueues: {
          [cclinkKey]: {
            ...box,
            ref: workspace,
            sessionId: 's',
            dispatchId: null,
            awaitingCompletion: false,
          },
        },
      })
    }
    await show(workspace)
    await act(async () => {
      if (transport === 'codexhost') {
        const store = useCodexHostSessionStore.getState()
        store.select(workspace, 's')
        store.updateOutbox('s', () => box)
        useCodexHostSessionStore.setState({ links: { [workspace.endpointId]: 'offline' } })
      } else useCclinkStore.setState({ realtime: { state: 'offline' } })
    })
    const resume = host.querySelector<HTMLButtonElement>('.agent-message-queue-heading button')!
    expect(resume.disabled).toBe(true)
    expect(resume.title).toMatch(/离线|连接/)
    await act(async () => resume.click())
    const paused =
      transport === 'cclink'
        ? useCclinkStore.getState().remoteMessageQueues[cclinkKey]
        : useCodexHostSessionStore.getState().outboxes.s
    expect(paused?.pauseReason).toBe(box.pauseReason)
    const edit = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.agent-message-queue button'),
    ).find((button) => button.textContent === '编辑')!
    await act(async () => edit.click())
    expect(document.activeElement).toBe(host.querySelector('textarea'))
    expect(host.querySelector('textarea')?.value).toBe(item.content)
  },
)

it.each(['stop', 'tool', 'file'] as const)(
  'locks %s in both CCLink windows and unlocks after failure',
  async (action) => {
    const workspace = { ...ref, transport: 'cclink' as const }
    const session = {
      id: 'a',
      name: 'a',
      serverId: workspace.endpointId,
      workspaceId: workspace.workspaceId,
      workspacePath: workspace.path,
      status: 'active' as const,
      createdAt: 1,
      updatedAt: 1,
      contextUsage: 0,
      messageCount: 1,
    }
    const messages = [
      {
        type: 'agentTool' as const,
        id: 'm',
        timestamp: 1,
        tool: {
          id: 'tool',
          name: 'edit',
          requestId: 'request',
          state: 'pending' as const,
          requiresApproval: true,
        },
      },
    ]
    let finish!: () => void
    const request = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ success: false, error: '提交失败' })
        }),
    )
    Object.assign(window.cclinkStudio, {
      cclink: {
        listMessages: async () => messages,
        stopAgentRun: request,
        resolveToolApproval: request,
        respondPermission: request,
      },
    })
    useCclinkStore.setState({
      session: { loggedIn: true, user: null },
      activeSessionsRef: workspace,
      selectedSessionId: 'a',
      sessions: [session],
      messages: { a: messages },
      pendingPermissions: [
        { serverId: workspace.endpointId, requestId: 'file', path: '/test', operation: 'read' },
      ],
    })
    await act(async () => {
      useWorkspaceStore.getState().commitActiveWorkspace(workspace)
      root.render(
        <>
          <AgentPanel variant="side" />
          <RemoteAgentController
            workspaceRef={workspace}
            workspaceGeneration={useWorkspaceStore.getState().generation}
            variant="center"
            sessionId="a"
          />
        </>,
      )
    })
    const buttons = () =>
      Array.from(
        host.querySelectorAll<HTMLButtonElement>(
          action === 'stop' ? '[data-agent-action="stop"]' : '.confirmation-actions button',
        ),
      ).filter(
        (b) =>
          action === 'stop' ||
          b
            .closest('.tool-confirmation-card')!
            .textContent!.includes(action === 'tool' ? 'edit' : '/test'),
      )
    expect(buttons()).toHaveLength(action === 'stop' ? 2 : 4)
    await act(async () => buttons()[0].click())
    expect(request).toHaveBeenCalledTimes(1)
    expect(buttons().every((b) => b.disabled)).toBe(true)
    await act(async () => buttons().at(-1)!.click())
    expect(request).toHaveBeenCalledTimes(1)
    await act(async () => finish())
    expect(buttons().every((b) => !b.disabled)).toBe(true)
  },
)
