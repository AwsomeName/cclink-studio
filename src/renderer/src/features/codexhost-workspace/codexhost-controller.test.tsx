// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { AgentPanelViewModel } from '../../components/agent-panel/agent-panel-view'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import { useSettingsStore } from '../../stores/settings-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { CodexHostAgentPanel } from './CodexHostAgentPanel'
import { CodexHostSessionsList } from './codexhost-session-list'
import { useCodexHostSessionStore } from './codexhost-session-store'

let model: AgentPanelViewModel
vi.mock('../../components/agent-panel/agent-panel-view', () => ({
  AgentPanelView: (props: { model: AgentPanelViewModel }) => {
    model = props.model
    // Like the real toolbar: the menu unmounts when it closes, and reopens on its first page.
    const [opened, reopen] = React.useState(0)
    return (
      <div data-slot-menu key={opened}>
        {props.model.composer.toolbar.runtime.renderMenu?.(() => reopen((n) => n + 1))}
      </div>
    )
  },
}))
vi.mock('./codexhost-session-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./codexhost-session-store')>()),
  startCodexHostSessionSync: vi.fn(),
}))
it('routes the selected AI, machine consent, follow-up, stop and session switching through CodexHost', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const ref: RemoteWorkspaceRef = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'mac',
    workspaceId: '/w',
    path: '/w',
  }
  const session = {
    id: 's',
    machineId: 'mac',
    workspacePath: '/w',
    harness: 'cursor-cli',
    harnessName: 'Cursor CLI',
    title: 'hello',
    origin: 'studio',
    createdAt: 1,
    updatedAt: 1,
  }
  let enabled = false
  let created = false
  let completed = false
  let running = false
  const ok = (value: unknown) => ({ success: true, value })
  const userRows = () =>
    model.timeline.flatMap((item) =>
      item.kind === 'message' && item.message.role === 'user' ? [item.message] : [],
    )
  let failProbe: (() => void) | undefined
  let firstProbe = true
  const api = {
    listSessions: vi.fn(async ({ probeHarnesses }: { probeHarnesses?: boolean | 'refresh' }) => {
      if (probeHarnesses && firstProbe) {
        firstProbe = false
        return new Promise((resolve) => {
          failProbe = () => resolve({ success: false, error: { message: '读取失败' } })
        })
      }
      return ok({
        machineName: 'Mac',
        chatEnabled: enabled,
        link: 'online',
        sessions: created ? [session] : [],
        harnesses: [
          { id: 'codex', name: 'Codex', ready: true, verified: true },
          { id: 'cursor-cli', name: 'Cursor CLI', ready: true, verified: false },
        ],
      })
    }),
    setChatEnabled: vi.fn(async () => {
      enabled = true
      return ok(null)
    }),
    createSession: vi.fn(async () => {
      created = true
      return ok(session)
    }),
    readSession: vi.fn(async () =>
      ok({
        session,
        turns: completed ? [{ id: 'turn', state: 'completed', items: [] }] : [],
        interactions: [],
        epoch: 'epoch',
        activeTurnId: running ? (completed ? 'second' : 'turn') : undefined,
      }),
    ),
    sendMessage: vi.fn(async () => {
      running = !completed
      return ok({ turnId: completed ? 'second' : 'turn' })
    }),
    interrupt: vi.fn(async () => {
      running = false
      return ok(null)
    }),
  }
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: { codexHostWorkspace: api },
  })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  const host = document.createElement('div')
  const root = createRoot(host)
  const previousWorkspace = useWorkspaceStore.getState()
  useWorkspaceStore.getState().commitActiveWorkspace(ref)
  try {
    await act(async () => root.render(<CodexHostAgentPanel workspaceRef={ref} />))
    expect(model.runtime).toBe('remote')
    expect(model.notices.map((n) => n.id)).toContain('gate')
    const toolbar = () => {
      const bar = model.composer.toolbar.runtime
      return bar
    }
    const slots = () => host.querySelector<HTMLElement>('[data-slot-menu]')!
    const slot = (id: string) =>
      slots().querySelector<HTMLButtonElement>('[data-runtime-option="' + id + '"]')
    const press = (name: string) =>
      act(async () =>
        Array.from(slots().querySelectorAll('button'))
          .find((b) => (b.getAttribute('aria-label') ?? b.textContent)?.startsWith(name))!
          .click(),
      )
    const refreshSlots = () => press('刷新远端 AI 状态')
    expect(slot('codex')!.disabled).toBe(false)
    expect(slot('claude-code')!.textContent).toContain('检查中')
    expect(slots().textContent).toContain('正在读取其他 AI…')
    await act(async () => model.composer.onChange('hello'))
    expect(model.composer.canSubmit).toBe(true)
    const loaded = useCodexHostSessionStore.getState().workspaces
    await act(async () => useCodexHostSessionStore.setState({ workspaces: {} }))
    expect(model.composer.canSubmit).toBe(false)
    await act(async () => useCodexHostSessionStore.setState({ workspaces: loaded }))
    expect(model.composer.canSubmit).toBe(true)
    expect(api.listSessions).toHaveBeenCalledWith({ ref, probeHarnesses: true })
    await act(async () => failProbe!())
    expect(slots().textContent).toContain('读取失败')
    expect(model.composer.canSubmit).toBe(true)
    await refreshSlots()
    expect(api.listSessions).toHaveBeenCalledWith({ ref, probeHarnesses: 'refresh' })
    await act(async () => slot('cursor-cli')!.click())
    expect(slots().textContent).toContain('可能卡在等待审批')
    expect(toolbar().label).toBe('Codex')
    await press('继续使用')
    expect(confirm).not.toHaveBeenCalled()
    expect(toolbar().label).toBe('Cursor CLI')
    await act(async () => model.composer.onChange('hello'))
    api.listSessions.mockResolvedValueOnce(
      ok({
        machineName: 'Mac',
        chatEnabled: enabled,
        link: 'online',
        sessions: [],
        harnesses: [],
      }),
    )
    await refreshSlots()
    expect(model.composer.canSubmit).toBe(false)
    expect(slot('cursor-cli')!.getAttribute('aria-current')).toBe('true')
    expect(slot('cursor-cli')!.disabled).toBe(true)
    await refreshSlots()
    expect(slot('cursor-cli')!.getAttribute('aria-current')).toBe('true')
    await act(async () => model.composer.onSubmit())
    expect(host.querySelector('[role=dialog]')).toBeTruthy()
    expect(api.createSession).not.toHaveBeenCalled()
    let create!: () => void
    api.createSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          create = () => {
            created = true
            resolve(ok({ ...session, turnId: 'first' }))
          }
        }),
    )
    await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.chs-dialog-actions button:last-child')!.click(),
    )
    expect(api.setChatEnabled).toHaveBeenCalledWith({ machineId: 'mac', enabled: true })
    expect(api.createSession).toHaveBeenCalledWith({ ref, harness: 'cursor-cli', text: 'hello' })
    expect(model.composer.value).toBe('')
    expect(userRows().map((row) => row.rawText)).toEqual(['hello'])
    await act(async () => create())
    expect(userRows().map((row) => row.rawText)).toEqual(['hello'])
    expect(toolbar().label).toBe('Cursor CLI')
    expect(model.header).not.toHaveProperty('device')
    expect(model.header.status.detail).not.toContain('Mac')
    expect(slot('cursor-cli')!.textContent).toContain('当前')
    expect(slot('codex')!.disabled).toBe(true)
    expect(slots().textContent).toContain('不支持交接')
    expect(api.listSessions).toHaveBeenCalledWith({
      ref,
      probeHarnesses: true,
      handoffSessionId: 's',
    })
    await refreshSlots()
    expect(api.listSessions).toHaveBeenCalledWith({
      ref,
      probeHarnesses: 'refresh',
      handoffSessionId: 's',
    })
    await act(async () => model.composer.onChange('continue'))
    await act(async () => useCodexHostSessionStore.setState({ links: { mac: 'checking' } }))
    expect(model.header.status).toMatchObject({ tone: 'connecting', label: '检查连接中' })
    expect(model.composer.canSubmit).toBe(false)
    await act(async () => model.composer.onSubmit())
    expect(api.sendMessage).not.toHaveBeenCalled()
    await act(async () => useCodexHostSessionStore.setState({ links: { mac: 'online' } }))
    expect(model.header.status.label).toBe('已连接')
    expect(model.composer.value).toBe('continue')
    // Hold the write and the read independently. A stale read must not erase the row.
    let accept!: () => void
    let refresh!: () => void
    const turn = (id: string) => ({
      id,
      state: 'completed',
      items: [{ kind: 'user', id: 'reused', text: 'hello' }],
    })
    const snapshot = (...ids: string[]) =>
      ok({
        session,
        turns: ids.map(turn),
        interactions: [],
        epoch: 'epoch',
      })
    api.readSession.mockResolvedValueOnce(snapshot('first') as never)
    await act(async () => useCodexHostSessionStore.getState().loadSession('s'))
    api.sendMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = () => resolve(ok({ turnId: 'second' }))
        }),
    )
    api.readSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refresh = () => resolve(snapshot('first') as never)
        }),
    )
    await act(async () => model.composer.onChange('hello'))
    await act(async () => model.composer.onSubmit())
    expect(model.composer.value).toBe('')
    expect(userRows().map((row) => row.rawText)).toEqual(['hello', 'hello'])
    expect(userRows()[1].content[0]).toMatchObject({ text: '发送中 · hello' })
    await act(async () => model.composer.onChange('hello'))
    await act(async () => model.composer.onSubmit())
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    await act(async () => accept())
    expect(model.composer.value).toBe('hello')
    expect(userRows()[1].content[0]).toMatchObject({ text: '已接收，正在同步 · hello' })
    await act(async () => refresh())
    expect(userRows()).toHaveLength(2)
    api.readSession.mockResolvedValueOnce(snapshot('first', 'second') as never)
    await act(async () => useCodexHostSessionStore.getState().loadSession('s'))
    expect(userRows()).toHaveLength(2)
    expect(userRows()[1].content[0]).toMatchObject({ text: 'hello' })

    // A pushed snapshot can win the race with the write receipt.
    api.sendMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = () => resolve(ok({ turnId: 'third' }))
        }),
    )
    await act(async () => model.composer.onSubmit())
    api.readSession
      .mockResolvedValueOnce(snapshot('first', 'second', 'third') as never)
      .mockResolvedValueOnce(snapshot('first', 'second', 'third') as never)
    await act(async () => useCodexHostSessionStore.getState().loadSession('s'))
    expect(userRows()).toHaveLength(3)
    await act(async () => accept())
    expect(userRows()).toHaveLength(3)
    expect(userRows()[2].content[0]).toMatchObject({ text: 'hello' })
    api.sendMessage.mockClear()
    await act(async () => model.composer.onChange('continue'))
    // An earlier submission may still be pending in main after the renderer reopens.
    api.sendMessage.mockResolvedValueOnce({
      success: false,
      error: { code: 'DELIVERY_UNKNOWN', message: 'previous' },
    } as never)
    api.readSession.mockResolvedValueOnce(
      ok({
        session,
        turns: [],
        interactions: [],
        epoch: 'epoch',
        delivery: { state: 'unknown', messageId: 'previous' },
      }) as never,
    )
    await act(async () => model.composer.onSubmit())
    expect(model.composer.value).toBe('continue')
    expect(model.composer.canSubmit).toBe(false)
    const store = useCodexHostSessionStore.getState()
    expect(store.held.s?.submitted).toBeUndefined()
    const resolveDelivery = vi.fn().mockResolvedValue({ success: true })
    Object.assign(api, { resolveDelivery })
    await act(async () => store.resolveHeld('s', store.held.s!, true))
    expect(resolveDelivery).toHaveBeenCalledWith({ sessionId: 's', messageId: 'previous' })
    expect(model.composer.value).toBe('continue')
    expect(model.composer.canSubmit).toBe(true)
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    api.sendMessage.mockClear()
    api.sendMessage.mockResolvedValueOnce({
      success: false,
      error: { code: 'DELIVERY_UNKNOWN', message: 'lost', pendingMessageId: 'receipt' },
    } as never)
    await act(async () => model.composer.onSubmit())
    expect(model.header.status.label).toBe('待核对')
    await act(async () => model.composer.onChange('later draft'))
    expect(model.composer.canSubmit).toBe(false)
    await act(async () => model.composer.onSubmit())
    api.readSession.mockResolvedValueOnce(
      ok({
        session,
        turns: [],
        interactions: [],
        epoch: 'epoch',
        delivery: { state: 'accepted', messageId: 'receipt' },
      }) as never,
    )
    await act(async () => useCodexHostSessionStore.getState().loadSession('s', true))
    expect(model.composer.value).toBe('later draft')
    expect(model.composer.canSubmit).toBe(true)
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    api.sendMessage.mockClear()
    await act(async () => model.composer.onChange('continue'))
    await act(async () => model.composer.onSubmit())
    expect(api.sendMessage).toHaveBeenCalledWith({ sessionId: 's', text: 'continue' })
    expect(model.composer.submitting).toBe(true)
    expect(model.composer.submitLabel).toBe('加入队列')
    for (const message of ['next', 'later']) {
      await act(async () => model.composer.onChange(message))
      expect(model.composer.canSubmit).toBe(true)
      await act(async () => model.composer.onSubmit())
    }
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    expect(model.composer.queue?.items).toHaveLength(2)
    running = false
    completed = true
    await act(async () => useCodexHostSessionStore.getState().loadSession('s'))
    expect(api.sendMessage).toHaveBeenLastCalledWith({ sessionId: 's', text: 'next' })
    expect(model.composer.queue?.items).toHaveLength(1)
    // The first refresh after dispatch still showed the previous completed turn.
    await act(async () => useCodexHostSessionStore.getState().loadSession('s'))
    expect(api.sendMessage).toHaveBeenCalledTimes(2)
    running = true
    await act(async () => useCodexHostSessionStore.getState().loadSession('s'))
    await act(async () => model.composer.onStop?.())
    expect(model.composer.queue?.pauseReason).toBeTruthy()
    expect(api.sendMessage).toHaveBeenCalledTimes(2)
    await act(async () => model.composer.queue?.onRemove(model.composer.queue.items[0]!.id))
    expect(api.interrupt).toHaveBeenCalledWith({
      sessionId: 's',
      turnId: 'second',
      epoch: 'epoch',
      ref,
    })
    for (const link of ['offline', 'reconnecting', 'auth-failed'] as const) {
      await act(async () => useCodexHostSessionStore.setState({ links: { mac: link } }))
      expect(model.composer.canSubmit).toBe(false)
      expect(
        model.notices.some((n) => n.id === (link === 'auth-failed' ? 'auth' : 'offline')),
      ).toBe(true)
    }
    await act(async () => model.composer.onChange('unsent'))
    await act(async () => useCodexHostSessionStore.getState().select(ref, null))
    expect(model.header.title).toBe('新会话')
    expect(model.composer.value).toBe('')
    await act(async () => useCodexHostSessionStore.getState().select(ref, 's'))
    expect(model.composer.value).toBe('unsent')
  } finally {
    await act(async () => root.unmount())
    useWorkspaceStore.setState(previousWorkspace, true)
    confirm.mockRestore()
    Reflect.deleteProperty(window, 'cclinkStudio')
    vi.unstubAllGlobals()
  }
})

it('lists sessions like a local project: status, archive, rename and opening one', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const ref: RemoteWorkspaceRef = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'mac-list',
    workspaceId: '/list',
    path: '/list',
  }
  const key = workspaceRefKey(ref)!
  const session = {
    id: 's-list',
    machineId: 'mac-list',
    harness: 'codex',
    title: 'earlier',
    origin: 'studio',
  }
  const base = {
    machineId: 'mac-list',
    workspacePath: ref.path,
    harness: 'codex',
    createdAt: 1,
    updatedAt: 1,
  }
  const other = { ...base, id: 's-other', title: 'other' }
  const archived = { ...base, id: 's-old', title: 'old', archivedAt: 5 }
  const ok = (value: unknown) => ({ success: true, value })
  const updateSession = vi.fn(async (input: { sessionId: string; archived?: boolean }) =>
    ok({
      ...(input.sessionId === 's-old' ? archived : { ...base, ...session }),
      archivedAt: input.archived ? 9 : undefined,
    }),
  )
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      codexHostWorkspace: {
        listSessions: vi.fn(async () =>
          ok({
            machineName: 'Mac',
            chatEnabled: true,
            link: 'online',
            sessions: [{ ...base, ...session }, other, archived],
          }),
        ),
        readSession: vi.fn(async ({ sessionId }: { sessionId: string }) =>
          ok({
            session: { ...base, id: sessionId },
            turns:
              sessionId === 's-other'
                ? [
                    {
                      id: 't',
                      state: 'running',
                      items: [{ kind: 'user', id: 'u', text: 'hi  there' }],
                    },
                  ]
                : [],
            interactions: [],
          }),
        ),
        updateSession,
      },
    },
  })
  const workspace = useWorkspaceStore.getState()
  const ui = useUIStore.getState()
  const host = document.createElement('div')
  const root = createRoot(host)
  const selected = () => useCodexHostSessionStore.getState().workspaces[key]?.selectedSessionId
  try {
    useWorkspaceStore.setState({ activeWorkspaceRef: ref })
    await act(async () => root.render(<CodexHostSessionsList workspaceRef={ref} />))
    expect(selected()).toBe('s-list')
    const row = (id: string) =>
      host.querySelector<HTMLButtonElement>('[data-conversation-id="' + id + '"]')
    expect(row('s-old')).toBeNull()
    // The list reads the other session's state by itself, without opening it.
    expect(row('s-other')!.querySelector('.session-sidebar-row-preview')!.textContent).toBe(
      '运行中 · hi there',
    )
    expect(row('s-other')!.querySelector('.session-sidebar-row-meta')!.textContent).toBe('Codex')
    expect(
      row('s-other')!.parentElement!.querySelector<HTMLButtonElement>('[aria-label="归档会话"]')!
        .disabled,
    ).toBe(true)

    useUIStore.setState({ agentContentMode: 'list' })
    await act(async () => row('s-other')!.click())
    expect(selected()).toBe('s-other')
    expect(useUIStore.getState().agentContentMode).toBe('chat')

    await act(async () => row('s-list')!.click())
    await act(async () =>
      row('s-list')!
        .parentElement!.querySelector<HTMLButtonElement>('[aria-label="归档会话"]')!
        .click(),
    )
    expect(updateSession).toHaveBeenCalledWith({ sessionId: 's-list', archived: true })
    expect(row('s-list')).toBeNull()
    expect(selected()).toBe('s-other')

    await act(async () =>
      useUIStore.setState({ agentContentMode: 'list', agentArchivedOnly: true }),
    )
    await act(async () => row('s-old')!.click())
    expect(updateSession).toHaveBeenCalledWith({ sessionId: 's-old', archived: false })
    expect(selected()).toBe('s-old')
    expect(useUIStore.getState().agentContentMode).toBe('chat')
  } finally {
    await act(async () => root.unmount())
    useWorkspaceStore.setState(workspace, true)
    useUIStore.setState(ui, true)
    Reflect.deleteProperty(window, 'cclinkStudio')
    vi.unstubAllGlobals()
  }
})

it('continues another client’s session: older pages, permission, and a turn already running', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const ref: RemoteWorkspaceRef = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'mac-b',
    workspaceId: '/b',
    path: '/b',
  }
  const key = workspaceRefKey(ref)!
  const item = (id: string, updatedAt: number) => ({
    id,
    machineId: 'mac-b',
    workspacePath: '/b',
    harness: 'codex',
    title: id,
    origin: 'codex-desktop',
    createdAt: 1,
    updatedAt,
  })
  const ok = (value: unknown) => ({ success: true, value })
  let more = false
  let state = 'completed'
  let turnId = 't'
  let epoch = 'e'
  let failRead = false
  const listSessions = vi.fn(async (input: { more?: boolean }) => {
    more ||= input.more === true
    return ok({
      machineName: 'B',
      chatEnabled: true,
      link: 'online',
      cached: !more,
      hasMore: !more,
      sessions: [item('desk', 9), ...(more ? [item('older', 2)] : [])],
    })
  })
  const refuse = (code: string) => ({ success: false, error: { code, message: code } })
  const sendMessage = vi.fn(async (input: { allowUnattended?: boolean }) =>
    input.allowUnattended ? ok({ turnId: 'follow-up' }) : refuse('UNATTENDED'),
  )
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      codexHostWorkspace: {
        listSessions,
        sendMessage,
        readSession: vi.fn(async ({ sessionId }: { sessionId: string }) =>
          failRead
            ? refuse('FAILED')
            : ok({
                session: item(sessionId, 9),
                epoch,
                turns: [{ id: turnId, state, items: [] }],
                interactions: [],
                ...(state === 'running' ? { activeTurnId: turnId } : {}),
              }),
        ),
      },
    },
  })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const host = document.createElement('div')
  const root = createRoot(host)
  const previousWorkspace = useWorkspaceStore.getState()
  useWorkspaceStore.getState().commitActiveWorkspace(ref)
  try {
    await act(async () =>
      root.render(
        <>
          <CodexHostSessionsList workspaceRef={ref} />
          <CodexHostAgentPanel workspaceRef={ref} />
        </>,
      ),
    )
    expect(useCodexHostSessionStore.getState().workspaces[key]?.selectedSessionId).toBeNull()
    expect(host.textContent).toContain('来自 Codex Desktop')
    expect(host.textContent).toContain('上次同步')
    await act(async () => host.querySelector<HTMLButtonElement>('.codexhost-load-more')!.click())
    expect(host.querySelector('[data-conversation-id="older"]')).not.toBeNull()
    expect(host.querySelector('.codexhost-load-more')).toBeNull()

    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-conversation-id="desk"]')!.click(),
    )
    await act(async () => model.composer.onChange('go on'))
    // Declined: nothing is sent and the words stay.
    await act(async () => void (await model.composer.onSubmit()))
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(model.composer.value).toBe('go on')
    confirm.mockReturnValue(true)
    await act(async () => void (await model.composer.onSubmit()))
    expect(sendMessage).toHaveBeenLastCalledWith({
      sessionId: 'desk',
      text: 'go on',
      allowUnattended: true,
    })
    expect(model.composer.value).toBe('')

    // The competing turn has already finished by the BUSY re-read. No further event is due.
    sendMessage
      .mockClear()
      .mockImplementationOnce(async () => {
        turnId = 'competing'
        return refuse('BUSY')
      })
      .mockResolvedValueOnce(ok({ turnId: 'sent' }))
    await act(async () => model.composer.onChange('already done'))
    await act(async () => void (await model.composer.onSubmit()))
    expect(sendMessage).toHaveBeenCalledTimes(2)
    expect(sendMessage).toHaveBeenLastCalledWith({ sessionId: 'desk', text: 'already done' })
    expect(useCodexHostSessionStore.getState().outboxes.desk).toBeUndefined()

    // A cached completion, changed epoch or failed read cannot authorize a retry.
    for (const outcome of ['stale', 'epoch', 'read-error', 'interrupted', 'failed', 'paused']) {
      sendMessage.mockClear().mockImplementationOnce(async () => {
        if (outcome !== 'stale') turnId = outcome
        if (outcome === 'epoch') epoch = 'new'
        if (outcome === 'read-error') failRead = true
        if (outcome === 'interrupted' || outcome === 'failed') state = outcome
        return refuse('BUSY')
      })
      await act(async () => model.composer.onChange(outcome))
      const unsubscribe = useCodexHostSessionStore.subscribe((next, prior) => {
        if (outcome === 'paused' && next.outboxes.desk && !prior.outboxes.desk)
          queueMicrotask(() =>
            next.updateOutbox('desk', (box) => ({ ...box, pauseReason: 'paused' })),
          )
      })
      try {
        await act(async () => void (await model.composer.onSubmit()))
      } finally {
        unsubscribe()
      }
      const box = useCodexHostSessionStore.getState().outboxes.desk
      expect(sendMessage).toHaveBeenCalledTimes(1)
      expect(box.items.map((row) => row.content)).toEqual([outcome])
      if (outcome === 'stale' || outcome === 'read-error') {
        expect(box.pauseReason).toBeUndefined()
        expect(model.composer.queue?.waitReason).toContain('自动继续')
      } else expect(box.pauseReason).toBeTruthy()
      if (outcome === 'paused') expect(box.pauseReason).toBe('paused')
      failRead = false
      state = 'completed'
      await act(async () => {
        const store = useCodexHostSessionStore.getState()
        store.changeQueuedMessage('desk', box.items[0].id, 'remove')
        await store.loadSession('desk', true)
      })
    }

    vi.useFakeTimers()
    try {
      sendMessage
        .mockClear()
        .mockResolvedValueOnce(refuse('BUSY'))
        .mockResolvedValueOnce(ok({ turnId: 'retry' }))
      await act(async () => model.composer.onChange('same turn'))
      await act(async () => void (await model.composer.onSubmit()))
      await act(async () => void (await vi.advanceTimersByTimeAsync(4999)))
      expect(sendMessage).toHaveBeenCalledTimes(1)
      await act(async () => void (await vi.advanceTimersByTimeAsync(1)))
      expect(sendMessage).toHaveBeenCalledTimes(2)
      expect(sendMessage).toHaveBeenLastCalledWith({ sessionId: 'desk', text: 'same turn' })
      expect(useCodexHostSessionStore.getState().outboxes.desk).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }

    // Another client started a turn a moment ago: the message waits for it.
    sendMessage.mockImplementationOnce(async () => {
      turnId = 'active'
      state = 'running'
      return refuse('BUSY')
    })
    await act(async () => model.composer.onChange('next'))
    await act(async () => void (await model.composer.onSubmit()))
    expect(model.composer.queue?.items.map((entry) => entry.content)).toEqual(['next'])
    expect(model.composer.value).toBe('')
  } finally {
    await act(async () => root.unmount())
    useWorkspaceStore.setState(previousWorkspace, true)
    confirm.mockRestore()
    Reflect.deleteProperty(window, 'cclinkStudio')
    vi.unstubAllGlobals()
  }
})

it('hands a session over from inside the slot menu, reserves while running, and rechecks the turn', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const ref: RemoteWorkspaceRef = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'mac-c',
    workspaceId: '/c',
    path: '/c',
  }
  const session = {
    id: 'c1',
    machineId: 'mac-c',
    workspacePath: '/c',
    harness: 'codex',
    title: 'work',
    origin: 'studio',
    createdAt: 1,
    updatedAt: 1,
  }
  const ok = (value: unknown) => ({ success: true, value })
  let turns = [{ id: 't1', state: 'completed', items: [] }]
  let activeTurnId: string | undefined
  const handoff = vi.fn(async () => ({
    success: false,
    error: { code: 'FAILED', message: '拒绝' },
  }))
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      codexHostWorkspace: {
        handoff,
        listSessions: vi.fn(async () =>
          ok({
            machineName: 'C',
            chatEnabled: true,
            canHandoff: true,
            link: 'online',
            sessions: [session],
            harnesses: [
              { id: 'codex', name: 'Codex', ready: true, verified: true },
              { id: 'claude-code', name: 'Claude Code', ready: true, verified: true },
              { id: 'cursor-cli', name: 'Cursor CLI', ready: true, verified: false },
            ],
          }),
        ),
        readSession: vi.fn(async () =>
          ok({ session, turns, interactions: [], epoch: 'e', link: 'online', activeTurnId }),
        ),
      },
    },
  })
  const host = document.createElement('div')
  const root = createRoot(host)
  const previousWorkspace = useWorkspaceStore.getState()
  useWorkspaceStore.getState().commitActiveWorkspace(ref)
  const store = useCodexHostSessionStore
  const button = (name: string) =>
    Array.from(host.querySelectorAll<HTMLButtonElement>('[data-slot-menu] button')).find(
      (b) => b.textContent === name,
    )!
  const pickClaude = () =>
    act(async () =>
      host.querySelector<HTMLButtonElement>('[data-runtime-option="claude-code"]')!.click(),
    )
  const reload = () => act(async () => void (await store.getState().loadSession('c1', true)))
  const input = { ref, sessionId: 'c1', epoch: 'e', target: 'claude-code' }
  try {
    await act(async () => root.render(<CodexHostAgentPanel workspaceRef={ref} />))
    await act(async () => store.getState().select(ref, 'c1'))
    await reload()

    await pickClaude()
    expect(host.querySelector('.chs-dialog')).toBeNull()
    expect(host.textContent).toContain('Codex → Claude Code')
    expect(handoff).not.toHaveBeenCalled()
    await act(async () => button('确认切换').click())
    expect(handoff).toHaveBeenLastCalledWith({ ...input, turnId: 't1', completedTurnId: 't1' })
    expect(host.textContent).toContain('会话内可交接')

    // An interrupted turn needs an explicit yes before falling back to the earlier one.
    turns = [...turns, { id: 't2', state: 'interrupted', items: [] }]
    await reload()
    await pickClaude()
    expect(button('确认切换').disabled).toBe(true)
    await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
    await act(async () => button('确认切换').click())
    expect(handoff).toHaveBeenLastCalledWith({ ...input, turnId: 't2', completedTurnId: 't1' })
    expect(handoff).toHaveBeenCalledTimes(2)

    // The turn moved on while the page was open: nothing is handed over.
    await pickClaude()
    turns = [...turns, { id: 't3', state: 'running', items: [] }]
    activeTurnId = 't3'
    await reload()
    expect(button('确认切换')).toBeUndefined()
    expect(host.textContent).toContain('会话已开始新一轮')
    await act(async () => button('重新核对').click())
    expect(handoff).toHaveBeenCalledTimes(2)
    expect(store.getState().handoffs['c1']).toBeUndefined()
    await act(async () => button('确认预约').click())
    expect(store.getState().handoffs['c1']).toMatchObject({
      phase: 'reserved',
      input: { turnId: 't3', completedTurnId: 't3' },
    })
    expect(handoff).toHaveBeenCalledTimes(2)
    await act(async () => button('取消已预约交接').click())
    expect(store.getState().handoffs['c1']).toBeUndefined()

    // Refreshing the same Host never shows it as unable to hand over, but blocks picking.
    const api = window.cclinkStudio.codexHostWorkspace
    const answer = vi.mocked(api.listSessions).getMockImplementation()!
    let finish!: () => void
    vi.mocked(api.listSessions).mockImplementationOnce(
      (input) => new Promise((resolve) => (finish = () => resolve(answer(input)))),
    )
    const claude = () =>
      host.querySelector<HTMLButtonElement>('[data-runtime-option="claude-code"]')!
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="刷新远端 AI 状态"]')!.click(),
    )
    expect(claude().disabled).toBe(true)
    expect(claude().textContent).toContain('已验证')
    expect(host.textContent).not.toContain('不支持交接')
    await act(async () => finish())
    expect(claude().disabled).toBe(false)

    // A "no" given while the link was only being checked is asked again once, when it is back.
    await act(async () => store.setState({ links: { 'mac-c': 'offline' } }))
    const unsure = async (input: Parameters<typeof answer>[0]) => {
      const reply = await answer(input)
      return reply.success ? { ...reply, value: { ...reply.value, canHandoff: false } } : reply
    }
    vi.mocked(api.listSessions).mockImplementationOnce(unsure)
    await act(async () => store.setState({ links: { 'mac-c': 'checking' } }))
    expect(claude().disabled).toBe(true)
    await act(async () => store.setState({ links: { 'mac-c': 'online' } }))
    expect(claude().disabled).toBe(false)
    // A Host that really cannot is not asked over and over.
    vi.mocked(api.listSessions).mockImplementation(unsure)
    const calls = vi.mocked(api.listSessions).mock.calls.length
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="刷新远端 AI 状态"]')!.click(),
    )
    expect(vi.mocked(api.listSessions).mock.calls.length).toBe(calls + 1)
    expect(host.textContent).toContain('不支持交接')
  } finally {
    await act(async () => root.unmount())
    useWorkspaceStore.setState(previousWorkspace, true)
    Reflect.deleteProperty(window, 'cclinkStudio')
    vi.unstubAllGlobals()
  }
})

it.each(['permission', 'mount', 'draft', 'model'])(
  'rechecks %s before dispatch after enabling chat',
  async (change) => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const ref: RemoteWorkspaceRef = {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'wait',
      workspaceId: '/wait',
      path: '/wait',
    }
    const store = useCodexHostSessionStore
    const previous = store.getState()
    const workspace = useWorkspaceStore.getState()
    const settings = useSettingsStore.getState().settings
    const key = workspaceRefKey(ref)!
    const draftKey = 'new:' + key
    const createSession = vi.fn()
    let enabled = false
    const setChatEnabled = vi.fn(async () => {
      enabled = true
      if (change === 'permission') useSettingsStore.setState({ settings })
      if (change === 'draft')
        store.getState().updateDraft(draftKey, () => ({ text: 'later', images: [] }))
      if (change === 'mount') store.getState().updateTerminalMounts(draftKey, () => [])
      if (change === 'model')
        store.setState({
          draftHarness: { [key]: { path: ref.path, id: 'codex', model: 'different' } },
        })
      return { success: true }
    })
    Object.defineProperty(window, 'cclinkStudio', {
      configurable: true,
      value: {
        codexHostWorkspace: {
          setChatEnabled,
          createSession,
          listSessions: async () => ({
            success: true,
            value: { machineName: 'test', chatEnabled: enabled, sessions: [], link: 'online' },
          }),
        },
      },
    })
    const root = createRoot(document.createElement('div'))
    try {
      useWorkspaceStore.getState().commitActiveWorkspace(ref)
      useSettingsStore.setState({ settings: { ...settings, permissionMode: 'full' } })
      store.getState().updateDraft(draftKey, () => ({ text: 'original', images: [] }))
      if (change === 'mount')
        store.getState().updateTerminalMounts(draftKey, () => [
          {
            id: 't',
            kind: 'terminal',
            label: 't',
            ref: { type: 'terminal', tabId: 't', terminalMount: 'mount' },
          },
        ])
      await act(async () => root.render(<CodexHostAgentPanel workspaceRef={ref} />))
      await act(async () => model.composer.onSubmit())
      expect(setChatEnabled).toHaveBeenCalledOnce()
      expect(createSession).not.toHaveBeenCalled()
      expect(store.getState().pendingActions[draftKey]).toBeUndefined()
      expect(store.getState().drafts[draftKey]?.text).toBe(
        change === 'draft' ? 'later' : 'original',
      )
      if (change === 'draft')
        expect(store.getState().held[draftKey]?.submitted?.text).toBe('original')
    } finally {
      await act(async () => root.unmount())
      useSettingsStore.setState({ settings })
      useWorkspaceStore.setState(workspace, true)
      store.setState(previous, true)
      Reflect.deleteProperty(window, 'cclinkStudio')
      vi.unstubAllGlobals()
    }
  },
)

it('switches runtime in place on an interrupted turn-1 session, sends with the target AI, and hides the superseded session', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const ref: RemoteWorkspaceRef = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'mac-n',
    workspaceId: '/n',
    path: '/n',
  }
  const session = {
    id: 'n1',
    machineId: 'mac-n',
    workspacePath: '/n',
    harness: 'codex',
    title: 'first',
    origin: 'studio',
    createdAt: 1,
    updatedAt: 1,
  }
  const replacement = {
    ...session,
    id: 'n2',
    harness: 'claude-code',
    harnessName: 'Claude Code',
    title: 'replacement',
    createdAt: 2,
    updatedAt: 2,
  }
  const ok = (value: unknown) => ({ success: true, value })
  const handoff = vi.fn()
  const setChatEnabled = vi.fn(async () => ok(null))
  let listed = [session]
  const createSession = vi.fn(async (): Promise<unknown> => {
    listed = [replacement, session]
    return ok({ ...replacement, turnId: 't2' })
  })
  const removeSession = vi.fn(async ({ sessionId }: { sessionId: string }) => {
    listed = listed.filter((item) => item.id !== sessionId)
    return ok(null)
  })
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      codexHostWorkspace: {
        handoff,
        setChatEnabled,
        createSession,
        removeSession,
        listSessions: vi.fn(async () =>
          ok({
            machineName: 'N',
            chatEnabled: true,
            canHandoff: true,
            link: 'online',
            sessions: listed,
            harnesses: [
              { id: 'codex', name: 'Codex', ready: true, verified: true },
              { id: 'claude-code', name: 'Claude Code', ready: true, verified: true },
              { id: 'cursor-cli', name: 'Cursor CLI', ready: true, verified: false },
            ],
          }),
        ),
        readSession: vi.fn(async ({ sessionId }: { sessionId: string }) =>
          ok(
            sessionId === 'n2'
              ? {
                  session: replacement,
                  turns: [
                    {
                      id: 't2',
                      state: 'running',
                      items: [{ kind: 'user', id: 'u2', text: '项目管理的首页，不要做成翻页' }],
                    },
                  ],
                  activeTurnId: 't2',
                  interactions: [],
                  epoch: 'e',
                  link: 'online',
                }
              : {
                  session,
                  turns: [
                    {
                      id: 't1',
                      state: 'interrupted',
                      interruptReason: 'user',
                      items: [
                        { kind: 'user', id: 'u1', text: '项目管理的首页，不要做成翻页', images: 1 },
                      ],
                    },
                  ],
                  interactions: [],
                  epoch: 'e',
                  link: 'online',
                },
          ),
        ),
      },
    },
  })
  const host = document.createElement('div')
  const root = createRoot(host)
  const previousWorkspace = useWorkspaceStore.getState()
  useWorkspaceStore.getState().commitActiveWorkspace(ref)
  const store = useCodexHostSessionStore
  const workspaceKey = workspaceRefKey(ref)!
  try {
    await act(async () => root.render(<CodexHostAgentPanel workspaceRef={ref} />))
    await act(async () => store.getState().select(ref, 'n1'))
    await act(async () => void (await store.getState().loadSession('n1', true)))
    await act(async () =>
      store.getState().updateOutbox('n1', () => ({
        items: [
          {
            id: 'q1',
            content: '继续补测',
            pendingImages: [],
            enqueuedAt: 1,
          },
        ],
        pauseReason: '已停止',
      })),
    )

    expect(host.textContent).toContain('原位切换其他 AI')
    const claude = host.querySelector<HTMLButtonElement>('[data-runtime-option="claude-code"]')!
    expect(claude.disabled).toBe(false)
    await act(async () => claude.click())

    // Stays in place on n1 with runtime staged as claude-code and prompt carried into draft.
    expect(handoff).not.toHaveBeenCalled()
    expect(createSession).not.toHaveBeenCalled()
    expect(store.getState().workspaces[workspaceKey]?.selectedSessionId).toBe('n1')
    expect(store.getState().pendingHarnesses['n1']?.id).toBe('claude-code')
    expect(store.getState().drafts['n1']?.text).toBe('项目管理的首页，不要做成翻页')
    expect(useToastStore.getState().message).toContain('1 张图片未带入')
    expect(useToastStore.getState().message).toContain('1 条排队消息将保留在原会话')

    // Switching back to original AI clears pendingHarnesses in place without creating any Thread.
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-runtime-option="codex"]')!.click(),
    )
    expect(store.getState().pendingHarnesses['n1']).toBeUndefined()
    expect(store.getState().workspaces[workspaceKey]?.selectedSessionId).toBe('n1')

    // Previously acknowledged unverified AI keeps its acknowledgement when staged in place.
    const currentGeneration = useWorkspaceStore.getState().generation
    await act(async () => {
      store.setState((state) => ({
        draftHarness: {
          ...state.draftHarness,
          [workspaceKey]: {
            id: 'cursor-cli',
            path: ref.path,
            acknowledgedGeneration: currentGeneration,
          },
        },
      }))
    })
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-runtime-option="cursor-cli"]')!.click(),
    )
    expect(store.getState().pendingHarnesses['n1']).toMatchObject({
      id: 'cursor-cli',
      acknowledgedGeneration: currentGeneration,
    })

    const settings = useSettingsStore.getState().settings
    await act(async () => {
      useSettingsStore.setState({ settings: { ...settings, permissionMode: 'full' } })
    })
    expect(model.composer.canSubmit).toBe(false)
    expect(host.textContent).toContain('请重新确认使用 Cursor CLI')
    await act(async () => model.composer.onSubmit())
    expect(createSession).not.toHaveBeenCalled()
    await act(async () => useSettingsStore.setState({ settings }))
    expect(model.composer.canSubmit).toBe(false)
    expect(store.getState().draftHarness[workspaceKey]?.acknowledgedGeneration).toBeUndefined()
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-runtime-option="cursor-cli"]')!.click(),
    )
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.handoff-actions button:last-child')!.click(),
    )
    expect(model.composer.canSubmit).toBe(true)
    await act(async () => useWorkspaceStore.getState().commitActiveWorkspace(ref))
    expect(model.composer.canSubmit).toBe(false)

    // Sending with a staged runtime while queued messages remain preserves n1 with a notice.
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-runtime-option="claude-code"]')!.click(),
    )
    await act(async () =>
      store.setState((state) => {
        const entry = state.workspaces[workspaceKey]!
        return {
          workspaces: {
            ...state.workspaces,
            [workspaceKey]: { ...entry, data: { ...entry.data!, chatEnabled: false } },
          },
        }
      }),
    )
    await act(async () => model.composer.onSubmit())
    expect(createSession).not.toHaveBeenCalled()
    await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.chs-dialog-actions button:last-child')!.click(),
    )
    expect(setChatEnabled).toHaveBeenCalledOnce()
    expect(createSession).toHaveBeenCalledTimes(1)
    expect(createSession).toHaveBeenLastCalledWith(
      expect.objectContaining({
        ref,
        harness: 'claude-code',
        text: '项目管理的首页，不要做成翻页',
      }),
    )
    expect(store.getState().workspaces[workspaceKey]?.selectedSessionId).toBe('n2')
    expect(store.getState().pendingHarnesses['n1']).toBeUndefined()
    expect(removeSession).not.toHaveBeenCalled()
    expect(useToastStore.getState().message).toContain('排队消息')

    // Only the sending tab follows. The other tab still needs the original row.
    listed = [session]
    createSession.mockClear()
    removeSession.mockClear()
    await act(async () =>
      useTabStore.setState({
        tabs: [
          {
            id: 'other-tab',
            title: 'first',
            type: 'remote-conversation',
            workspaceRef: ref,
            remoteConversation: { sessionId: 'n1' },
          } as never,
          {
            id: 'tab-n1',
            title: 'first',
            type: 'remote-conversation',
            workspaceRef: ref,
            remoteConversation: { sessionId: 'n1' },
          } as never,
        ],
        activeTabId: 'tab-n1',
      }),
    )
    await act(async () => {
      store.getState().updateOutbox('n1', () => ({ items: [] }))
      store.getState().updateDraft('n1', () => ({ text: '改过的草稿', images: [] }))
      store.getState().select(ref, 'n1')
      root.render(<CodexHostAgentPanel workspaceRef={ref} pinnedSessionId="n1" tabId="tab-n1" />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-runtime-option="claude-code"]')!.click(),
    )
    await act(async () => {
      await model.composer.toolbar.model!.onSelectConversationModel('test-model')
    })
    expect(store.getState().pendingHarnesses.n1?.model).toBe('test-model')
    expect(store.getState().draftHarness[workspaceKey]?.model).toBeUndefined()
    expect(store.getState().drafts['n1']?.text).toBe('改过的草稿')
    expect(store.getState().pendingHarnesses['n1']?.id).toBe('claude-code')
    await act(async () => {
      await model.composer.onSubmit()
    })
    expect(createSession).toHaveBeenCalledTimes(1)
    expect(
      useTabStore.getState().tabs.find((tab) => tab.id === 'tab-n1')?.remoteConversation?.sessionId,
    ).toBe('n2')
    expect(store.getState().workspaces[workspaceKey]?.selectedSessionId).toBe('n2')
    expect(useTabStore.getState().tabs[0]?.remoteConversation?.sessionId).toBe('n1')
    expect(removeSession).not.toHaveBeenCalled()
    expect(useToastStore.getState().message).toContain('固定标签')
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ model: 'test-model' }))
    // With just the initiating tab left, the matching sidebar follows and the old row is hidden.
    await act(async () => {
      const original = useTabStore.getState().tabs[0]!
      useTabStore.setState({ tabs: [original], activeTabId: original.id })
      store.getState().select(ref, 'n1')
      root.render(
        <CodexHostAgentPanel workspaceRef={ref} pinnedSessionId="n1" tabId={original.id} />,
      )
    })
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-runtime-option="claude-code"]')!.click(),
    )
    await act(async () => model.composer.onSubmit())
    expect(store.getState().workspaces[workspaceKey]?.selectedSessionId).toBe('n2')
    expect(useTabStore.getState().tabs[0]?.remoteConversation?.sessionId).toBe('n2')
    expect(removeSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 'n1' })

    // Now verify sidebar-mode send with zero residuals hides n1 directly.
    listed = [session]
    createSession.mockClear()
    removeSession.mockClear()
    await act(async () => useTabStore.setState({ tabs: [], activeTabId: null }))
    await act(async () => {
      store.getState().updateDraft('n1', () => ({ text: '最终重试', images: [] }))
      store.getState().select(ref, 'n1')
      root.render(<CodexHostAgentPanel workspaceRef={ref} />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    const stage = () =>
      act(async () =>
        host.querySelector<HTMLButtonElement>('[data-runtime-option="claude-code"]')!.click(),
      )
    await stage()
    createSession.mockResolvedValueOnce({
      success: false,
      error: { code: 'THREAD_UNKNOWN', message: 'unknown' },
    })
    await act(async () => model.composer.onSubmit())
    expect(store.getState().held.n1?.submitted?.text).toBe('最终重试')
    expect(store.getState().pendingHarnesses.n1?.id).toBe('claude-code')
    expect(removeSession).not.toHaveBeenCalled()
    await act(async () => store.getState().resolveHeld('n1', store.getState().held.n1!, true))
    createSession.mockImplementationOnce(async () => {
      listed = [replacement, session]
      return {
        success: false,
        error: { code: 'FAILED', createdSessionId: 'n2', message: 'failed' },
      }
    })
    await act(async () => model.composer.onSubmit())
    expect(store.getState().drafts.n2?.text).toBe('最终重试')
    expect(store.getState().workspaces[workspaceKey]?.selectedSessionId).toBe('n2')
    expect(removeSession).not.toHaveBeenCalled()
    await act(async () => store.getState().select(ref, 'n1'))
    await stage()
    const readSession = vi.mocked(window.cclinkStudio.codexHostWorkspace.readSession)
    createSession.mockImplementationOnce(async () => {
      const source = store.getState().views.n1!
      readSession.mockResolvedValueOnce({
        success: true,
        value: {
          ...source,
          turns: [...source.turns, { id: 'remote', state: 'failed', items: [] }],
        },
      })
      await store.getState().loadSession('n1')
      return ok({ ...replacement, turnId: 'raced' })
    })
    await act(async () => model.composer.onSubmit())
    expect(store.getState().pendingHarnesses.n1).toBeUndefined()
    expect(store.getState().workspaces[workspaceKey]?.selectedSessionId).toBe('n1')
    expect(removeSession).not.toHaveBeenCalled()
    await stage()
    createSession.mockImplementationOnce(async () => {
      store.getState().updateDraft('n1', () => ({ text: '后续输入', images: [] }))
      return ok({ ...replacement, turnId: 'later' })
    })
    await act(async () => model.composer.onSubmit())
    expect(store.getState().workspaces[workspaceKey]?.selectedSessionId).toBe('n1')
    expect(store.getState().drafts.n1?.text).toBe('后续输入')
    expect(useToastStore.getState().message).toContain('草稿或图片')
    expect(removeSession).not.toHaveBeenCalled()
    createSession.mockClear()
    await act(async () => {
      await model.composer.onSubmit()
      await Promise.resolve()
    })
    expect(createSession).toHaveBeenCalledTimes(1)
    expect(store.getState().workspaces[workspaceKey]?.selectedSessionId).toBe('n2')
    expect(removeSession).toHaveBeenCalledWith({ sessionId: 'n1' })
    expect(createSession).not.toHaveBeenCalledWith(expect.objectContaining({ model: 'test-model' }))
  } finally {
    await act(async () => {
      useToastStore.getState().dismiss()
      useTabStore.setState({ tabs: [], activeTabId: null })
      root.unmount()
    })
    useWorkspaceStore.setState(previousWorkspace, true)
    Reflect.deleteProperty(window, 'cclinkStudio')
    vi.unstubAllGlobals()
  }
})

it('keeps consecutive AI switches in the same conversation instead of turning into a new session', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const ref: RemoteWorkspaceRef = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'mac-c',
    workspaceId: '/c',
    path: '/c',
  }
  const s1 = {
    id: 's1',
    machineId: 'mac-c',
    workspacePath: '/c',
    harness: 'codex',
    title: 'same convo',
    origin: 'studio',
    createdAt: 1,
    updatedAt: 1,
  }
  const s2 = {
    ...s1,
    id: 's2',
    harness: 'claude-code',
    createdAt: 2,
    updatedAt: 2,
    handoff: {
      sourceId: 's1',
      sourceHarness: 'codex' as const,
      boundary: 1,
      included: 1,
      omitted: 0,
      createdAt: 2,
    },
  }
  const s3 = {
    ...s1,
    id: 's3',
    harness: 'antigravity',
    createdAt: 3,
    updatedAt: 3,
    handoff: {
      sourceId: 's1',
      sourceHarness: 'codex' as const,
      boundary: 1,
      included: 1,
      omitted: 0,
      createdAt: 3,
    },
  }
  let listed = [s1]
  const ok = (value: unknown) => ({ success: true, value })
  const handoff = vi.fn(async (input: { sessionId: string; target: string }) => {
    if (input.target === 'claude-code') {
      listed = [s1, s2]
      return ok(s2)
    }
    listed = [s1, s2, s3]
    return ok(s3)
  })
  const removeSession = vi.fn(async ({ sessionId }: { sessionId: string }) => {
    listed = listed.filter((item) => item.id !== sessionId)
    return ok(null)
  })
  const views: Record<string, unknown> = {
    s1: {
      session: s1,
      turns: [{ id: 't1', state: 'completed', items: [{ kind: 'user', id: 'u1', text: 'hello' }] }],
      interactions: [],
      epoch: 'e',
      link: 'online',
    },
    s2: { session: s2, turns: [], interactions: [], epoch: 'e', link: 'online' },
    s3: { session: s3, turns: [], interactions: [], epoch: 'e', link: 'online' },
  }
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      codexHostWorkspace: {
        handoff,
        removeSession,
        handoffHistory: vi.fn(async () => ok({ turns: [] })),
        listSessions: vi.fn(async () =>
          ok({
            machineName: 'C',
            chatEnabled: true,
            canHandoff: true,
            link: 'online',
            sessions: listed,
            harnesses: [
              { id: 'codex', name: 'Codex', ready: true, verified: true },
              { id: 'claude-code', name: 'Claude Code', ready: true, verified: true },
              { id: 'antigravity', name: 'agy', ready: true, verified: true },
            ],
          }),
        ),
        readSession: vi.fn(async ({ sessionId }: { sessionId: string }) =>
          views[sessionId]
            ? ok(views[sessionId])
            : { success: false, error: { code: 'NOT_FOUND', message: 'not found' } },
        ),
      },
    },
  })
  const host = document.createElement('div')
  const root = createRoot(host)
  const previousWorkspace = useWorkspaceStore.getState()
  useWorkspaceStore.getState().commitActiveWorkspace(ref)
  const store = useCodexHostSessionStore
  const workspaceKey = workspaceRefKey(ref)!
  const clickButton = (text: string) => {
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text))
    expect(button).toBeDefined()
    button!.click()
  }
  try {
    await act(async () => root.render(<CodexHostAgentPanel workspaceRef={ref} />))
    await act(async () => store.getState().select(ref, 's1'))
    await act(async () => void (await store.getState().loadSession('s1')))
    await act(async () =>
      store.getState().updateDraft('s1', () => ({ text: 'keep my draft', images: [] })),
    )

    // 1st switch: Codex (s1) -> Claude Code (s2)
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-runtime-option="claude-code"]')!.click(),
    )
    await act(async () => clickButton('确认切换'))
    expect(handoff).toHaveBeenCalledTimes(1)
    expect(store.getState().workspaces[workspaceKey]?.selectedSessionId).toBe('s2')
    expect(store.getState().drafts['s2']?.text).toBe('keep my draft')

    // 2nd consecutive switch before sending any turn in s2: must NOT become a new session.
    expect(host.textContent).not.toContain('原位切换其他 AI')
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-runtime-option="antigravity"]')!.click(),
    )
    expect(host.textContent).toContain('沿用前段 Codex 已完成的对话交接至 agy')
    await act(async () => clickButton('确认切换'))
    expect(handoff).toHaveBeenCalledTimes(2)
    expect(handoff).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: 's1', completedTurnId: 't1', target: 'antigravity' }),
    )
    expect(store.getState().workspaces[workspaceKey]?.selectedSessionId).toBe('s3')
    expect(store.getState().drafts['s3']?.text).toBe('keep my draft')
    expect(removeSession).toHaveBeenCalledWith({ sessionId: 's2' })

    // 3rd consecutive switch back to Codex: returns directly to s1 without creating another handoff.
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-runtime-option="codex"]')!.click(),
    )
    expect(host.textContent).toContain('返回原段 Codex')
    await act(async () => clickButton('确认切换'))
    expect(handoff).toHaveBeenCalledTimes(2)
    expect(store.getState().workspaces[workspaceKey]?.selectedSessionId).toBe('s1')
    expect(store.getState().drafts['s1']?.text).toBe('keep my draft')
    expect(removeSession).toHaveBeenCalledWith({ sessionId: 's3' })
  } finally {
    await act(async () => {
      useToastStore.getState().dismiss()
      root.unmount()
    })
    useWorkspaceStore.setState(previousWorkspace, true)
    Reflect.deleteProperty(window, 'cclinkStudio')
    vi.unstubAllGlobals()
  }
})

it('auto-loads older history on reach-top without history or unknown-turn notices', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const ref: RemoteWorkspaceRef = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'mac-history',
    workspaceId: '/w-history',
    path: '/w-history',
  }
  const session = {
    id: 's-hist',
    machineId: 'mac-history',
    workspacePath: '/w-history',
    harness: 'codex' as const,
    harnessName: 'Codex',
    title: 'history test',
    origin: 'studio' as const,
    createdAt: 1,
    updatedAt: 1,
  }
  const ok = (value: unknown) => ({ success: true, value })
  let finishFullRead!: () => void
  const readSession = vi.fn(({ recent }: { sessionId: string; recent?: boolean }) => {
    if (recent) {
      return Promise.resolve(
        ok({
          session,
          turns: [
            { id: 't2', state: 'unknown', items: [{ kind: 'user', id: 'u2', text: 'latest' }] },
          ],
          interactions: [],
          epoch: 'e1',
          link: 'online',
          historyIncomplete: true,
        }),
      )
    }
    return new Promise((resolve) => {
      finishFullRead = () =>
        resolve(
          ok({
            session,
            turns: [
              { id: 't1', state: 'completed', items: [{ kind: 'user', id: 'u1', text: 'older' }] },
              { id: 't2', state: 'unknown', items: [{ kind: 'user', id: 'u2', text: 'latest' }] },
            ],
            interactions: [],
            epoch: 'e1',
            link: 'online',
          }),
        )
    })
  })
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      codexHostWorkspace: {
        handoffHistory: vi.fn(async () => ok({ turns: [] })),
        listSessions: vi.fn(async () =>
          ok({
            machineName: 'Mac',
            chatEnabled: true,
            canHandoff: false,
            link: 'online',
            sessions: [session],
            harnesses: [{ id: 'codex', name: 'Codex', ready: true, verified: true }],
          }),
        ),
        readSession,
      },
    },
  })
  const host = document.createElement('div')
  const root = createRoot(host)
  const previousWorkspace = useWorkspaceStore.getState()
  useWorkspaceStore.getState().commitActiveWorkspace(ref)
  const store = useCodexHostSessionStore
  try {
    await act(async () => root.render(<CodexHostAgentPanel workspaceRef={ref} />))
    await act(async () => store.getState().select(ref, 's-hist', true))
    await act(async () => void (await store.getState().loadSession('s-hist', true)))

    // Neither the history banner nor the unknown-outcome banner should appear in notices.
    expect(model.notices.map((notice) => notice.id)).not.toContain('history')
    expect(model.notices.map((notice) => notice.id)).not.toContain('unknown')
    expect(model.onReachTop).toBeDefined()

    // Triggering reach-top twice while in flight only issues one full history read.
    readSession.mockClear()
    await act(async () => {
      model.onReachTop?.()
      model.onReachTop?.()
    })
    expect(readSession).toHaveBeenCalledTimes(1)
    expect(readSession).toHaveBeenCalledWith({ sessionId: 's-hist' })

    // Once full history lands, historyIncomplete clears and onReachTop detaches.
    await act(async () => {
      finishFullRead()
      await Promise.resolve()
    })
    expect(model.onReachTop).toBeUndefined()
    expect(model.notices.map((notice) => notice.id)).not.toContain('unknown')
  } finally {
    await act(async () => root.unmount())
    useWorkspaceStore.setState(previousWorkspace, true)
    Reflect.deleteProperty(window, 'cclinkStudio')
    vi.unstubAllGlobals()
  }
})
