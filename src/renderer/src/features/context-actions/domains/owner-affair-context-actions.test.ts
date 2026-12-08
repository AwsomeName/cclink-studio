import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAgentStore } from '../../../stores/agent-store'
import { useCommandStore } from '../../../stores/command-store'
import { useToastStore } from '../../../components/common/Toast'
import { useOwners } from '../../owner/owner-store'
import { affairMenuTarget, registerAffairRows } from '../../owner/owner-affair-context-surface'
import type { Affair } from '../../owner/affair'
import { useContextActionDiagnosticsStore } from '../context-action-diagnostics'
import { ownerAffairCommands } from './owner-affair-context-actions'

const command = ownerAffairCommands[0]
const get = vi.fn<(id: string) => Promise<Affair>>()
const initialAgent = useAgentStore.getState()
const initialOwners = useOwners.getState()
const initialCommands = useCommandStore.getState()
const rows: Affair[] = ['a', 'b', 'c', 'd'].map((id) => ({
  id,
  ownerId: 'bot',
  title: id,
  goal: id,
  sources: [],
  confirmed: false,
  updated: 1,
  attempt: null,
  run: null,
  issue: '',
  result: null,
  method: null,
}))
let unregister: () => void
const target = () =>
  affairMenuTarget(
    'test',
    rows.map((row) => row.id),
  )
const execute = (t: ReturnType<typeof target>) =>
  useCommandStore.getState().executeCommand(command.id, { source: 'context-menu', target: t })

beforeEach(() => {
  useCommandStore.getState().registerCommands(ownerAffairCommands)
  useOwners.setState({ items: rows })
  unregister = registerAffairRows('test', rows)
  vi.stubGlobal('requestAnimationFrame', vi.fn())
  vi.stubGlobal('window', { cclinkStudio: { ownerDirectories: { get } } })
  get.mockReset().mockImplementation(async (id) => rows.find((r) => r.id === id)!)
})
afterEach(() => {
  unregister()
  useOwners.setState(initialOwners, true)
  useAgentStore.setState(initialAgent, true)
  useCommandStore.setState(initialCommands, true)
  vi.unstubAllGlobals()
})

it('mounts only the remaining visible and still assigned ids, preserving the current draft', async () => {
  const t = target()
  unregister()
  unregister = registerAffairRows('test', rows.slice(0, 3))
  get.mockImplementation(async (id) => {
    if (id === 'b') throw Error('removed')
    const row = rows.find((r) => r.id === id)!
    return id === 'c' ? { ...row, ownerId: 'other' } : row
  })
  const agent = useAgentStore.getState()
  agent.setInput('draft', agent.activeConversationId)
  const previous = useAgentStore.getState().conversations[agent.activeConversationId]
  for (let i = 0; i < 2; i++) expect(await execute(t)).toEqual({ ok: true })
  const chat = useAgentStore.getState().conversations[agent.activeConversationId]
  expect(chat.mountedResources).toEqual([
    {
      id: 'owner-affair:a',
      kind: 'owner-affair',
      label: '交办引用',
      ref: { type: 'owner-affair', affairId: 'a' },
    },
  ])
  expect(chat.input).toBe('draft')
  expect(chat.messages).toEqual(previous.messages)
  expect(useToastStore.getState().message).toContain('3 件交办已删除')
  expect(useContextActionDiagnosticsStore.getState().events.at(-1)?.kind).toBe('stale-target')
})
it('invalidates an in-flight command when its surface disappears', async () => {
  const pending = execute(target())
  unregister()
  expect(await pending).toMatchObject({ ok: false, reason: 'stale-target' })
})
it('does not redirect an in-flight selection to a newly active conversation', async () => {
  const pending = execute(target())
  useAgentStore.setState({ activeConversationId: 'another' })
  expect(await pending).toMatchObject({ ok: false, reason: 'stale-target' })
})
it('respects the existing sending boundary of a different Bot desk', async () => {
  useAgentStore.setState({ activeConversationId: 'owner-desk-other' })
  await execute(target())
  expect(useToastStore.getState().message).toContain('4 件不属于当前 Bot')
})
