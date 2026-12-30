import { afterEach, beforeEach, expect, it } from 'vitest'
import { NATIVE_CODEX_OPTION } from '@shared/codexhost-session'
import {
  hostOrder,
  localOrder,
  textOrder,
  moveSlot,
  type RuntimeOrders,
} from '@shared/runtime-order'
import { useOpenCodeStatusStore } from '../../stores/opencode-status-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useAgentStore } from '../../stores/agent-store'
import { useRuntimeQuotaStore } from '../runtime-quota/runtime-quota-store'
import { hostRuntimeDefault } from '../codexhost-workspace/host-runtime-default'
import { normalizeConversationSnapshot } from './conversation-workspace-state'
import { createAgentConversationState } from './conversation-state'

const saved: RuntimeOrders = {
  local: ['agy', 'claude-code', 'claude-local', 'codex'],
  hosts: { a: ['claude-code', 'antigravity', 'codex'], b: ['antigravity', 'codex', 'claude-code'] },
}
beforeEach(() => {
  useSettingsStore.setState((state) => ({ settings: { ...state.settings, runtimeOrders: saved } }))
})
afterEach(() => {
  useOpenCodeStatusStore.setState(useOpenCodeStatusStore.getInitialState(), true)
  useSettingsStore.setState(useSettingsStore.getInitialState(), true)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useRuntimeQuotaStore.setState(useRuntimeQuotaStore.getInitialState(), true)
})

it('preserves defaults and hidden positions, and normalizes old or repeated ids', () => {
  expect(localOrder()).toEqual(['codex', 'claude-local', 'agy', 'claude-code', 'opencode'])
  expect(localOrder(saved)).toEqual([...saved.local!, 'opencode'])
  expect(textOrder({ local: ['opencode', ...saved.local!] })).toEqual(saved.local)
  expect(hostOrder(saved, 'new')).toEqual(['codex', 'claude-code', 'antigravity'])
  expect(moveSlot(localOrder(), ['codex', 'agy', 'claude-code'], 'agy', 0)).toEqual([
    'agy',
    'claude-local',
    'codex',
    'claude-code',
    'opencode',
  ])
  expect(localOrder({ local: ['agy', 'agy'] })).toEqual([
    'agy',
    'codex',
    'claude-local',
    'claude-code',
    'opencode',
  ])
})

it('uses one local order for new projects, empty snapshots and last-session replacements', () => {
  const state = useAgentStore.getState
  const active = () => state().conversations[state().activeConversationId]
  for (const path of ['/one', '/two']) {
    state().hydrateFromWorkspaceState(null, { workspaceRef: { kind: 'local', path } })
    expect(active().runtimeBinding).toMatchObject({ implementationId: 'agy' })
    const previous = active()
    state().markAsWorkConversation(previous.id, previous.runtime)
    expect(active().id).not.toBe(previous.id)
    expect(active().runtimeBinding).toMatchObject({ implementationId: 'agy' })
    const snapshot = normalizeConversationSnapshot(
      { conversations: {}, conversationOrder: [] },
      { kind: 'local', path },
    )
    expect(snapshot!.conversations[snapshot!.activeConversationId].runtimeBinding).toMatchObject({
      implementationId: 'agy',
    })
  }
  expect(
    createAgentConversationState(undefined, { hubSource: 'hub' }).runtimeBinding,
  ).toMatchObject({
    implementationId: 'agy',
  })
  expect(createAgentConversationState('owner-desk-bot').runtimeBinding).toEqual({ kind: 'codex' })
})

it('does not disqualify pending checks, replace manual bindings or revisit a draft after sorting', () => {
  useRuntimeQuotaStore.setState({ busy: new Set(['this-machine']) })
  const state = useAgentStore.getState
  const draft = state().createConversation()
  const explicit = state().createConversation({ runtimeBinding: { kind: 'codex' } })
  expect(state().conversations[draft].runtimeBinding).toMatchObject({ implementationId: 'agy' })
  expect(state().conversations[explicit].runtimeBinding).toEqual({ kind: 'codex' })
  useRuntimeQuotaStore.setState({
    board: {
      nodes: [
        {
          source: 'local',
          runtimes: [
            { runtimeId: 'antigravity', observedAt: 1, status: 'not-logged-in', accounts: [] },
          ],
        },
      ],
    } as never,
  })
  const fallback = state().createConversation()
  expect(state().conversations[fallback].runtimeBinding).toEqual({ kind: 'claude-local' })
  expect(state().conversations[fallback].defaultRuntimeNotice).toContain('未登录，已顺延')
  useSettingsStore.setState({ settings: useSettingsStore.getInitialState().settings })
  expect(state().conversations[draft].runtimeBinding).toMatchObject({ implementationId: 'agy' })
})

it.each([
  ['anthropic', 'Claude', 'claude-local', '本机 Claude'],
  ['glm', 'GLM', 'codex', 'Codex'],
] as const)(
  'uses the menu names for a skipped %s Studio Key and the chosen slot',
  (provider, name, next, label) => {
    useSettingsStore.setState(({ settings }) => ({
      settings: { ...settings, provider, runtimeOrders: { local: ['claude-code', next] } },
    }))
    const draft = createAgentConversationState()
    expect(draft.runtimeBinding).toEqual({ kind: next })
    expect(draft.defaultRuntimeNotice).toBe(
      '首位 ' + name + '（Studio Key） 需授权，已顺延至 ' + label,
    )
  },
)

it('waits for a remote probe, skips unverified or unavailable choices, and keeps each machine separate', () => {
  const options = [
    NATIVE_CODEX_OPTION,
    { id: 'claude-code', name: 'Claude Code', ready: true, verified: false },
    { id: 'antigravity', name: 'agy', ready: true, verified: true },
  ]
  expect(hostRuntimeDefault(saved, 'a', options, false, 'idle').reason).toBe('离线')
  expect(hostRuntimeDefault(saved, 'a', [NATIVE_CODEX_OPTION], true, 'loading').harness).toBe(
    'claude-code',
  )
  expect(hostRuntimeDefault(saved, 'a', options, true, 'done')).toMatchObject({
    harness: 'antigravity',
    reason: '未验证',
  })
  expect(hostRuntimeDefault(saved, 'a', [NATIVE_CODEX_OPTION], true, 'failed')).toMatchObject({
    harness: 'codex',
    reason: '状态未知',
  })
  options[1] = { ...options[1], verified: true }
  expect(hostRuntimeDefault(saved, 'a', options, true, 'done').harness).toBe('claude-code')
  expect(hostRuntimeDefault(saved, 'b', options, true, 'done').harness).toBe('antigravity')
})

const selection = {
  id: 'agent:connection:demo',
  provider: 'deepseek',
  generation: 'g1',
  model: 'demo',
  effort: 'default',
} as const
const ready: import('@shared/opencode').OpenCodeStatus = {
  version: '1',
  configured: true,
  model: selection.model,
  selection,
  models: ['demo'],
  effort: 'default',
  active: false,
}
function order(local: RuntimeOrders['local']) {
  useSettingsStore.setState(({ settings }) => ({
    settings: { ...settings, runtimeOrders: { local } },
  }))
}

it('pins the preferred OpenCode connection only for an explicit first choice, never as a fallback', () => {
  useOpenCodeStatusStore.setState({ status: ready })
  order(['opencode', 'codex'])
  expect(createAgentConversationState().runtimeBinding).toEqual({
    kind: 'acp',
    implementationId: 'opencode',
    selection,
  })
  order(['claude-code', 'opencode', 'codex'])
  expect(createAgentConversationState()).toMatchObject({
    runtimeBinding: { kind: 'codex' },
    defaultRuntimeNotice: expect.stringContaining('需授权，已顺延至 Codex'),
  })
})

it.each([
  [{ version: undefined }, '未安装'],
  [{ configured: false }, '未关联密钥'],
  [{ model: undefined }, '未选模型'],
] as const)('explains an unavailable first OpenCode slot (%s)', (patch, reason) => {
  useOpenCodeStatusStore.setState({ status: { ...ready, ...patch } })
  order(['opencode', 'claude-local'])
  const draft = createAgentConversationState()
  expect(draft.runtimeBinding).toEqual({ kind: 'claude-local' })
  expect(draft.defaultRuntimeNotice).toContain(reason + '，已顺延至 本机 Claude')
})
