import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { handoffBinding, type HandoffKind } from '@shared/agent-handoff'
import { localWorkspaceRef, remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useToastStore } from '../../../components/common/Toast'
import { useAgentStore } from '../../../stores/agent-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { useUIStore } from '../../../stores/ui-store'
import {
  beginWorkspaceStateRestore,
  endWorkspaceStateRestore,
} from '../../../utils/workspace-state'
import { sessionPinKey } from '../../agent-conversations/session-pins'
import { useSessionGroupExpansion } from '../../agent-conversations/session-group-view'
import { createConversationRuntimeForWorkspace } from '../../agent-conversations/view-model'
import { useCodexHostSessionStore } from '../../codexhost-workspace/codexhost-session-store'
import type { CommandContext } from '../context-target'
import { createCodexHostThreadContextCommands } from './codexhost-thread-context-actions'
import { createThreadContextCommands } from './thread-context-actions'
import { sessionCommands } from './session-menu'

const local = localWorkspaceRef('/sessions')
const remote = remoteWorkspaceRef(
  { endpointId: 'host', workspaceId: 'project', path: '/sessions' },
  'codexhost',
)
const parentTitle = '123456789🚀父会话'
const marks = () => useUIStore.getState().independentSessions
const undo = () => useToastStore.getState().action!.run
function seed(
  kind: 'thread' | 'codexhost-thread',
  harness: HandoffKind = 'codex',
  segment = 'task',
) {
  const host = kind === 'codexhost-thread'
  const workspace = host ? remote : local
  const workspaceKey = workspaceRefKey(workspace)!
  useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
  const runtime = createConversationRuntimeForWorkspace(local)
  const state = useAgentStore.getState()
  for (const id of ['parent', 'task'])
    state.createConversation({ id, runtime, runtimeBinding: handoffBinding(harness) })
  state.renameConversation('parent', parentTitle)
  state.projectDelegation('task', 'parent', 'delegate/test')
  useAgentStore.setState((s) => ({
    conversations: {
      ...s.conversations,
      task: { ...s.conversations.task, loading: true, activeRunId: 'running' },
    },
  }))
  const base = {
    machineId: remote.endpointId,
    workspacePath: remote.path,
    createdAt: 1,
    updatedAt: 2,
    harness: 'codex',
  }
  const sessions = [
    { ...base, id: 'parent', title: parentTitle },
    { ...base, id: 'old', title: '旧段', delegation: { parentId: 'parent' } },
    {
      ...base,
      id: 'task',
      title: '当前段',
      handoff: {
        sourceId: 'old',
        sourceHarness: 'codex',
        createdAt: 20,
        included: 1,
        boundary: 1,
        omitted: 0,
      },
    },
  ]
  if (host)
    useCodexHostSessionStore.setState({
      workspaces: {
        [workspaceKey]: {
          selectedSessionId: null,
          data: { link: 'offline', machineName: 'm', chatEnabled: true, sessions },
        },
      },
      updateSession: vi.fn(),
    })
  const target = host
    ? { kind: 'codexhost-thread' as const, workspaceKey, sessionId: segment }
    : { kind: 'thread' as const, workspaceKey, conversationId: 'task' }
  const context: CommandContext = { source: 'toolbar', target }
  const commands = host ? createCodexHostThreadContextCommands() : createThreadContextCommands()
  const promote = commands.find((c) => c.id === sessionCommands[kind].promote)!
  const putBack = commands.find((c) => c.id === sessionCommands[kind].putBack)!
  const keys = (host ? ['old', 'task'] : ['task']).map((id) => sessionPinKey(workspace, id))
  return { context, promote, putBack, keys }
}

beforeEach(() => {
  vi.stubGlobal('window', { dispatchEvent: vi.fn() })
})
afterEach(() => {
  useToastStore.getState().dismiss()
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useUIStore.setState(useUIStore.getInitialState(), true)
  useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useSessionGroupExpansion.setState(useSessionGroupExpansion.getInitialState(), true)
  vi.unstubAllGlobals()
})

it.each(['thread', 'codexhost-thread'] as const)(
  'moves and undoes both directions for %s',
  (kind) => {
    const { context, promote, putBack, keys } = seed(kind)
    expect(promote.visible!(context)).toBe(true)
    expect(putBack.visible!(context)).toBe(false)
    promote.action(context)
    expect(useSessionGroupExpansion.getState().moved).toBe(keys[0])
    expect(useToastStore.getState().message).toContain('提级为独立会话')
    expect(Object.keys(marks())).toEqual(keys)
    expect(promote.visible!(context)).toBe(false)
    expect(() => promote.action(context)).toThrow()
    expect(putBack.visible!(context)).toBe(true)
    expect(putBack.enabled!(context)).toBe(true)
    expect(putBack.contextLabel!(context)).toBe('放回「123456789🚀…」下')
    undo()()
    expect(marks()).toEqual({})
    expect(useSessionGroupExpansion.getState().expanded).toEqual({})
    promote.action(context)
    const parentKey = sessionPinKey(kind === 'thread' ? local : remote, 'parent')
    useSessionGroupExpansion.getState().setExpanded(parentKey, false)
    putBack.action(context)
    expect(marks()).toEqual({})
    expect(useSessionGroupExpansion.getState().expanded).toEqual({ [parentKey]: false })
    expect(() => putBack.action(context)).toThrow()
    undo()()
    expect(Object.keys(marks())).toEqual(keys)
    if (kind === 'codexhost-thread')
      expect(useCodexHostSessionStore.getState().updateSession).not.toHaveBeenCalled()
  },
)

it('uses every handoff segment when invoked from the original segment offline', () => {
  const { context, promote, putBack, keys } = seed('codexhost-thread', 'codex', 'old')
  promote.action(context)
  expect(Object.keys(marks())).toEqual(keys)
  expect(marks()[keys[0]]).toEqual(marks()[keys[1]])
  putBack.action(context)
  expect(marks()).toEqual({})
})

it.each(['agy', 'codex', 'claude-local', 'claude-code', 'opencode'] as const)(
  'preserves the live %s conversation and execution state',
  (harness) => {
    const { promote, context } = seed('thread', harness)
    const before = useAgentStore.getState().conversations.task
    const updatedAt = before.updatedAt
    const archiveConversation = vi.fn()
    const stopStreamingMessage = vi.fn()
    useAgentStore.setState({ archiveConversation, stopStreamingMessage })
    promote.action(context)
    expect(useAgentStore.getState().conversations.task).toBe(before)
    expect(before).toMatchObject({
      activeRunId: 'running',
      delegationParentId: 'parent',
      delegationWorktree: 'delegate/test',
      updatedAt,
    })
    expect(archiveConversation).not.toHaveBeenCalled()
    expect(stopStreamingMessage).not.toHaveBeenCalled()
  },
)

it.each(['archived', 'missing'])(
  'explains a %s parent on both menus and rejects stale undo',
  async (reason) => {
    const { promote, context, putBack } = seed('thread')
    promote.action(context)
    const archived = reason === 'archived'
    const state = useAgentStore.getState()
    if (archived)
      useAgentStore.setState({
        conversations: {
          ...state.conversations,
          parent: { ...state.conversations.parent, archivedAt: 42 },
        },
      })
    else useAgentStore.setState({ conversationOrder: ['task'] })
    expect(putBack.visible!(context)).toBe(true)
    expect(putBack.contextLabel!(context)).toBe('放回原父会话')
    expect(putBack.enabled!(context)).toEqual({
      enabled: false,
      reason: archived ? '原父会话已归档' : '原父会话不在当前列表',
    })
    if (context.target?.kind !== 'thread') throw Error()
    expect(
      putBack.enabled!({ ...context, target: { ...context.target, surface: 'project-dock' } }),
    ).toEqual({ enabled: false, reason: archived ? '已归档' : '不在列表' })
    expect(() => putBack.action(context)).toThrow()
    undo()()
    await vi.waitFor(() => expect(useToastStore.getState().message).toBe('会话层级已变化，未撤销'))
    useAgentStore.setState(state)
    expect(putBack.enabled!(context)).toBe(true)
  },
)

it('guards against restoration, workspace drift, and stale marks', async () => {
  const { context, promote, keys } = seed('thread')
  const reject = () => {
    expect(promote.visible!(context)).toBe(false)
    expect(() => promote.action(context)).toThrow()
    expect(marks()).toEqual({})
  }
  beginWorkspaceStateRestore()
  try {
    reject()
  } finally {
    endWorkspaceStateRestore()
  }
  useWorkspaceStore.setState({ committing: true })
  reject()
  useWorkspaceStore.setState({ committing: false, activeWorkspaceRef: remote })
  reject()
  useWorkspaceStore.setState({ activeWorkspaceRef: local })
  promote.action(context)
  const stale = undo()
  useUIStore.getState().setIndependentSessions(keys, 123)
  stale()
  await vi.waitFor(() => expect(useToastStore.getState().message).toBe('会话层级已变化，未撤销'))
  useWorkspaceStore.setState((s) => ({ generation: s.generation + 2 }))
  stale()
  await vi.waitFor(() =>
    expect(useToastStore.getState().message).toBe('项目已切换，请在原项目中操作'),
  )
  expect(marks()[keys[0]]).toBe(123)
})

it('uses the latest parent, rejects an obsolete return undo and hides passive orphans', async () => {
  const { context, promote, putBack } = seed('thread')
  const agent = useAgentStore.getState()
  agent.projectDelegation('task', 'missing')
  expect(promote.visible!(context)).toBe(false)
  expect(putBack.visible!(context)).toBe(false)
  agent.projectDelegation('task', 'parent')
  promote.action(context)
  agent.createConversation({ id: 'new', runtime: createConversationRuntimeForWorkspace(local) })
  agent.renameConversation('new', '新父会话')
  agent.projectDelegation('task', 'new')
  expect(putBack.contextLabel!(context)).toBe('放回「新父会话」下')
  putBack.action(context)
  expect(useSessionGroupExpansion.getState().expanded).toEqual({})
  agent.projectDelegation('task', 'parent')
  undo()()
  await vi.waitFor(() => expect(useToastStore.getState().message).toBe('会话层级已变化，未撤销'))
  expect(marks()).toEqual({})
})
