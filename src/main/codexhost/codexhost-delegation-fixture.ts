import { vi } from 'vitest'
import type {
  CodexHostSessionChangedEvent,
  CodexHostSessionSummary,
  CodexHostSessionView,
} from '../../shared/codexhost-session'
import type { CodexHostMachine } from '../../shared/codexhost-workspace'
import {
  CodexHostDelegationService,
  type CodexHostDelegationSessionsPort,
} from './codexhost-delegation-service'
import { sessionKey } from './codexhost-session-key'
import { CodexHostSessionError } from './codexhost-session-service'

export const MAC_B = '11111111-1111-4111-8111-111111111111'
export const LINUX_C = '22222222-2222-4222-8222-222222222222'
const LOCAL_LOOP = '33333333-3333-4333-8333-333333333333'

export function createHarness(
  options: {
    wake?: import('../session-delegation/wake').DelegationWake
    notifyUnreadable?: (sessionId: string, message: string) => void
    isThisMachine?: (id: string) => boolean
  } = {},
) {
  const machines: CodexHostMachine[] = [
    { id: MAC_B, name: '副Mac-Pro', originKind: 'lan' },
    { id: LINUX_C, name: '编译机 Linux', originKind: 'https' },
    { id: LOCAL_LOOP, name: '本机测试', originKind: 'loopback' },
  ]
  const allowed = new Set<string>([MAC_B])
  const production = new Set<string>()
  const chatEnabled = new Set<string>([MAC_B, LINUX_C])
  const listeners = new Set<(event: CodexHostSessionChangedEvent) => void>()
  const pinned = new Map<string, number>()

  const views = new Map<string, CodexHostSessionView>()
  const workspaceSessions = new Map<string, CodexHostSessionSummary[]>()
  let nextSeq = 1

  const emit = (event: CodexHostSessionChangedEvent) => {
    for (const listener of listeners) listener(event)
  }

  const sessions: CodexHostDelegationSessionsPort = {
    isChatEnabled: (id) => chatEnabled.has(id),

    pinMachine: (id) => {
      pinned.set(id, (pinned.get(id) ?? 0) + 1)
      return () => {
        const next = (pinned.get(id) ?? 1) - 1
        if (next <= 0) pinned.delete(id)
        else pinned.set(id, next)
      }
    },
    ensureMachineOnline: vi.fn(async () => {}),
    listHarnesses: vi.fn(async () => [
      { id: 'codex', name: 'Codex', ready: true, verified: true },
      { id: 'claude-code', name: 'Claude Code', ready: true, verified: true },
    ]),
    listWorkspace: vi.fn(async (ref) => ({
      sessions: workspaceSessions.get(`${ref.endpointId}:${ref.path}`) ?? [],
      chatEnabled: chatEnabled.has(ref.endpointId),
      link: 'online',
    })),
    createSession: vi.fn(async ({ ref, harness, text }) => {
      const rawId = `thread-${nextSeq++}`
      const summary: CodexHostSessionSummary = {
        id: rawId,
        machineId: ref.endpointId,
        workspacePath: ref.path,
        title: text.slice(0, 30),
        harness,
        createdAt: 100,
        updatedAt: 100,
      }
      const key = sessionKey(summary)
      views.set(key, {
        session: summary,
        link: 'online',
        epoch: 'epoch-1',
        activeTurnId: 'turn-1',
        turns: [{ id: 'turn-1', state: 'running', items: [{ kind: 'user', id: 'u1', text }] }],
        interactions: [],
      })
      const wsKey = `${ref.endpointId}:${ref.path}`
      workspaceSessions.set(wsKey, [summary, ...(workspaceSessions.get(wsKey) ?? [])])
      return { ...summary, turnId: 'turn-1' }
    }),
    sendMessage: vi.fn(async ({ sessionId, text }) => {
      const view = views.get(sessionId)
      if (!view) throw new CodexHostSessionError('NOT_FOUND', '找不到会话')
      const turnId = `turn-${view.turns.length + 1}`
      view.activeTurnId = turnId
      view.turns.push({
        id: turnId,
        state: 'running',
        items: [{ kind: 'user', id: `u-${turnId}`, text }],
      })
      return { turnId }
    }),
    readSession: vi.fn(async (sessionId) => {
      const view = views.get(sessionId)
      if (!view) throw new CodexHostSessionError('NOT_FOUND', '找不到会话')
      return structuredClone(view)
    }),
    interrupt: vi.fn(async ({ sessionId }) => {
      const view = views.get(sessionId)
      if (!view) return
      view.activeTurnId = undefined
      const last = view.turns.at(-1)
      if (last) last.state = 'interrupted'
    }),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }

  const provider = {
    listMachines: () => machines,
    listProjects: vi.fn(async (machineId: string) => ({
      machineId,
      machineName: machines.find((m) => m.id === machineId)?.name ?? machineId,
      hostname: machineId === MAC_B ? 'sub-mac.local' : 'linux-c',
      version: '0.55.0',
      filesAvailable: true,
      projects: [
        { name: 'cclink-studio', path: '/Users/apple/Desktop/cclink-studio', threadCount: 2 },
        { name: 'sszz-cloud', path: '/Users/apple/work/sszz-cloud', threadCount: 1 },
      ],
    })),
    prepareOpen: vi.fn(async (_machineId: string, path: string) => ({
      ok: true as const,
      path,
      machineName: '副Mac-Pro',
      filesAvailable: true,
    })),
  }

  const hosts = {
    isCodexHostRevoked: () => false,
    revokeCodexHost: async () => {},
    getCodexHostPolicy: (id: string) => ({
      blockAi: !allowed.has(id),
      production: production.has(id),
    }),
    linkedAliasesForCodexHost: (id: string) => (id === MAC_B ? ['副Mac'] : []),
  }

  const service = new CodexHostDelegationService({
    provider: () => provider,
    sessions: () => sessions,
    hosts: () => hosts,
    ...options,
  })

  return { service, sessions, provider, allowed, production, chatEnabled, views, pinned, emit }
}
