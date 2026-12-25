import { describe, expect, it, vi } from 'vitest'
import { projectSnapshot } from './codexhost-session-projection'
import { SessionOpenCoordinator } from '../agent/session-open-coordinator'
import { agentIpcEvents } from '../../shared/ipc/agent'

describe('codexhost new-session projection', () => {
  const baseHints = {
    reasons: new Map(),
    stopping: new Set<string>(),
  }

  it('extracts [[CCLINK_NEW_SESSION:...]] and strips it cleanly from visible text', () => {
    const payload = JSON.stringify({
      title: 'Claude SDK 评估',
      prompt: '检查主进程对 @anthropic-ai/claude-agent-sdk 的引用',
      send: true,
      harness: 'antigravity',
    })
    const projected = projectSnapshot(
      {
        cursor: { epoch: 'ep-1' },
        turnsPage: {
          data: [
            {
              id: 'turn-1',
              status: 'completed',
              items: [
                {
                  id: 'u-1',
                  type: 'userMessage',
                  content: [{ type: 'text', text: '新开一个会话讨论 claude-agent-sdk' }],
                },
                {
                  id: 'a-1',
                  type: 'agentMessage',
                  text: `已为你新开会话。\n[[CCLINK_NEW_SESSION:${payload}]]`,
                },
              ],
            },
          ],
        },
        pendingInteractions: [],
      },
      baseHints,
    )

    expect(projected.turns[0]?.items[1]).toMatchObject({
      kind: 'assistant',
      text: '已为你新开会话。',
    })
    expect(projected.newSession).toEqual({
      title: 'Claude SDK 评估',
      prompt: '检查主进程对 @anthropic-ai/claude-agent-sdk 的引用',
      send: true,
      harness: 'antigravity',
    })
  })

  it('strips both [[CCLINK_NEW_SESSION:...]] and [[CCLINK_NEXT:...]] regardless of trailing order', () => {
    const payload = JSON.stringify({
      title: '架构讨论',
      prompt: '整理重构边界',
      send: false,
    })
    const projected = projectSnapshot(
      {
        cursor: { epoch: 'ep-1' },
        turnsPage: {
          data: [
            {
              id: 'turn-2',
              status: 'completed',
              items: [
                {
                  id: 'a-2',
                  type: 'agentMessage',
                  text: `好的，已准备好草稿。\n[[CCLINK_NEW_SESSION:${payload}]]\n[[CCLINK_NEXT:继续检查其他模块]]`,
                },
              ],
            },
          ],
        },
        pendingInteractions: [],
      },
      baseHints,
    )

    expect(projected.turns[0]?.items[0]).toMatchObject({
      kind: 'assistant',
      text: '好的，已准备好草稿。',
    })
    expect(projected.newSession).toEqual({
      title: '架构讨论',
      prompt: '整理重构边界',
      send: false,
    })
    expect(projected.suggestion).toBe('继续检查其他模块')
  })

  it('holds incomplete trailing marker while turn is running without leaking JSON', () => {
    const projected = projectSnapshot(
      {
        cursor: { epoch: 'ep-1' },
        activeTurnId: 'turn-3',
        turnsPage: {
          data: [
            {
              id: 'turn-3',
              status: 'inProgress',
              items: [
                {
                  id: 'a-3',
                  type: 'agentMessage',
                  text: '正在为你新开会话。\n[[CCLINK_NEW_SESSION:{"title":"半截',
                },
              ],
            },
          ],
        },
        pendingInteractions: [],
      },
      baseHints,
    )

    expect(projected.turns[0]?.items[0]).toMatchObject({
      kind: 'assistant',
      text: '正在为你新开会话。',
    })
    expect(projected.newSession).toBeUndefined()
  })
})

describe('SessionOpenCoordinator', () => {
  it('sends IPC request and resolves when renderer acknowledges', async () => {
    let sentPayload: { requestId: string } | undefined
    const send = vi.fn((_channel: string, payload: { requestId: string }) => {
      sentPayload = payload
    })
    const coordinator = new SessionOpenCoordinator({
      getWindow: () => ({ isDestroyed: () => false, webContents: { send } }) as never,
      timeoutMs: 2_000,
    })

    const pending = coordinator.requestOpenSession({
      workspaceKind: 'codexhost',
      workspaceKey: 'codexhost://m1/%2Fw%2Fproj',
      sourceConversationId: 'sess-1',
      title: '新讨论',
      prompt: '讨论 SDK 方案',
      send: true,
      focus: true,
    })

    expect(send).toHaveBeenCalledWith(agentIpcEvents.openSessionRequest, expect.any(Object))
    expect(sentPayload?.requestId).toBeTruthy()

    coordinator.resolveOpenSession({
      requestId: sentPayload!.requestId,
      ok: true,
      mode: 'started',
      sessionId: 'sess-2',
      focused: true,
    })

    await expect(pending).resolves.toMatchObject({
      ok: true,
      mode: 'started',
      sessionId: 'sess-2',
      focused: true,
    })
  })

  it('returns WINDOW_UNAVAILABLE when no active window exists or on dispose', async () => {
    const missing = new SessionOpenCoordinator({ getWindow: () => null })
    await expect(
      missing.requestOpenSession({
        workspaceKind: 'local',
        workspaceKey: '/proj',
        sourceConversationId: 'c1',
        send: false,
        focus: true,
      }),
    ).resolves.toMatchObject({ ok: false, code: 'WINDOW_UNAVAILABLE' })

    const send = vi.fn()
    const active = new SessionOpenCoordinator({
      getWindow: () => ({ isDestroyed: () => false, webContents: { send } }) as never,
      timeoutMs: 10_000,
    })
    const pending = active.requestOpenSession({
      workspaceKind: 'local',
      workspaceKey: '/proj',
      sourceConversationId: 'c1',
      send: false,
      focus: true,
    })
    active.dispose()
    await expect(pending).resolves.toMatchObject({ ok: false, code: 'WINDOW_UNAVAILABLE' })
  })
})
