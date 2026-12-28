import { parseRelocationPrepare, parseRelocationCommit, parseRelocationAbort } from './editor'
import { describe, expect, it } from 'vitest'
import {
  parseAgentCompleteEvent,
  parseAgentConfirmationRequest,
  parseAgentConfirmationsInvalidated,
  parseAgentErrorEvent,
  parseAgentExternalRunEvent,
  parseAgentRunStatusEvent,
  parseAgentStreamEvent,
} from './agent'
import { parseAuthSessionEvent } from './auth'
import {
  parseCclinkImageUploadProgressEvent,
  parseCclinkRealtimeEvent,
  parseCclinkRealtimeStatusEvent,
} from './cclink'
import {
  parseBrowserActionLogChangedPayload,
  parseBrowserContextAgentRequest,
  parseBrowserDownloadChangedPayload,
  parseBrowserFindResultPayload,
  parseBrowserShortcutHelpInputPayload,
  parseBrowserFindShortcutTriggeredPayload,
  parseBrowserNativeContextMenuOpenedPayload,
  parseBrowserOpenTabRequest,
  parseBrowserPageMetaChangedPayload,
  parseBrowserPopupCreatedPayload,
  parseBrowserRuntimeTabClosedPayload,
  parseBrowserTaskChangedPayload,
  parseBrowserUrlChangedPayload,
  parseBrowserViewStateChangedPayload,
} from './browser'
import { isBoundedIpcEventPayload } from './event-payload'
import { parseFsWatchDirEvent } from './fs'
import { parseShortcutCaptureInputEvent } from './window'
import { parseMediaProjectsChangedEvent } from '../media-production/media-project-contract'
import { parseScheduledTasksChangedEvent } from '../scheduled-task/scheduled-task-contract'

describe('preload event payload parsers', () => {
  it('checks every relocation event including nested companion paths and payload limits', () => {
    const prep = {
      id: 'prepare',
      workspacePath: '/a',
      sourcePaths: ['/a/f'],
      targetPaths: ['/a/g'],
    }
    expect(parseRelocationPrepare(prep)).toEqual(prep)
    for (const sourcePaths of [[], Array(201).fill('/a'), ['bad\0'], ['p'.repeat(4097)]])
      expect(parseRelocationPrepare({ ...prep, sourcePaths })).toBeNull()
    const move = { sourcePath: '/a/f', targetPath: '/a/g' }
    const commit = {
      id: 'commit',
      operationId: 'op',
      workspacePath: '/a',
      moves: [move],
      relocatedMarkdownTargets: [],
    }
    expect(parseRelocationCommit(commit)).toMatchObject(commit)
    expect(
      parseRelocationCommit({
        ...commit,
        moves: [{ ...move, companionMoves: [{ ...move, sourcePath: 'bad\0' }] }],
      }),
    ).toBeNull()
    expect(
      parseRelocationCommit({ ...commit, relocatedMarkdownTargets: Array(201).fill('x') }),
    ).toBeNull()
    expect(parseRelocationAbort({ lockId: 'lock', reason: 'finished' })).toBeTruthy()
    expect(parseRelocationAbort({ lockId: '', reason: 'finished' })).toBeNull()
  })

  it('bounds nested event structures without copying payloads', () => {
    const payload = { nested: { value: 'ok' } }
    expect(isBoundedIpcEventPayload(payload)).toBe(true)
    expect(isBoundedIpcEventPayload({ value: 'x'.repeat(101) }, { maxStringLength: 100 })).toBe(
      false,
    )
    expect(isBoundedIpcEventPayload({ value: Number.POSITIVE_INFINITY })).toBe(false)
  })

  it('accepts valid Auth sessions and rejects malformed or oversized users', () => {
    const session = {
      loggedIn: true,
      user: {
        id: 'user-1',
        nickname: 'User',
        avatarUrl: '',
        phone: null,
        loginMethod: 'phone' as const,
        lastLoginAt: 1,
      },
    }
    expect(parseAuthSessionEvent(session)).toBe(session)
    expect(parseAuthSessionEvent({ ...session, accountOnly: true })?.accountOnly).toBe(true)
    expect(parseAuthSessionEvent({ ...session, accountOnly: 'false' })).toBeNull()
    expect(parseAuthSessionEvent({ loggedIn: true, user: { id: 'user-1' } })).toBeNull()
    expect(
      parseAuthSessionEvent({ ...session, user: { ...session.user, nickname: 'x'.repeat(513) } }),
    ).toBeNull()
  })

  it('checks the core discriminants and bounds for every Agent event', () => {
    const stream = { type: 'assistant', conversationId: 'conversation-1' }
    const complete = {
      subtype: 'success',
      is_error: false,
      duration_ms: 1,
      session_id: 'session-1',
      total_cost_usd: 0,
    }
    const error = { message: 'failed', operation: 'message' as const }
    const run = {
      conversationId: 'conversation-1',
      runId: 'run-1',
      status: 'running' as const,
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 1,
      completedAt: null,
    }
    const confirmation = {
      id: 'confirmation-1',
      toolName: 'terminal.execute',
      summary: [{ label: '内容', value: '命令内容已隐藏' }],
      riskLevel: 'write' as const,
    }
    expect(parseAgentStreamEvent(stream)).toBe(stream)
    expect(parseAgentCompleteEvent(complete)).toBe(complete)
    expect(parseAgentErrorEvent(error)).toBe(error)
    expect(parseAgentRunStatusEvent(run)).toBe(run)
    expect(parseAgentConfirmationRequest(confirmation)).toBe(confirmation)
    expect(
      parseAgentConfirmationRequest({
        ...confirmation,
        summary: Array.from({ length: 11 }, (_, index) => ({
          label: `CAD 参数 ${index + 1}`,
          value: String(index + 1),
        })),
      }),
    ).not.toBeNull()
    expect(
      parseAgentConfirmationRequest({
        ...confirmation,
        summary: Array.from({ length: 17 }, (_, index) => ({
          label: `参数 ${index + 1}`,
          value: String(index + 1),
        })),
      }),
    ).toBeNull()
    expect(parseAgentStreamEvent({ type: 'x', nested: 'x'.repeat(1_000_001) })).toBeNull()
    expect(parseAgentCompleteEvent({ subtype: 'success' })).toBeNull()
    expect(parseAgentErrorEvent({ message: 42 })).toBeNull()
    expect(parseAgentRunStatusEvent({ ...run, status: 'unknown' })).toBeNull()
    expect(
      parseAgentConfirmationRequest({ ...confirmation, params: { command: 'pwd' } }),
    ).toBeNull()
  })

  it('validates confirmations-invalidated events and drops malformed payloads', () => {
    const event = { ids: ['confirmation-1', 'confirmation-2'], reason: '权限模式已切换' }
    expect(parseAgentConfirmationsInvalidated(event)).toBe(event)
    expect(parseAgentConfirmationsInvalidated({ ids: [], reason: 'x' })).toBeNull()
    expect(parseAgentConfirmationsInvalidated({ ids: 'confirmation-1', reason: 'x' })).toBeNull()
    expect(parseAgentConfirmationsInvalidated({ ids: [42], reason: 'x' })).toBeNull()
    expect(parseAgentConfirmationsInvalidated({ ids: ['a'], reason: '' })).toBeNull()
    expect(parseAgentConfirmationsInvalidated({ ids: ['a'], reason: 'x'.repeat(513) })).toBeNull()
    expect(
      parseAgentConfirmationsInvalidated({
        ids: Array.from({ length: 201 }, () => 'id'),
        reason: 'x',
      }),
    ).toBeNull()
  })

  it('checks all Browser events exposed by the main and auxiliary preload bridges', () => {
    const runtimeIdentity = {
      tabId: 'tab-1',
      workspaceKey: null,
      runtimeGeneration: 1,
    }
    expect(
      parseBrowserShortcutHelpInputPayload({ ...runtimeIdentity, phase: 'execute' }),
    ).toBeNull()
    expect(parseBrowserShortcutHelpInputPayload({ phase: 'start' })).toBeNull()
    const validPayloads = [
      [parseBrowserShortcutHelpInputPayload, { ...runtimeIdentity, phase: 'start' }],
      [
        parseBrowserFindShortcutTriggeredPayload,
        { ...runtimeIdentity, commandId: 'workbench.find', configVersion: 1, triggerSequence: 1 },
      ],
      [
        parseBrowserFindResultPayload,
        {
          ...runtimeIdentity,
          requestToken: 'request-1',
          matches: 2,
          activeMatchOrdinal: 1,
          finalUpdate: true,
        },
      ],
      [parseBrowserUrlChangedPayload, { tabId: 'tab-1', url: 'https://example.com' }],
      [parseBrowserPageMetaChangedPayload, { tabId: 'tab-1', title: 'Example' }],
      [parseBrowserOpenTabRequest, { workspaceKey: null, initialUrl: 'about:blank' }],
      [
        parseBrowserPopupCreatedPayload,
        {
          tabId: 'popup-1',
          sourceTabId: 'tab-1',
          url: 'https://example.com',
          workspaceKey: null,
          profileId: null,
          disposition: 'foreground-tab',
          activate: true,
        },
      ],
      [
        parseBrowserRuntimeTabClosedPayload,
        { tabId: 'tab-1', workspaceKey: null, reason: 'unexpected-destroy' },
      ],
      [
        parseBrowserNativeContextMenuOpenedPayload,
        { workspaceKey: null, tabId: 'tab-1', profileId: null },
      ],
      [
        parseBrowserContextAgentRequest,
        {
          workspaceKey: null,
          tabId: 'tab-1',
          profileId: null,
          source: 'page',
          pageUrl: 'https://example.com',
        },
      ],
      [
        parseBrowserTaskChangedPayload,
        {
          task: {
            id: 'task-1',
            tabId: 'tab-1',
            goal: 'Inspect page',
            status: 'running',
            startedAt: 1,
            downloadIds: [],
          },
        },
      ],
      [
        parseBrowserActionLogChangedPayload,
        {
          log: {
            id: 'log-1',
            taskRunId: 'task-1',
            tabId: 'tab-1',
            action: 'click',
            paramsSummary: '',
            status: 'started',
            startedAt: 1,
          },
        },
      ],
      [
        parseBrowserDownloadChangedPayload,
        {
          download: {
            id: 'download-1',
            trigger: 'user',
            retention: 'temporary',
            tabId: 'tab-1',
            workspaceKey: null,
            sourceUrl: 'https://example.com/file',
            suggestedFilename: 'file.txt',
            status: 'pending',
            createdAt: 1,
          },
        },
      ],
      [
        parseBrowserViewStateChangedPayload,
        {
          tabId: 'tab-1',
          viewMode: 'desktop',
          zoomMode: 'fit',
          zoomFactor: 1,
        },
      ],
    ] as const

    for (const [parser, payload] of validPayloads) {
      expect(parser(payload)).toBe(payload)
      expect(parser({})).toBeNull()
    }
    expect(
      parseBrowserRuntimeTabClosedPayload({ tabId: 'tab-1', workspaceKey: null, reason: 'other' }),
    ).toBeNull()
    expect(
      parseBrowserUrlChangedPayload({
        tabId: 'tab-1',
        url: 'https://example.com',
        extra: 'x'.repeat(1_000_001),
      }),
    ).toBeNull()
    const viewState = { tabId: 'tab-1', viewMode: 'desktop', zoomMode: 'fit', zoomFactor: 1 }
    const withSignals = { ...viewState, loading: true, pagePointerSequence: 2 }
    expect(parseBrowserViewStateChangedPayload(withSignals)).toBe(withSignals)
    expect(parseBrowserViewStateChangedPayload({ ...viewState, loading: 'yes' })).toBeNull()
    expect(
      parseBrowserViewStateChangedPayload({ ...viewState, pagePointerSequence: -1 }),
    ).toBeNull()
  })

  it('checks the remaining CCLink, Window, Filesystem and workspace change events', () => {
    const status = { state: 'online' as const }
    const realtime = { type: 'server' as const, serverId: 'server-1' }
    const progress = {
      uploadId: 'upload-1',
      imageIndex: 0,
      imageCount: 1,
      loadedBytes: 10,
      totalBytes: 10,
      percent: 100,
      phase: 'completed' as const,
    }
    const shortcut = {
      sessionId: 'capture-1',
      chord: { code: 'KeyK', modifiers: ['primary' as const] },
    }
    const fsChange = { watchId: 'watch-1', event: 'change' as const, filePath: '/workspace/a.md' }

    expect(parseCclinkRealtimeStatusEvent(status)).toBe(status)
    expect(parseCclinkRealtimeEvent(realtime)).toBe(realtime)
    expect(parseCclinkImageUploadProgressEvent(progress)).toBe(progress)
    expect(parseShortcutCaptureInputEvent(shortcut)).toBe(shortcut)
    expect(parseFsWatchDirEvent(fsChange)).toBe(fsChange)
    expect(parseScheduledTasksChangedEvent('/workspace')).toBe('/workspace')
    expect(parseMediaProjectsChangedEvent('/workspace')).toBe('/workspace')

    expect(parseCclinkRealtimeStatusEvent({ state: 'connected' })).toBeNull()
    expect(parseCclinkRealtimeEvent({ type: 'server', serverId: '' })).toBeNull()
    expect(parseCclinkImageUploadProgressEvent({ ...progress, percent: 101 })).toBeNull()
    expect(
      parseShortcutCaptureInputEvent({ ...shortcut, chord: { code: 'KeyK', modifiers: [] } }),
    ).toBeNull()
    expect(parseFsWatchDirEvent({ ...fsChange, event: 'rename' })).toBeNull()
    expect(parseScheduledTasksChangedEvent('x'.repeat(4097))).toBeNull()
    expect(parseMediaProjectsChangedEvent('x'.repeat(4097))).toBeNull()
    expect(parseCclinkRealtimeEvent({ ...realtime, nested: 'x'.repeat(1_000_001) })).toBeNull()
  })

  it('rejects incomplete nested CCLink messages and sessions', () => {
    const message = {
      type: 'agentText' as const,
      id: 'message-1',
      content: 'done',
      timestamp: 1,
    }
    const session = {
      id: 'session-1',
      name: 'Session',
      workspaceId: 'workspace-1',
      workspacePath: '/workspace',
      serverId: 'server-1',
      status: 'active' as const,
      createdAt: 1,
      updatedAt: 1,
      messageCount: 1,
      contextUsage: 0,
    }
    const conversation = {
      type: 'conversation' as const,
      serverId: 'server-1',
      sessionId: 'session-1',
      message,
    }
    const sessions = { type: 'sessions' as const, serverId: 'server-1', sessions: [session] }

    expect(parseCclinkRealtimeEvent(conversation)).toBe(conversation)
    const ref = {
      kind: 'remote',
      transport: 'cclink',
      endpointId: session.serverId,
      workspaceId: session.workspaceId,
      path: session.workspacePath,
    }
    const scoped = { ...conversation, ref }
    expect(parseCclinkRealtimeEvent(scoped)).toBe(scoped)
    expect(parseCclinkRealtimeEvent({ ...scoped, serverId: 'different' })).toBeNull()
    expect(parseCclinkRealtimeEvent({ ...scoped, ref: { ...ref, path: '' } })).toBeNull()
    expect(parseCclinkRealtimeEvent(sessions)).toBe(sessions)
    expect(parseCclinkRealtimeEvent({ ...conversation, message: {} })).toBeNull()
    expect(
      parseCclinkRealtimeEvent({ ...conversation, message: { ...message, type: 'unknown' } }),
    ).toBeNull()
    expect(
      parseCclinkRealtimeEvent({
        ...conversation,
        message: {
          type: 'system',
          id: 'message-2',
          content: 'offline',
          timestamp: 2,
          remoteError: {},
        },
      }),
    ).toBeNull()
    expect(parseCclinkRealtimeEvent({ ...sessions, sessions: [{}] })).toBeNull()
    expect(parseCclinkRealtimeEvent({ ...sessions, sessions: [1] })).toBeNull()
  })

  it('bounds the Studio authorization explanation on remote confirmation cards', () => {
    const tool = {
      id: 'tool',
      name: 'Bash',
      state: 'pending',
      requiresApproval: true,
      policyReason: '删除操作需要确认',
    }
    const event = {
      type: 'conversation',
      serverId: 'server',
      sessionId: 'session',
      message: { type: 'agentTool', id: 'message', timestamp: 1, tool },
    }
    expect(parseCclinkRealtimeEvent(event)).toBe(event)
    for (const policyReason of [true, 'x'.repeat(513)]) {
      expect(
        parseCclinkRealtimeEvent({
          ...event,
          message: { ...event.message, tool: { ...tool, policyReason } },
        }),
      ).toBeNull()
    }
  })
})

describe('parseAgentExternalRunEvent', () => {
  const event = {
    conversationId: 'agent-1-abc',
    runId: 'r',
    origin: 'session-delegation',
    workspacePath: '/project',
    managedBy: 'user',
    title: 't',
    text: 'x',
  }
  it('accepts delegated sessions and rejects retired origins or oversized text', () => {
    expect(parseAgentExternalRunEvent(event)).toBe(event)
    expect(parseAgentExternalRunEvent({ ...event, origin: 'owner' })).toBeNull()
    expect(parseAgentExternalRunEvent({ ...event, origin: 'web' })).toBeNull()
    expect(parseAgentExternalRunEvent({ ...event, text: 'x'.repeat(200_001) })).toBeNull()
    expect(parseAgentExternalRunEvent({ ...event, failed: 3 })).toBeNull()
  })
})
