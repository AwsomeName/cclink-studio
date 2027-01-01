import { describe, expect, it } from 'vitest'
import type { AgentConversationState } from '../../stores/agent-store'
import { workspaceRefKey, remoteWorkspaceRef } from '@shared/workspace-ref'
import { codexHostProjectActivity } from '../codexhost-workspace/codexhost-session-nodes'
import { cclinkProjectActivity } from '../cclink-remote/remote-session-rows'
import { useCclinkStore } from '../../stores/cclink-store'
import {
  localProjectActivity,
  projectStatusDot,
  projectStatusTitle,
  summarizeProjectActivity,
  getRunningProjectCounts,
  conversationNeedsAttention,
} from './project-activity'

function conversation(
  id: string,
  workspacePath: string,
  overrides: Partial<AgentConversationState> = {},
): AgentConversationState {
  const now = Date.now()
  return {
    id,
    title: id,
    surface: 'assistant-panel',
    runtime: {
      location: 'local',
      transport: 'local',
      workspaceRef: { kind: 'local', path: workspacePath },
    },
    configuration: {
      schemaVersion: 1,
      revision: 1,
      updatedAt: now,
    },
    lastRunConfigurationReceipt: null,
    messages: [],
    input: '',
    loading: false,
    backendState: 'connected',
    runStatus: 'idle',
    sessionId: null,
    streamingMessageId: null,
    lastCost: null,
    scope: { kind: 'all' },
    mountedResources: [],
    mountedSkills: [],
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    ...overrides,
    contextUsage: overrides.contextUsage ?? null,
    contextCompaction: overrides.contextCompaction ?? {
      status: 'idle',
      trigger: null,
      preTokens: null,
      postTokens: null,
      error: null,
      updatedAt: null,
    },
  }
}

describe('getRunningProjectCounts', () => {
  it('按工作区统计运行中的未归档会话', () => {
    const counts = getRunningProjectCounts({
      a: conversation('a', '/workspace/a', { loading: true, runStatus: 'starting' }),
      b: conversation('b', '/workspace/a', { runStatus: 'running' }),
      c: conversation('c', '/workspace/b', { runStatus: 'completed' }),
      d: conversation('d', '/workspace/b', { loading: true, archivedAt: Date.now() }),
    })

    expect(counts.get('/workspace/a')).toBe(2)
    expect(counts.has('/workspace/b')).toBe(false)
  })
})

it('keeps interrupted and failed conversations discoverable without counting them as running', () => {
  const interrupted = conversation('interrupted', '/a', { runStatus: 'interrupted' })
  expect(conversationNeedsAttention(interrupted)).toBe(true)
  expect(conversationNeedsAttention(conversation('failed', '/a', { runStatus: 'failed' }))).toBe(
    true,
  )
  expect(conversationNeedsAttention(conversation('done', '/a', { runStatus: 'completed' }))).toBe(
    false,
  )
  expect(conversationNeedsAttention({ ...interrupted, archivedAt: Date.now() })).toBe(false)
  expect(getRunningProjectCounts({ interrupted }).size).toBe(0)
})

it('prioritizes unseen primary replies and keeps delegated work and confirmations in the running count', () => {
  const done = { runStatus: 'completed', lastRunEventAt: 3 } as const
  const branch = { sourceId: 'a', messageId: 'm', initialTitle: 't' }
  const chats = {
    a: conversation('agent-1-a', '/p', done),
    b: conversation('agent-1-b', '/p', { ...done, delegationParentId: 'a' }),
    c: conversation('agent-1-c', '/p', { ...done, branch }),
    d: conversation('agent-1-d', '/p', { ...done, archivedAt: 1 }),
    e: conversation('internal:e', '/p', done),
    f: conversation('agent-1-f', '/p', { branch, runStatus: 'running' }),
    g: conversation('agent-1-g', '/p', { delegationParentId: 'a', loading: true }),
    h: conversation('agent-1-h', '/hub', { ...done, hubSource: 'other' }),
  }
  const totals = () =>
    summarizeProjectActivity(
      localProjectActivity(
        chats,
        [
          {
            id: 'r',
            conversationId: chats.f.id,
            toolName: 'edit',
            riskLevel: 'write',
            summary: [],
          },
        ],
        '/hub',
        'here',
      ),
    )
  expect(totals().has('/hub')).toBe(false)
  expect(totals().get('/p')).toEqual({ unread: 1, running: 2, waiting: 1 })
  expect(projectStatusTitle('p', totals().get('/p'), false)).toBe(
    'p · 1 个原生主会话待查看 · 2 个会话运行中（其中 1 个待确认）',
  )
  expect(projectStatusDot(totals().get('/p'), false)).toBe('unread')
  chats.a.viewedCompletionAt = 3
  expect(projectStatusDot(totals().get('/p'), false)).toBe('running')
  expect(projectStatusDot(totals().get('/p'), true)).toBe('unread')
  expect(projectStatusDot(undefined, false)).toBeNull()
  expect(getRunningProjectCounts(chats)).toEqual(new Map([['/p', 2]]))
})

it('uses scoped Host badges, visible handoff tips and the last verified unread result offline', () => {
  const ref = remoteWorkspaceRef({ endpointId: 'host', path: '/p', workspaceId: 'w' }, 'codexhost')
  const key = workspaceRefKey(ref)!
  const base = {
    machineId: 'host',
    workspacePath: '/p',
    title: 't',
    harness: 'codex',
    createdAt: 1,
    updatedAt: 1,
  } as const
  const sessions = [
    { ...base, id: 'old' },
    {
      ...base,
      id: 'tip',
      handoff: {
        sourceId: 'old',
        sourceHarness: 'codex',
        createdAt: 2,
        boundary: 1,
        included: 1,
        omitted: 0,
      },
    },
    { ...base, id: 'child', studioDelegated: true as const },
    { ...base, id: 'branch', branch: { sourceId: 'tip' } },
    { ...base, id: 'archive', archivedAt: 2 },
    { ...base, id: 'gone' },
    { ...base, id: 'waiting', delegation: { parentId: 'tip' } },
  ]
  const done = { state: 'completed', turnId: 't', waiting: false, preview: '' } as const
  const state = {
    workspaces: {
      [key]: {
        selectedSessionId: null,
        data: { sessions, link: 'online' as const, machineName: 'h', chatEnabled: true },
      },
    },
    links: {},
    activities: {
      old: done,
      tip: done,
      child: done,
      branch: done,
      archive: done,
      gone: { ...done, removed: true },
      waiting: { ...done, state: 'waiting-question' as const },
    },
    seenTurns: {},
  }
  const total = () => summarizeProjectActivity(codexHostProjectActivity(state, [ref])).get(key)
  expect(total()).toEqual({ unread: 1, running: 1, waiting: 1 })
  state.links = { host: 'offline' }
  expect(total()).toEqual({ unread: 1, running: 0, waiting: 0 })
  state.seenTurns = { tip: 't' }
  expect(total()).toBeUndefined()
})

it('counts only active online CCLink sessions in the same workspace and never invents unread', () => {
  const ref = remoteWorkspaceRef({ endpointId: 'host', path: '/p', workspaceId: 'w' })
  const state = {
    ...useCclinkStore.getInitialState(),
    sessions: [
      {
        id: 'c',
        serverId: 'host',
        workspacePath: '/p',
        workspaceId: 'w',
        status: 'active' as const,
        name: 's',
        createdAt: 1,
        updatedAt: 2,
        messageCount: 1,
        contextUsage: 0,
      },
    ],
  }
  const total = () =>
    summarizeProjectActivity(cclinkProjectActivity(state, [ref, { ...ref, endpointId: 'other' }]))
  expect(total().size).toBe(0)
  state.realtime = { ...state.realtime, state: 'online' }
  expect(total()).toEqual(new Map([[workspaceRefKey(ref), { unread: 0, running: 1, waiting: 0 }]]))
})
