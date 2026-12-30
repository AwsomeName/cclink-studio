import { useSettingsStore } from '../../stores/settings-store'
import type { LocalSlot } from '@shared/runtime-order'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSendMessagePayload } from '@shared/ipc/agent'
import { useAgentStore } from '../../stores/agent-store'
import {
  buildAgentConversationWorkspaceSnapshot,
  normalizeConversationSnapshot,
} from './conversation-workspace-state'
import { createConversationRunController } from './conversation-run-controller'
import { AGY_BINDING } from '@shared/agent-runtime'
import {
  canHandoff,
  changeHandoff,
  nextTargets,
  onHandoffTerminal,
  scheduleHandoff,
  startReview as requestReview,
  switchAgent,
} from './handoff'
import {
  transientMessageResources,
  buildConversationContinuity,
  buildAgentSendPayload,
} from './payload'

const id = 'agent-default'
const openCode = {
  conversationId: id,
  selection: {
    id: 'agent:connection:demo',
    provider: 'deepseek',
    generation: 'g1',
    model: 'demo',
    effort: 'default',
  },
} as const
const store = useAgentStore.getState
const chat = () => store().conversations[id]
const handoff = vi.fn()
const sendMessage = vi.fn(async (conversationId: string, payload: AgentSendMessagePayload) => ({
  success: true,
  configurationReceipt: {
    conversationId,
    runId: payload.runId,
    configurationRevision: chat().configuration.revision,
    configurationFingerprint: 'a'.repeat(64),
    runtimeSessionMode: 'new',
    skills: [],
  },
}))
function setOrder(local: LocalSlot[]) {
  useSettingsStore.setState((state) => ({
    settings: { ...state.settings, runtimeOrders: { local } },
  }))
}
beforeEach(() => {
  setOrder([])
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
it('omits handoff state on disk and carries the initial goal across several fresh native sessions', async () => {
  setOrder(['codex', 'claude-code', 'claude-local'])
  changeHandoff(id, {
    auto: true,
    openCode,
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
  expect(restored).not.toHaveProperty('handoffOrder')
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
    resendOf: run.runId,
    message: '保留中文，禁止改接口',
    runtimeBinding: { kind: 'claude-local' },
    sessionId: null,
  })
  expect(chat().messages.filter((m) => m.role === 'user')).toHaveLength(1)
})
it('replays the exact quoted message after quota exhaustion without persisting the snapshot', async () => {
  changeHandoff(id, { auto: true })
  useAgentStore.setState({ conversations: { [id]: { ...chat(), hubSource: 'org/a' } } })
  const controller = createConversationRunController({ conversationId: id })
  await controller.send('核对', {
    conversationId: id,
    source: 'org/a',
    label: '资料',
    materials: '{"page":"A"}',
  })
  const original = sendMessage.mock.calls[0][1]
  expect(original.message).toContain('{"page":"A"}')
  const run = failed(original.runId!)
  store().applyRuntimeRunStatus(run)
  await onHandoffTerminal(run)
  expect(sendMessage.mock.calls[1][1]).toMatchObject({
    resendOf: run.runId,
    message: original.message,
  })
  expect(JSON.stringify(buildAgentConversationWorkspaceSnapshot(store(), null))).not.toContain(
    'page',
  )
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
  setOrder(['agy', 'claude-local', 'codex', 'claude-code'])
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
it('replays a failed image only on slots with verified vision, and stops when no verified vision slot remains', async () => {
  changeHandoff(id, { auto: true, openCode })
  setOrder(['agy', 'codex', 'opencode', 'claude-local', 'claude-code'])
  await onHandoffTerminal(submitCard())
  expect(handoff).not.toHaveBeenCalled()
  expect(chat().pendingImages).toEqual([card])
  store().clearTransientResources(id)
  store().setInput('', id)
  setOrder(['claude-local', 'claude-code', 'codex', 'agy'])
  store().updateHandoff(id, {
    runtimeBinding: { kind: 'claude-local' },
  })
  handoff.mockResolvedValueOnce({ target: 'codex', skipped: [] })
  Object.assign(window.cclinkStudio.agent, {
    saveMessageImages: vi.fn().mockResolvedValue({ success: true, assets: [] }),
  })
  await onHandoffTerminal(submitCard())
  expect(handoff.mock.calls[0][1].targets).toEqual(['codex', 'agy'])
  expect(sendMessage).toHaveBeenCalledTimes(1)
  expect(sendMessage.mock.calls[0][1].images).toEqual([card])
})

it('restores a session left on the removed CodexHost relay to its local slot, without sending', async () => {
  const machineId = crypto.randomUUID()
  store().addSystemMessage('远端 Codex · Mac\n早期结论 R951', id, { origin: 'review' })
  for (let i = 0; i < 4; i++)
    store().addSystemMessage('远端 Codex · Mac\n进展 ' + i, id, { origin: 'review' })
  const snapshot = buildAgentConversationWorkspaceSnapshot(store(), null)
  const receipt = {
    machineId,
    name: 'Mac',
    sessionId: 'host',
    previousTurnId: 'one',
    messageId: 'm',
    automatic: true,
    digest: '0'.repeat(64),
  }
  Object.assign(snapshot.conversations[id], {
    handoffOrder: ['codexhost', 'claude-local', 'codex', 'claude-code'],
    handoff: { auto: true, remote: { machine: { id: machineId }, active: { exhausted: [] } } },
    remoteReview: receipt,
  })
  const restored = normalizeConversationSnapshot(snapshot)!
  const c = restored.conversations[id]
  expect(c.handoff).toBeUndefined()
  expect(c).not.toHaveProperty('handoffOrder')
  // An unread reply can still be queried once.
  expect(c.remoteReview).toEqual(receipt)
  expect(c.messages.at(-1)?.rawText).toContain('CodexHost 接手已移除')
  expect(buildAgentSendPayload('继续', c).reviewContext).toContain('R951')
  useAgentStore.setState({ conversations: restored.conversations })
  const again = normalizeConversationSnapshot(
    buildAgentConversationWorkspaceSnapshot(store(), null),
  )!.conversations[id]
  expect(again.messages.filter((m) => m.rawText.includes('接手已移除'))).toHaveLength(1)
  expect(sendMessage).not.toHaveBeenCalled()
})

it('sends a one-off review once, never as the conversation executor, including from project management', async () => {
  const machine = { id: crypto.randomUUID(), name: 'Mac', originKind: 'lan' as const }
  const startReview = vi.fn().mockRejectedValue(Error('IPC lost'))
  Object.assign(window.cclinkStudio, { codexHostWorkspace: { startReview } })
  useAgentStore.setState({ conversations: { [id]: { ...chat(), hubSource: 'demo/hub' } } })
  await requestReview(id, machine as never, '核对')
  expect(startReview).toHaveBeenCalledExactlyOnceWith({ machineId: machine.id, text: '核对' })
  expect(chat().remoteReview).toBeUndefined()
  expect(chat().runtimeBinding?.kind).toBe('codex')
  expect(chat().messages.at(-1)?.rawText).toContain('未重发')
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

it('relays into agy and onwards from agy when each quota runs out', async () => {
  changeHandoff(id, { auto: true })
  setOrder(['codex', 'agy', 'claude-local', 'claude-code'])
  handoff.mockResolvedValueOnce({ target: 'agy', skipped: [] })
  const first = failed(store().beginRun(id))
  store().applyRuntimeRunStatus(first)
  await onHandoffTerminal(first)
  expect(handoff.mock.calls[0][1]).toMatchObject({
    from: 'codex',
    targets: ['agy', 'claude-local', 'claude-code'],
  })
  expect(sendMessage.mock.calls[0][1].runtimeBinding).toEqual(AGY_BINDING)
  const second = failed(chat().activeRunId!)
  store().applyRuntimeRunStatus(second)
  await onHandoffTerminal(second)
  expect(handoff.mock.calls[1][1]).toMatchObject({
    from: 'agy',
    targets: ['claude-local', 'claude-code'],
  })
  expect(chat().runtimeBinding?.kind).toBe('claude-local')
  expect(sendMessage).toHaveBeenCalledTimes(2)
})

it('allows handoff in project management', () => {
  useAgentStore.setState({ conversations: { [id]: { ...chat(), hubSource: 'demo/hub' } } })
  expect(canHandoff(chat())).toBe(true)
})

it('skips unapproved OpenCode, relays an approved text turn and permits moving on manually', async () => {
  setOrder(['codex', 'opencode', 'agy'])
  expect(nextTargets(chat())).toEqual(['agy', 'claude-local', 'claude-code'])
  changeHandoff(id, { auto: true, openCode })
  const binding = { kind: 'acp', implementationId: 'opencode', selection: openCode.selection }
  handoff.mockResolvedValueOnce({ target: 'opencode', skipped: [], binding })
  const first = failed(store().beginRun(id))
  store().applyRuntimeRunStatus(first)
  await onHandoffTerminal(first)
  expect(handoff.mock.calls[0][1]).toMatchObject({
    openCode,
    quotaRunId: first.runId,
    targets: ['opencode', 'agy', 'claude-local', 'claude-code'],
  })
  expect(sendMessage.mock.calls[0][1].runtimeBinding).toEqual(binding)
  expect(nextTargets(chat())).toEqual(['agy', 'claude-local', 'claude-code'])
  const second = failed(chat().activeRunId!)
  store().applyRuntimeRunStatus(second)
  await onHandoffTerminal(second)
  expect(handoff).toHaveBeenCalledOnce()
  expect(sendMessage).toHaveBeenCalledOnce()
})

it('retains shortcut authorization checks across a scheduled single-target switch', async () => {
  changeHandoff(id, { openCode })
  const run = failed(store().beginRun(id))
  await scheduleHandoff(id, ['opencode'], false, true)
  changeHandoff(id, { openCode: undefined })
  store().applyRuntimeRunStatus(run)
  await onHandoffTerminal(run)
  expect(handoff.mock.calls[0][1]).toMatchObject({ next: true, openCode: undefined })
})
