import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSendMessagePayload } from '@shared/ipc/agent'
import { useAgentStore } from '../../stores/agent-store'
import {
  buildAgentConversationWorkspaceSnapshot,
  normalizeConversationSnapshot,
} from './conversation-workspace-state'
import {
  changeHandoff,
  onHandoffTerminal,
  scheduleHandoff,
  startReview as requestReview,
  switchAgent,
} from './handoff'
import { createConversationRunController } from './conversation-run-controller'
import { quotaMaterial } from './remote-review'
import {
  transientMessageResources,
  buildConversationContinuity,
  buildAgentSendPayload,
} from './payload'

const id = 'agent-default'
const store = useAgentStore.getState
const chat = () => store().conversations[id]
const handoff = vi.fn()
const sendMessage = vi.fn(async (conversationId: string, payload: AgentSendMessagePayload) => ({
  success: true,
  configurationReceipt: {
    conversationId,
    runId: payload.runId,
    roleRef: chat().configuration.roleRef,
    configurationRevision: chat().configuration.revision,
    configurationFingerprint: 'a'.repeat(64),
    runtimeSessionMode: 'new',
    skills: [],
  },
}))
beforeEach(() => {
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  vi.stubGlobal('window', { cclinkStudio: { agent: { handoff, sendMessage } } })
  handoff.mockReset().mockResolvedValue({ target: 'claude-local', skipped: [] })
  sendMessage.mockClear()
  store().addUserMessage('保留中文，禁止改接口', id)
})
afterEach(() => vi.unstubAllGlobals())
const failed = (runId: string, errorCode = 'quota_exhausted') => ({
  conversationId: id,
  runId,
  status: 'failed' as const,
  workspaceKey: null,
  startedAt: 1,
  updatedAt: 2,
  completedAt: 2,
  errorCode,
})
it('keeps only the order on disk, carries the initial goal across several fresh native sessions', async () => {
  store().updateHandoff(id, { handoffOrder: ['codex', 'claude-code', 'claude-local'] })
  changeHandoff(id, {
    auto: true,
    api: { apiBaseUrl: 'https://example.com', provider: 'glm', modelName: 'glm-4' },
  })
  store().setSessionId('codex1', id, '0'.repeat(64))
  await switchAgent(id, ['claude-local'])
  expect(chat().sessionId).toBeNull()
  for (let i = 0; i < 14; i++) store().addUserMessage('change ' + i, id)
  handoff.mockResolvedValueOnce({ target: 'codex', skipped: [] })
  await switchAgent(id, ['codex'])
  const restored = normalizeConversationSnapshot(
    buildAgentConversationWorkspaceSnapshot(store(), null),
  )!.conversations[id]
  expect(restored.handoff).toBeUndefined()
  expect(restored.handoffOrder).toEqual(['codex', 'claude-code', 'claude-local', 'codexhost'])
  const recent = buildConversationContinuity(restored, '继续')!.recentMessages
  expect(recent[0].text).toContain('保留中文')
  expect(recent.some((m) => m.text === 'change 13')).toBe(true)
})
it('consumes a terminal quota signal once and sends the exact unfinished request without duplicating it in the transcript', async () => {
  changeHandoff(id, { auto: true })
  const run = failed(store().beginRun(id))
  store().applyRuntimeRunStatus(run)
  await Promise.all([onHandoffTerminal(run), onHandoffTerminal(run)])
  expect(handoff).toHaveBeenCalledTimes(1)
  expect(sendMessage).toHaveBeenCalledTimes(1)
  expect(sendMessage.mock.calls[0][1]).toMatchObject({
    message: '保留中文，禁止改接口',
    runtimeBinding: { kind: 'claude-local' },
    sessionId: null,
  })
  expect(chat().messages.filter((m) => m.role === 'user')).toHaveLength(1)
})
it.each(['quota_exhausted_review', 'AUTH_REQUIRED', 'rate_limited', 'network_error'])(
  'does not replay for %s',
  async (error) => {
    changeHandoff(id, { auto: true })
    const run = failed(store().beginRun(id), error)
    store().applyRuntimeRunStatus(run)
    await onHandoffTerminal(run)
    expect(handoff).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
  },
)
it('waits for the named turn before switching, without starting another request', async () => {
  const run = failed(store().beginRun(id))
  await scheduleHandoff(id, ['claude-local'], false)
  await onHandoffTerminal({ ...run, runId: 'stale' })
  expect(handoff).not.toHaveBeenCalled()
  store().applyRuntimeRunStatus(run)
  await onHandoffTerminal(run)
  expect(chat().runtimeBinding?.kind).toBe('claude-local')
  expect(sendMessage).not.toHaveBeenCalled()
})

it('does not revisit an exhausted slot after reordering during automatic handoff', async () => {
  changeHandoff(id, { auto: true })
  const first = failed(store().beginRun(id))
  store().applyRuntimeRunStatus(first)
  await onHandoffTerminal(first)
  store().updateHandoff(id, { handoffOrder: ['claude-local', 'codex', 'claude-code'] })
  const second = failed(chat().activeRunId!)
  store().applyRuntimeRunStatus(second)
  handoff.mockRejectedValueOnce(Error('API 未授权'))
  await onHandoffTerminal(second)
  expect(handoff).toHaveBeenLastCalledWith(
    id,
    expect.objectContaining({ targets: ['claude-code'] }),
  )
  expect(sendMessage).toHaveBeenCalledTimes(1)
})

it('projects only the matching remote reply, preserves the reference on mismatch and never resends', async () => {
  const { refreshReview, reviewMaterial } = await import('./remote-review')
  const machineId = crypto.randomUUID()
  const receipt = {
    name: 'Mac',
    machineId,
    sessionId: 'review',
    turnId: 'one',
    digest: '0'.repeat(64),
  }
  store().addSystemMessage('internal diagnostic', id)
  expect(reviewMaterial(chat())).toBe('用户 · 保留中文，禁止改接口')
  store().updateHandoff(id, { remoteReview: receipt })
  const restored = normalizeConversationSnapshot(
    buildAgentConversationWorkspaceSnapshot(store(), null),
  )!.conversations[id]
  expect(restored.remoteReview).toEqual(receipt)
  const view = {
    session: { machineId, id: 'review' },
    turns: [
      {
        id: 'one',
        state: 'completed',
        items: [
          { kind: 'reasoning', text: 'hidden' },
          { kind: 'assistant', text: 'result 42' },
        ],
      },
      { id: 'two', state: 'completed', items: [{ kind: 'assistant', text: 'someone else' }] },
    ],
  }
  const readSession = vi
    .fn()
    .mockResolvedValueOnce({
      success: true,
      value: { ...view, session: { ...view.session, machineId: 'another' } },
    })
    .mockResolvedValue({ success: true, value: view })
  vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
  await refreshReview(id)
  expect(chat().remoteReview).toEqual(receipt)
  await Promise.all([refreshReview(id), refreshReview(id)])
  expect(chat().remoteReview).toBeUndefined()
  expect(readSession).toHaveBeenCalledTimes(2)
  expect(chat().messages.filter((m) => m.id.startsWith('review-'))).toHaveLength(1)
  store().setSessionId('active-codex', id, 'a'.repeat(64))
  store().addUserMessage('继续', id)
  const payload = buildAgentSendPayload('继续', chat())
  expect(payload.reviewContext).toContain('result 42')
  expect(payload.message).toBe('继续')
  expect(JSON.stringify(payload.continuity)).not.toContain('result 42')
  expect(JSON.stringify(payload)).not.toMatch(/hidden|someone else/)
  const rebound = {
    ...chat(),
    messages: [
      ...chat().messages,
      { ...chat().messages.at(-1)!, id: 'workspace-binding-new', role: 'system' as const },
    ],
  }
  expect(buildAgentSendPayload('继续', rebound).reviewContext).toBeUndefined()
})

function prepareRemote(prompt = '继续查验上面的要求') {
  const machine = { id: crypto.randomUUID(), name: 'Mac', originKind: 'loopback' as const }
  const startReview = vi.fn()
  const readSession = vi.fn().mockResolvedValue({ success: false, error: { message: 'offline' } })
  vi.stubGlobal('window', {
    cclinkStudio: {
      agent: { handoff, sendMessage },
      codexHostWorkspace: { startReview, readSession },
    },
  })
  store().updateHandoff(id, { handoffOrder: ['codex', 'codexhost', 'claude-local', 'claude-code'] })
  store().setInput(prompt, id)
  const material = quotaMaterial(chat())!
  expect(material.text).toContain('保留中文')
  changeHandoff(id, { auto: true, remote: { machine, conversationId: id, workspaceKey: null } })
  const saved = buildAgentConversationWorkspaceSnapshot(store(), null)
  expect(saved.conversations[id].handoff?.remote?.machine.id).toBe(machine.id)
  expect(saved.conversations[id].handoff?.remote).not.toHaveProperty('text')
  expect(
    normalizeConversationSnapshot(saved, { kind: 'local', path: '/different' })!.conversations[id]
      .handoff,
  ).toBeUndefined()
  expect(normalizeConversationSnapshot(saved)!.conversations[id].handoffOrder?.[1]).toBe(
    'codexhost',
  )
  store().setInput('', id)
  return { machine, material, startReview, readSession }
}
function submit(text: string, code?: string) {
  store().addUserMessage(text, id)
  const run = failed(store().beginRun(id), code)
  store().applyRuntimeRunStatus(run)
  return run
}
it('keeps Hub questions and their images local even with a legacy remote grant', async () => {
  const { machine, startReview, material } = prepareRemote()
  const snapshot = buildAgentConversationWorkspaceSnapshot(store(), null)
  snapshot.conversations[id].hubSource = 'demo/hub'
  snapshot.conversations[id].remoteReview = {
    machineId: machine.id,
    name: 'Mac',
    sessionId: 'review',
    digest: '0'.repeat(64),
  }
  const restored = normalizeConversationSnapshot(snapshot)!.conversations[id]
  expect(restored.handoff).toBeUndefined()
  expect(restored.remoteReview).toBeUndefined()
  useAgentStore.setState({ conversations: { [id]: { ...chat(), hubSource: 'demo/hub' } } })
  await requestReview(id, machine, material.text)
  await switchAgent(id, ['codexhost'])
  await switchAgent(id, ['opencode'])
  const run = submit(material.prompt)
  await onHandoffTerminal(run)
  expect(handoff).not.toHaveBeenCalled()
  expect(startReview).not.toHaveBeenCalled()
  expect(sendMessage).not.toHaveBeenCalled()
  await switchAgent(id, ['claude-local'])
  expect(handoff).toHaveBeenCalledOnce()
})

it('dispatches a single approved text snapshot, retains the local session and never retries a lost receipt', async () => {
  const { machine, material, startReview, readSession } = prepareRemote()
  store().setSessionId('native', id, '0'.repeat(64))
  handoff.mockResolvedValueOnce({ target: 'codexhost', skipped: [] })
  startReview.mockResolvedValue({ success: true, value: { sessionId: 'host' } })
  const run = submit(material.prompt)
  await Promise.all([onHandoffTerminal(run), onHandoffTerminal(run)])
  expect(handoff).toHaveBeenCalledWith(
    id,
    expect.objectContaining({
      targets: ['codexhost', 'claude-local', 'claude-code'],
      quotaRunId: run.runId,
    }),
  )
  expect(startReview).toHaveBeenCalledTimes(1)
  expect(startReview).toHaveBeenCalledWith({
    machineId: machine.id,
    text: material.text,
    relay: { conversationId: id },
  })
  expect(readSession).toHaveBeenCalledTimes(1)
  expect(chat().remoteReview).toMatchObject({ sessionId: 'host', automatic: true })
  expect(chat().sessionId).toBe('native')
  expect(chat().handoff?.remote?.active?.sessionId).toBe('host')
  expect(sendMessage).not.toHaveBeenCalled()
})
it.each(['disabled', 'revoked', 'tools', 'network', 'draft'])(
  'keeps materials local on %s',
  async (reason) => {
    const { material, startReview } = prepareRemote()
    if (reason === 'revoked') {
      changeHandoff(id, { remote: undefined })
    }
    if (reason === 'disabled') changeHandoff(id, { auto: false })
    const run = submit(
      material.prompt,
      reason === 'tools'
        ? 'quota_exhausted_review'
        : reason === 'network'
          ? 'network_error'
          : undefined,
    )
    if (reason === 'draft') store().setInput('wait', id)
    await onHandoffTerminal(run)
    for (const [, request] of handoff.mock.calls) expect(request.targets).not.toContain('codexhost')
    expect(startReview).not.toHaveBeenCalled()
  },
)
it.each([true, false])(
  'continues past a remote error only when nothing was sent (known=%s)',
  async (known) => {
    const { material, startReview } = prepareRemote()
    handoff.mockResolvedValueOnce({ target: 'codexhost', skipped: [] })
    if (known)
      startReview.mockResolvedValue({
        success: false,
        error: { code: 'CHAT_DISABLED', message: 'disabled' },
      })
    else startReview.mockRejectedValue(Error('IPC lost'))
    await onHandoffTerminal(submit(material.prompt))
    expect(startReview).toHaveBeenCalledTimes(1)
    expect(sendMessage).toHaveBeenCalledTimes(known ? 1 : 0)
    if (known)
      expect(handoff).toHaveBeenLastCalledWith(
        id,
        expect.objectContaining({ targets: ['claude-local', 'claude-code'] }),
      )
  },
)

it('confirms an early interruption by reading the same turn, even while another client is running', async () => {
  vi.useFakeTimers()
  try {
    const machineId = crypto.randomUUID()
    const receipt = {
      name: 'Mac',
      machineId,
      sessionId: 'thread',
      turnId: 'turn',
      automatic: true as const,
      digest: '0'.repeat(64),
    }
    store().updateHandoff(id, { remoteReview: receipt })
    const snapshot = (state: string) => ({
      success: true,
      value: {
        session: { id: receipt.sessionId, machineId },
        turns: [
          {
            id: 'turn',
            state,
            items: state === 'completed' ? [{ kind: 'assistant', text: 'R734122' }] : [],
          },
        ],
      },
    })
    const readSession = vi
      .fn()
      .mockResolvedValueOnce(snapshot('interrupted'))
      .mockResolvedValueOnce(snapshot('running-elsewhere'))
      .mockResolvedValueOnce(snapshot('running'))
      .mockResolvedValueOnce(snapshot('completed'))
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
    const { refreshReview } = await import('./remote-review')
    const result = refreshReview(id)
    await vi.advanceTimersByTimeAsync(6000)
    await result
    expect(readSession).toHaveBeenCalledTimes(4)
    expect(chat().remoteReview).toBeUndefined()
    expect(chat().messages.at(-1)?.rawText).toContain('R734122')
    expect(buildAgentSendPayload('继续', chat()).reviewContext).toContain('R734122')
  } finally {
    vi.useRealTimers()
  }
})
async function firstRemoteTurn() {
  const setup = prepareRemote()
  const { startReview, readSession, machine } = setup
  handoff.mockResolvedValueOnce({ target: 'codexhost', skipped: [] })
  const session = { machineId: machine.id, id: 'host' }
  startReview
    .mockResolvedValueOnce({ success: true, value: { sessionId: 'host', turnId: 'one' } })
    .mockResolvedValue({ success: true, value: { sessionId: 'host', turnId: 'two' } })
  const one = { id: 'one', state: 'completed', items: [{ kind: 'assistant', text: 'R30779' }] }
  readSession.mockResolvedValueOnce({ success: true, value: { session, turns: [one] } })
  await onHandoffTerminal(submit('更改后的普通问题'))
  expect(startReview.mock.calls[0][0].text).toContain('更改后的普通问题')
  expect(chat().handoff?.remote?.active?.lastTurnId).toBe('one')
  expect(chat().remoteReview).toBeUndefined()
  return { ...setup, one, session }
}
it.each([true, false])(
  'projects a local relay while the Host receipt is pending and preserves new edits (accepted: %s)',
  async (accepted) => {
    const { startReview } = await firstRemoteTurn()
    let respond!: () => void
    startReview.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          respond = () =>
            resolve(
              accepted
                ? { success: true, value: { sessionId: 'host', turnId: 'two' } }
                : { success: false, error: { code: 'BUSY', message: 'busy' } },
            )
        }),
    )
    const text = 'relay in flight'
    store().setInput(text, id)
    const pending = createConversationRunController({ conversationId: id }).send(text)
    expect(chat().input).toBe('')
    expect(chat().handoff?.submission?.text).toBe(text)
    await vi.waitFor(() => expect(startReview).toHaveBeenCalledTimes(2))
    const rows = () => chat().messages.filter((m) => m.role === 'user' && m.rawText === text)
    expect(rows()).toHaveLength(0)
    expect(
      buildAgentConversationWorkspaceSnapshot(store(), null).conversations[id].handoff?.submission,
    ).toBeUndefined()
    store().setInput('later', id)
    respond()
    expect((await pending).status).toBe(accepted ? 'accepted' : 'failed')
    expect(chat().input).toBe('later')
    expect(chat().handoff?.submission).toBeUndefined()
    expect(rows()).toHaveLength(accepted ? 1 : 0)
    if (!accepted) {
      expect(chat().queuedMessages?.[0].content).toBe(text)
      expect(chat().messageQueuePauseReason).toBeTruthy()
    }
    expect(startReview).toHaveBeenCalledTimes(2)
  },
)

it('resumes the very same read-only thread across reload without reauthorizing or running locally, until manual selection', async () => {
  const { startReview, readSession, session, one } = await firstRemoteTurn()
  const restored = normalizeConversationSnapshot(
    buildAgentConversationWorkspaceSnapshot(store(), null),
  )!
  useAgentStore.setState({ conversations: restored.conversations })
  expect(chat().handoff?.remote?.active?.sessionId).toBe('host')
  const controller = createConversationRunController({ conversationId: id })
  changeHandoff(id, { auto: false })
  readSession.mockResolvedValueOnce({
    success: true,
    value: {
      session,
      turns: [
        one,
        { id: 'two', state: 'completed', items: [{ kind: 'assistant', text: 'R30779/123' }] },
      ],
    },
  })
  expect(await controller.send('再补一个后缀')).toMatchObject({ status: 'accepted' })
  expect(startReview.mock.calls[1][0]).toMatchObject({
    text: '再补一个后缀',
    relay: { conversationId: id, previous: { sessionId: 'host', turnId: 'one' } },
  })
  expect(sendMessage).not.toHaveBeenCalled()
  expect(chat().handoff?.remote?.active?.lastTurnId).toBe('two')
  await switchAgent(id, ['codex'])
  expect(chat().handoff?.remote?.active).toBeUndefined()
  expect(chat().handoff?.remote?.machine.id).toBe(session.machineId)
  await controller.send('现在复述')
  expect(sendMessage.mock.calls[0][1].reviewContext).toContain('R30779/123')
})
it.each(['exhausted', 'review', 'network', 'mismatch', 'last'])(
  'continues from Host only on a matching, replayable hard limit: %s',
  async (reason) => {
    const { startReview, readSession, session, one } = await firstRemoteTurn()
    const prompt = '仅核对约束'
    if (reason === 'last')
      store().updateHandoff(id, {
        handoffOrder: ['claude-code', 'claude-local', 'codexhost', 'codex'],
      })
    const turn = {
      id: 'two',
      state: 'failed',
      quota: reason === 'network' ? undefined : reason === 'review' ? 'review' : 'exhausted',
      items: [{ kind: 'user', text: reason === 'mismatch' ? 'wrong' : prompt }],
    }
    readSession.mockResolvedValueOnce({ success: true, value: { session, turns: [one, turn] } })
    await createConversationRunController({ conversationId: id }).send(prompt)
    await vi.waitFor(() => expect(chat().remoteReview).toBeUndefined())
    expect(startReview).toHaveBeenCalledTimes(2)
    if (reason === 'exhausted') {
      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1))
      expect(handoff).toHaveBeenLastCalledWith(
        id,
        expect.objectContaining({ targets: ['claude-local', 'claude-code'] }),
      )
      expect(sendMessage.mock.calls[0][1]).toMatchObject({
        message: prompt,
        runtimeBinding: { kind: 'claude-local' },
      })
      expect(chat().handoff?.remote?.active).toBeUndefined()
    } else {
      expect(sendMessage).not.toHaveBeenCalled()
      expect(chat().handoff?.remote?.active?.sessionId).toBe('host')
      if (reason !== 'network') expect(chat().handoff?.remote?.active?.blocked).toBe('quota')
    }
    expect(chat().messages.filter((m) => m.role === 'user' && m.rawText === prompt)).toHaveLength(1)
  },
)

const card = {
  id: 'card',
  name: 'card.png',
  mediaType: 'image/png' as const,
  data: 'AQID',
  size: 3,
}
function submitCard() {
  store().addPendingImages([card], id)
  store().addUserMessage('读图', id, transientMessageResources([], [card]))
  const run = failed(store().beginRun(id))
  store().clearTransientResources(id, [card.id])
  store().applyRuntimeRunStatus(run)
  return run
}
it('replays the exact recovered image once together with recent images and clears only the consumed draft', async () => {
  const { startReview } = prepareRemote()
  changeHandoff(id, { remote: { ...chat().handoff!.remote!, images: true } })
  store().addUserMessage(
    '图片一',
    id,
    transientMessageResources([], [{ ...card, id: 'first', data: 'BAUG' }]),
  )
  const run = submitCard()
  expect(chat().pendingImages).toEqual([card])
  handoff.mockResolvedValueOnce({ target: 'codexhost', skipped: [] })
  startReview.mockResolvedValue({ success: true, value: { sessionId: 'host', turnId: 'turn' } })
  await Promise.all([onHandoffTerminal(run), onHandoffTerminal(run)])
  expect(handoff.mock.calls[0][1].targets).toEqual(['codexhost'])
  expect(startReview).toHaveBeenCalledTimes(1)
  expect(startReview.mock.calls[0][0].relay.images).toEqual([
    { ...card, id: 'first', data: 'BAUG' },
    card,
  ])
  expect(chat().pendingImages).toEqual([])
  expect(chat().input).toBe('')
  expect(chat().messageQueuePauseReason).toBeNull()
  expect(chat().messages.filter((m) => m.rawText === '读图')).toHaveLength(1)
  const snapshot = buildAgentConversationWorkspaceSnapshot(store(), null)
  expect(JSON.stringify(snapshot)).not.toMatch(/AQID|BAUG|base64/)
  expect(normalizeConversationSnapshot(snapshot)?.conversations[id].handoff?.remote?.images).toBe(
    true,
  )
})
it.each(['old grant', 'edited', 'removed', 'newer', 'revoked'])(
  'keeps the failed card local for %s',
  async (reason) => {
    const { startReview } = prepareRemote()
    if (reason !== 'old grant')
      changeHandoff(id, { remote: { ...chat().handoff!.remote!, images: true } })
    const run = submitCard()
    if (reason === 'edited') store().setInput('new', id)
    if (reason === 'removed') store().clearTransientResources(id)
    if (reason === 'newer') store().addPendingImages([{ ...card, id: 'new' }], id)
    if (reason === 'revoked') changeHandoff(id, { remote: undefined })
    await onHandoffTerminal(run)
    expect(startReview).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
    expect(chat().input).toBe(reason === 'edited' ? 'new' : '读图')
  },
)
it('does not widen old grants and preserves an image-only draft until Host submission', async () => {
  const { startReview } = await firstRemoteTurn()
  store().addPendingImages([card], id)
  const controller = createConversationRunController({ conversationId: id })
  expect((await controller.send('')).status).toBe('failed')
  expect(startReview).toHaveBeenCalledTimes(1)
  expect(chat().pendingImages).toEqual([card])
  changeHandoff(id, { remote: { ...chat().handoff!.remote!, images: true } })
  const saveMessageImages = vi
    .fn()
    .mockResolvedValue({ success: true, assets: [{ id: card.id, assetId: 'card.png' }] })
  Object.assign(window.cclinkStudio.agent, { saveMessageImages })
  expect((await controller.send('')).status).toBe('accepted')
  expect(startReview.mock.calls[1][0]).toMatchObject({
    text: '请查看我发送的图片。',
    relay: { previous: { sessionId: 'host', turnId: 'one' }, images: [card] },
  })
  expect(saveMessageImages).toHaveBeenCalledWith(id, [card])
  expect(chat().messages.findLast((m) => m.role === 'user')?.resources?.[0].ref.imageAssetId).toBe(
    'card.png',
  )
  expect(chat().pendingImages).toEqual([])
})

it('includes only recent images in this workspace, giving the current turn priority within five', () => {
  prepareRemote()
  changeHandoff(id, { remote: { ...chat().handoff!.remote!, images: true } })
  const [old] = transientMessageResources([], [card])
  store().addUserMessage('other workspace', id, [old])
  const boundary = {
    ...chat().messages.at(-1)!,
    role: 'system' as const,
    id: 'workspace-binding-new',
  }
  const c = { ...chat(), messages: [...chat().messages, boundary], pendingImages: [card] }
  expect(quotaMaterial(c)?.history).toEqual([])
  for (let i = 0; i < 7; i++)
    c.messages.push({ ...chat().messages.at(-1)!, resources: [{ ...old, id: String(i) }] })
  expect(quotaMaterial(c)?.history.map((r) => r.id)).toEqual(['3', '4', '5', '6'])
  expect(quotaMaterial({ ...c, pendingImages: Array(5).fill(card) })?.history).toEqual([])
})

it('uses the conversation asset after reload and never fetches a path or URL', async () => {
  const { readHistoryImages } = await import('./handoff-images')
  const [image] = transientMessageResources([], [card])
  const asset = {
    ...image,
    previewDataUrl: undefined,
    ref: { ...image.ref, imageAssetId: 'stored' },
  }
  const readMessageImage = vi
    .fn()
    .mockResolvedValueOnce({ success: true, dataUrl: image.previewDataUrl })
    .mockResolvedValue({ success: false })
  Object.assign(window.cclinkStudio.agent, { readMessageImage })
  expect(await readHistoryImages(id, [asset])).toEqual([card])
  expect(readMessageImage).toHaveBeenCalledWith(id, 'stored')
  await expect(readHistoryImages(id, [asset])).rejects.toThrow('历史图片不可用')
  readMessageImage.mockResolvedValueOnce({ success: true, dataUrl: image.previewDataUrl })
  expect(
    await readHistoryImages(id, [{ ...asset, ref: { ...asset.ref, size: undefined } }]),
  ).toEqual([card])
})

it('does not accept a text-only reply for an image request when the Host reports a missing image', async () => {
  const { readSession, session } = await firstRemoteTurn()
  changeHandoff(id, { remote: { ...chat().handoff!.remote!, images: true } })
  store().addPendingImages([card], id)
  readSession.mockResolvedValueOnce({
    success: true,
    value: {
      session,
      turns: [
        {
          id: 'two',
          state: 'completed',
          items: [
            { kind: 'user', text: '读图' },
            { kind: 'assistant', text: 'wrong answer' },
          ],
        },
      ],
    },
  })
  await createConversationRunController({ conversationId: id }).send('读图')
  expect(chat().remoteReview?.imageCount).toBe(1)
  expect(chat().messages.some((m) => m.rawText.includes('图片数量不符'))).toBe(true)
  expect(chat().messages.some((m) => m.rawText.includes('wrong answer'))).toBe(false)
})

async function remoteCards() {
  const { startReview, readSession, machine } = prepareRemote()
  store().updateHandoff(id, { handoffOrder: ['codexhost', 'claude-local', 'codex', 'claude-code'] })
  changeHandoff(id, {
    remote: { ...chat().handoff!.remote!, images: true, active: { exhausted: [] } },
  })
  const saveMessageImages = vi
    .fn()
    .mockResolvedValue({ success: true, assets: [{ id: card.id, assetId: 'card.png' }] })
  const readMessageImage = vi
    .fn()
    .mockResolvedValue({ success: true, dataUrl: 'data:image/png;base64,AQID' })
  Object.assign(window.cclinkStudio.agent, { saveMessageImages, readMessageImage })
  const session = { machineId: machine.id, id: 'host' }
  startReview
    .mockResolvedValueOnce({ success: true, value: { sessionId: 'host', turnId: 'one' } })
    .mockResolvedValue({ success: true, value: { sessionId: 'host', turnId: 'two' } })
  const one = {
    id: 'one',
    state: 'completed',
    items: [
      { kind: 'user', images: 1, text: '看图' },
      { kind: 'assistant', text: 'ACK' },
    ],
  }
  readSession.mockResolvedValueOnce({ success: true, value: { session, turns: [one] } })
  const controller = createConversationRunController({ conversationId: id })
  store().addPendingImages([card], id)
  expect((await controller.send('看图')).status).toBe('accepted')
  expect(sendMessage).not.toHaveBeenCalled()
  expect(chat().handoff?.remote?.active?.lastTurnId).toBe('one')
  const restored = normalizeConversationSnapshot(
    buildAgentConversationWorkspaceSnapshot(store(), null),
  )!
  useAgentStore.setState({ conversations: restored.conversations })
  const prompt = '继续，先只确认收到'
  handoff.mockResolvedValue({ target: 'codex', skipped: [] })
  async function exhaust(images = 0) {
    const two = {
      id: 'two',
      state: 'failed',
      quota: 'exhausted',
      items: [{ kind: 'user', text: prompt, images }],
    }
    readSession.mockResolvedValueOnce({ success: true, value: { session, turns: [one, two] } })
    await controller.send(prompt)
    await vi.waitFor(() => expect(chat().remoteReview).toBeUndefined())
  }
  return { startReview, readMessageImage, prompt, exhaust }
}
it('hands the Host-only card to local Codex even if a text turn exhausts after restart', async () => {
  const { startReview, readMessageImage, prompt, exhaust } = await remoteCards()
  await exhaust()
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1))
  expect(sendMessage.mock.calls[0][1]).toMatchObject({
    message: prompt,
    images: [card],
    sessionId: null,
  })
  expect(readMessageImage).toHaveBeenCalledWith(id, 'card.png')
  expect(handoff).toHaveBeenCalledWith(
    id,
    expect.objectContaining({ targets: ['codex'], returningFromHost: true }),
  )
  expect(chat().messages.filter((m) => m.role === 'user' && m.rawText === prompt)).toHaveLength(1)
  expect(chat().handoff?.remote?.active).toBeUndefined()
  expect(startReview).toHaveBeenCalledTimes(2)
  expect(startReview.mock.calls[1][0].relay.images).toBeUndefined()
})

it('preserves the order of Host history and the new failed image', async () => {
  const { exhaust } = await remoteCards()
  const latest = { ...card, id: 'latest', data: 'BAUG' }
  store().addPendingImages([latest], id)
  await exhaust(1)
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1))
  expect(sendMessage.mock.calls[0][1].images).toEqual([card, latest])
})

it.each(['unreadable', 'new draft', 'revoked', 'changed order'])(
  'does not resend after image recovery if %s',
  async (reason) => {
    const { readMessageImage, exhaust } = await remoteCards()
    readMessageImage.mockImplementationOnce(async () => {
      if (reason === 'unreadable') return { success: false }
      if (reason === 'revoked') changeHandoff(id, { remote: undefined })
      if (reason === 'changed order')
        store().updateHandoff(id, {
          handoffOrder: ['codex', 'claude-code', 'claude-local', 'codexhost'],
        })
      if (reason === 'new draft') store().setInput('保留这条草稿', id)
      return { success: true, dataUrl: 'data:image/png;base64,AQID' }
    })
    await exhaust()
    expect(readMessageImage).toHaveBeenCalledTimes(1)
    expect(handoff).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
    if (reason === 'new draft') expect(chat().input).toBe('保留这条草稿')
  },
)

it('does not drop the recovered history or cycle if local Codex also exhausts', async () => {
  const { exhaust, startReview } = await remoteCards()
  await exhaust()
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1))
  const limit = failed(chat().activeRunId!)
  store().applyRuntimeRunStatus(limit)
  await onHandoffTerminal(limit)
  expect(handoff).toHaveBeenCalledTimes(1)
  expect(startReview).toHaveBeenCalledTimes(2)
  expect(sendMessage).toHaveBeenCalledTimes(1)
  expect(chat().messages.at(-1)?.rawText).toContain('均已耗尽')
})

it('keeps the committed local binding without auto-sending over a concurrent draft', async () => {
  const { exhaust } = await remoteCards()
  handoff.mockImplementationOnce(async () => {
    store().setInput('新草稿', id)
    return { target: 'codex', skipped: [] }
  })
  await exhaust()
  expect(handoff).toHaveBeenCalledTimes(1)
  expect(chat().handoff?.remote?.active).toBeUndefined()
  expect(chat().input).toBe('新草稿')
  expect(sendMessage).not.toHaveBeenCalled()
})

it('does not use a Host-only image with an unverified provider or revisit the exhausted local slot', async () => {
  const { exhaust } = await remoteCards()
  const remote = chat().handoff!.remote!
  changeHandoff(id, { remote: { ...remote, active: { ...remote.active!, exhausted: ['codex'] } } })
  await exhaust()
  expect(handoff).not.toHaveBeenCalled()
  expect(sendMessage).not.toHaveBeenCalled()
  expect(chat().handoff?.remote?.active?.blocked).toBe('quota')
})

it('keeps Host photos across a manual switch and restart, until the first ordinary local send', async () => {
  const { readMessageImage, startReview } = await remoteCards()
  changeHandoff(id, { auto: false })
  await switchAgent(id, ['codex'])
  expect(sendMessage).not.toHaveBeenCalled()
  expect(startReview).toHaveBeenCalledTimes(1)
  expect(readMessageImage).not.toHaveBeenCalled()
  const snapshot = buildAgentConversationWorkspaceSnapshot(store(), null)
  expect(JSON.stringify(snapshot)).not.toContain('AQID')
  useAgentStore.setState({ conversations: normalizeConversationSnapshot(snapshot)!.conversations })
  const controller = createConversationRunController({ conversationId: id })
  expect((await controller.send('看下排')).status).toBe('accepted')
  expect(sendMessage.mock.calls[0][1].images).toEqual([card])
  expect(chat().messages.findLast((m) => m.role === 'user')?.resources).toBeUndefined()
  const runId = chat().activeRunId!
  const done = { ...failed(runId), status: 'succeeded' as const, errorCode: undefined }
  store().applyRuntimeRunStatus(done)
  await onHandoffTerminal(done)
  await controller.send('继续')
  expect(sendMessage.mock.calls[1][1].images).toEqual([])
  expect(readMessageImage).toHaveBeenCalledTimes(1)
})

it('manual return prioritizes new attachments without adding historical images to the draft or transcript', async () => {
  const { readMessageImage } = await remoteCards()
  await switchAgent(id, ['codex'])
  const newCard = { ...card, id: 'new', data: 'BAUG' }
  store().addPendingImages([newCard], id)
  const result = await createConversationRunController({ conversationId: id }).send('比较这两张图')
  expect(result.status).toBe('accepted')
  expect(readMessageImage).toHaveBeenCalledTimes(1)
  expect(sendMessage.mock.calls[0][1].images).toEqual([card, newCard])
  expect(window.cclinkStudio.agent.saveMessageImages).toHaveBeenLastCalledWith(id, [newCard])
  expect(
    chat()
      .messages.findLast((m) => m.role === 'user')
      ?.resources?.map((r) => r.id),
  ).toEqual(['new'])
  expect(chat().pendingImages).toEqual([])
})

it.each(['unreadable', 'edited', 'revoked'])(
  'manual return never submits a partial or stale request when %s',
  async (reason) => {
    const { readMessageImage } = await remoteCards()
    await switchAgent(id, ['codex'])
    store().setInput('确认历史图片', id)
    readMessageImage.mockImplementationOnce(async () => {
      if (reason === 'edited') store().setInput('新内容', id)
      if (reason === 'revoked') changeHandoff(id, { remote: undefined })
      return reason === 'unreadable'
        ? { success: false }
        : { success: true, dataUrl: 'data:image/png;base64,AQID' }
    })
    const result = await createConversationRunController({ conversationId: id }).send(
      '确认历史图片',
    )
    expect(result.status).toBe('failed')
    expect(sendMessage).not.toHaveBeenCalled()
    expect(chat().input).toBe(reason === 'edited' ? '新内容' : '确认历史图片')
  },
)

it('does not attach Host history to an unrelated runtime or to an explicit text-only request', async () => {
  const { readMessageImage } = await remoteCards()
  await switchAgent(id, ['codex'])
  await createConversationRunController({ conversationId: id }).send('只发文字', 'text-only-now')
  expect(sendMessage.mock.calls[0][1].images).toEqual([])
  store().finishStreamingMessage(id, chat().activeRunId!)
  handoff.mockResolvedValueOnce({ target: 'claude-local', skipped: [] })
  await switchAgent(id, ['claude-local'])
  expect(chat().handoff?.remote?.localImageIds).toBeUndefined()
  await createConversationRunController({ conversationId: id }).send('继续')
  expect(sendMessage.mock.calls[1][1].images).toEqual([])
  expect(readMessageImage).not.toHaveBeenCalled()
})

it('accepts only regular, scoped legacy, recovered, imported and copied chat IDs', async () => {
  const { ordinaryAgentChat } = await import('@shared/agent-handoff')
  const uuid = crypto.randomUUID()
  for (const name of [
    'agent-1733333333333-abcde',
    'agent-default-a09xyz',
    'codex-' + uuid,
    'agent-' + uuid,
    'codex-' + uuid + '-copy',
    'codex-' + uuid + '-copy-20',
    'codex-' + uuid + '-2',
  ])
    expect(ordinaryAgentChat(name), name).toBe(true)
  for (const name of [
    'agent-default-../../',
    'agent-bot',
    'agent-default-12345678',
    'codex-' + uuid + '-copy-0',
    'codex-' + uuid + '-owner',
    'owner-' + uuid,
    'article-publish-' + uuid,
    'remote-agent-' + uuid,
    'codex-not-a-thread',
  ])
    expect(ordinaryAgentChat(name), name).toBe(false)
})

it('restores consent only for the same imported copy and source', () => {
  prepareRemote()
  const importedFrom = { source: 'claude' as const, sessionId: 'external', lastTurnId: 't' }
  const saved = buildAgentConversationWorkspaceSnapshot(store(), null)
  const c = saved.conversations[id]
  c.importedFrom = importedFrom
  const grant = c.handoff!.remote!
  const restore = () => normalizeConversationSnapshot(saved)!.conversations[id].handoff
  expect(restore()).toBeUndefined()
  grant.imported = { source: 'claude', sessionId: 'external' }
  expect(restore()?.remote?.machine.id).toBe(grant.machine.id)
  c.importedFrom = { ...importedFrom, sessionId: 'different' }
  expect(restore()).toBeUndefined()
  c.importedFrom = undefined
  expect(restore()).toBeUndefined()
})

it('includes relevant older speech and images outside the six-message window only after consent', async () => {
  prepareRemote()
  const resource = transientMessageResources([], [card])[0]
  store().addUserMessage('图片标记', id, [resource])
  for (let i = 0; i < 80; i++)
    store().addUserMessage(i === 29 ? '灯塔代号 MK521' : ('background ' + i + ' ').repeat(75), id)
  store().addUserMessage('最近需求', id)
  const remote = { ...chat().handoff!.remote!, images: true as const }
  changeHandoff(id, { remote })
  const prompt = '灯塔代号是什么'
  const old = quotaMaterial(chat(), prompt)!
  expect(old.history).toEqual([])
  expect(old.text).not.toContain('MK521')
  changeHandoff(id, { remote: { ...remote, history: true } })
  const material = quotaMaterial(chat(), prompt)!
  expect(material.history).toEqual([resource])
  expect(material.text).toContain('保留中文')
  expect(material.text).toContain('MK521')
  expect(material.text).toContain('最近需求')
  expect(material.text.length).toBeLessThanOrEqual(16000)
  const local = buildConversationContinuity(chat(), prompt)!
  expect(local.earlierText).toContain('MK521')
  expect(local.earlierText!.length).toBeLessThanOrEqual(12000)
  const { manualReturnRefs } = await import('./remote-review')
  changeHandoff(id, { remote: { ...remote, history: true, localImageIds: [resource.id] } })
  expect(manualReturnRefs(chat(), 0)).toEqual([resource])
  const boundary = {
    ...chat().messages.at(-1)!,
    role: 'system' as const,
    id: 'workspace-binding-new',
  }
  const moved = { ...chat(), messages: [...chat().messages, boundary] }
  expect(manualReturnRefs(moved, 0)).toEqual([])
  expect(quotaMaterial(moved, prompt)!.text).not.toContain('MK521')
  expect(buildConversationContinuity(moved, prompt)?.earlierText).toBeUndefined()
})

it('skips metadata-only legacy images while retaining readable images and image-only messages', () => {
  prepareRemote()
  changeHandoff(id, { remote: { ...chat().handoff!.remote!, history: true, images: true } })
  const [image] = transientMessageResources([], [card])
  store().addUserMessage('旧图', id, [{ ...image, id: 'lost', previewDataUrl: undefined }])
  store().addUserMessage('', id, [image])
  expect(quotaMaterial(chat(), '提问')).toMatchObject({ missing: 1, history: [image] })
})

it('keeps quote-heavy history inside the remote wire budget and excludes thinking', () => {
  prepareRemote()
  changeHandoff(id, { remote: { ...chat().handoff!.remote!, history: true } })
  const message = {
    ...chat().messages.at(-1)!,
    role: 'assistant' as const,
    content: [{ type: 'thinking' as const, thinking: 'hidden123' }],
    rawText: 'hidden123',
  }
  for (let i = 0; i < 22; i++) store().addUserMessage('"'.repeat(1100), id)
  const c = { ...chat(), messages: [...chat().messages, message] }
  const material = quotaMaterial(c, '继续')!
  expect(material.text.length).toBeLessThanOrEqual(16000)
  expect(material.text).not.toContain('hidden123')
  expect(JSON.stringify(buildConversationContinuity(c, '继续'))).not.toContain('hidden123')
})

it('quotes older Host replies separately from native continuity after an extended handoff', () => {
  prepareRemote()
  for (let i = 0; i < 15; i++)
    store().addSystemMessage(i === 2 ? '灯塔返回值 951' : ('进展 ' + i).repeat(350), id, {
      origin: 'review',
    })
  expect(buildAgentSendPayload('灯塔返回值', chat()).reviewContext).not.toContain('951')
  changeHandoff(id, { remote: { ...chat().handoff!.remote!, history: true } })
  const payload = buildAgentSendPayload('灯塔返回值', chat())
  expect(payload.reviewContext).toContain('951')
  expect(payload.reviewContext!.length).toBeLessThanOrEqual(12000)
  expect(JSON.stringify(payload.continuity)).not.toContain('951')
})

it('keeps the model selected by main on handoff, including a draft restored before its first turn', async () => {
  const binding = {
    kind: 'acp',
    implementationId: 'opencode',
    selection: {
      provider: 'deepseek',
      model: 'deepseek-v4-pro',
      effort: 'off',
      id: 'agent:connection:deepseek',
      generation: 'g1',
    },
  } as const
  handoff.mockResolvedValueOnce({ target: 'opencode', skipped: [], binding })
  await switchAgent(id, ['opencode'])
  expect(chat().runtimeBinding).toEqual(binding)
  const restored = normalizeConversationSnapshot(
    buildAgentConversationWorkspaceSnapshot(store(), null),
  )!.conversations[id]
  expect(buildAgentSendPayload('继续', restored).runtimeBinding).toEqual(binding)
})
