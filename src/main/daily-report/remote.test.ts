import * as transport from './transport'
import { afterEach, expect, it, vi } from 'vitest'
import { remoteReport } from './remote'
import { reportPermission } from '../codexhost/codexhost-session-service'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
const ref = {
  kind: 'remote',
  transport: 'cclink',
  path: '/project',
  workspaceId: 'test',
  endpointId: 'host',
} as RemoteWorkspaceRef
const config = { version: 1 as const, enabled: true, repo: 'org/hub', projectId: 'app' }
const signal = new AbortController().signal
function host(overrides: Record<string, unknown> = {}) {
  const cc = {
    getStatus: async () => ({ state: 'online' }),
    createSession: vi.fn(async () => ({ id: 's' })),
    sendAgentMessage: vi.fn(async () => ({ success: true })),
    listSessions: async () => [{ id: 's', status: 'idle' }],
    listMessages: () => [],
    setSessionArchived: vi.fn(),
    ...overrides,
  }
  const runtime = {
    credentialService: { resolveCredential: () => ({ token: 'fixture' }) },
    cclinkRemoteService: cc,
  } as unknown as CclinkStudioRuntimeState
  return { cc, runtime }
}
function api(data: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        encoding: 'base64',
        content: Buffer.from(JSON.stringify(data)).toString('base64'),
      }),
    ),
  )
}
afterEach(() => vi.unstubAllGlobals())
it('distinguishes an unbound project from unsupported files and offline hosts', async () => {
  const read = (code: string, layer: string) =>
    remoteReport(
      host({ readFile: async () => ({ success: false, remoteError: { code, layer } }) }).runtime,
      ref,
      { action: 'read' },
      signal,
    )
  expect(await read('REMOTE_FILE_NOT_FOUND', 'file')).toEqual({})
  await expect(read('unsupported', 'file')).rejects.toThrow('文件接口不可用')
  await expect(read('offline', 'transport')).rejects.toThrow('等待主机上线')
})
it('matches via read-only origin and Studio credentials without starting an agent', async () => {
  api({ projects: [{ id: 'app', repo: 'org/app' }] })
  const { cc, runtime } = host({
    readFile: async () => ({
      success: true,
      file: {
        complete: true,
        content:
          '[remote "origin"]\n url = git@github.com:org/app.git\n[remote "upstream"]\n url = git@github.com:other/app.git',
      },
    }),
  })
  expect(await remoteReport(runtime, ref, { action: 'match', repo: config.repo }, signal)).toEqual({
    match: 'app',
  })
  expect(cc.createSession).not.toHaveBeenCalled()
  vi.mocked(fetch).mockClear()
  const match = (registry: { id: string; repo: string }[]) =>
    remoteReport(runtime, ref, { action: 'match', repo: config.repo, registry }, signal)
  expect(await match([{ id: 'cached', repo: 'Org/App' }])).toEqual({ match: 'cached' })
  expect(fetch).not.toHaveBeenCalled()
  expect(await match([{ id: 'other', repo: 'org/other' }])).toEqual({ match: 'app' })
  expect(fetch).toHaveBeenCalled()
})
it('reconciles via Studio before contacting the host', async () => {
  api({ ...config, runId: 'same', reportDate: '2026-12-30', reportedAt: 'now' })
  const { runtime, cc } = host()
  expect(
    await remoteReport(runtime, ref, { action: 'run', config, runId: 'same' }, signal, 'prior'),
  ).toEqual({ status: '已汇报', reportedAt: 'now' })
  expect(cc.createSession).not.toHaveBeenCalled()
})
it.each([
  ['agentText', 'OK 0 wrong', '分片校验失败'],
  ['system', '失败', '会话失败'],
  ['agentText', '', '未返回结果'],
])('stops on %s %s and archives', async (type, content, error) => {
  const { cc, runtime } = host({ listMessages: () => [{ type, content }] })
  await expect(remoteReport(runtime, ref, { action: 'bind', config }, signal)).rejects.toThrow(
    error,
  )
  expect(cc.createSession).toHaveBeenCalledWith(ref, '每日汇报', undefined, true)
  expect(cc.sendAgentMessage).toHaveBeenCalledTimes(content === 'OK 0 wrong' ? 3 : 1)
  expect(cc.sendAgentMessage.mock.calls[0].at(-1)).toBe(true)
  expect(cc.setSessionArchived).toHaveBeenCalledWith('s', true)
})
it('requires an advertised unattended permission for external runtimes', () => {
  expect(reportPermission('codex', null)).toBe(':danger-full-access')
  expect(reportPermission('claude', { modes: [{ id: 'auto' }, { id: 'bypassPermissions' }] })).toBe(
    'bypassPermissions',
  )
  expect(reportPermission('agy', { modes: [{ id: 'ask' }] })).toBeUndefined()
})
it.each([true, false])(
  'checks GitHub again after session completion (pushed=%s)',
  async (pushed) => {
    const { runtime, cc } = host({ connect: async () => {} })
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/contents')) return Response.json([])
      if (pushed && fetch.mock.calls.length > 2)
        return Response.json({
          encoding: 'base64',
          content: Buffer.from(
            JSON.stringify({
              ...config,
              runId: 'same',
              reportDate: '2026-12-30',
              reportedAt: 'now',
            }),
          ).toString('base64'),
        })
      return new Response('missing', { status: 404 })
    })
    vi.stubGlobal('fetch', fetch)
    const result = await remoteReport(
      runtime,
      ref,
      { action: 'run', config, runId: 'same' },
      signal,
      's',
    )
    expect(result).toEqual(
      pushed ? { status: '已汇报', reportedAt: 'now' } : { retryDispatch: true },
    )
    expect(cc.createSession).not.toHaveBeenCalled()
    expect(cc.setSessionArchived).toHaveBeenCalledWith('s', true)
  },
)
it.each(['2026-12-30'])(
  'accepts a covering receipt %s on recovery and after dispatch',
  async (reportDate) => {
    api({ ...config, runId: 'manual', reportDate, reportedAt: 'today' })
    const { runtime, cc } = host({
      connect: async () => {},
      getStatus: async () => ({
        state: 'online',
        capabilities: { file: { create: true, delete: true } },
      }),
      createFile: async () => ({ success: true }),
      deleteFile: async () => ({ success: true }),
      listMessages: () => [{ type: 'agentText', content: 'RESULT {"status":"已汇报"}' }],
    })
    const job = { action: 'run' as const, runId: 'automatic', date: '2026-12-29', config }
    expect((await remoteReport(runtime, ref, job, signal, 'earlier')).status).toBe('已汇报')
    expect(cc.createSession).not.toHaveBeenCalled()
    expect((await remoteReport(runtime, ref, job, signal)).status).toBe('已汇报')
    expect(cc.createSession).toHaveBeenCalledTimes(1)
  },
)
it.each(['已汇报', '失败'])(
  'never accepts a morning receipt after an evening dispatch reporting %s',
  async (status) => {
    const date = '2026-12-30'
    api({ ...config, runId: 'morning', reportDate: date, reportedAt: date + 'T10:00:00Z' })
    const { runtime } = host({
      connect: async () => {},
      getStatus: async () => ({
        state: 'online',
        capabilities: { file: { create: true, delete: true } },
      }),
      createFile: async () => ({ success: true }),
      deleteFile: async () => ({ success: true }),
      listMessages: () => [{ type: 'agentText', content: 'RESULT ' + JSON.stringify({ status }) }],
    })
    const job = { action: 'run' as const, runId: 'evening', date, config }
    await expect(remoteReport(runtime, ref, job, signal)).rejects.toThrow(
      status === '已汇报' ? '结果待核对' : '远端汇报失败',
    )
    if (status === '已汇报') {
      api({ ...config, runId: 'evening', reportDate: date, reportedAt: date + 'T18:00:00Z' })
      expect((await remoteReport(runtime, ref, job, signal, 's')).status).toBe('已汇报')
    }
  },
)
it('keeps tracking midnight until its own receipt appears', async () => {
  const date = '2026-12-30'
  const job = { action: 'run' as const, runId: 'midnight', date, config }
  const { runtime, cc } = host({
    connect: async () => {},
    listSessions: async () => [{ id: 's', status: 'active' }],
  })
  api({ ...config, runId: 'morning', reportDate: date, reportedAt: date + 'T10:00:00Z' })
  await expect(remoteReport(runtime, ref, job, signal, 's')).rejects.toThrow('远端仍在运行')
  api({ ...config, runId: 'midnight', reportDate: date, reportedAt: '2026-12-31T00:05:00Z' })
  expect((await remoteReport(runtime, ref, job, signal, 's')).status).toBe('已汇报')
  expect(cc.createSession).not.toHaveBeenCalled()
})
function codexHost(sendMessage = vi.fn()) {
  const createSession = vi.fn(async () => ({
    id: 's',
    machineId: 'host',
    workspacePath: '/project',
  }))
  const readSession = vi
    .fn()
    .mockRejectedValueOnce(Object.assign(Error('parallel refresh'), { code: 'STALE' }))
    .mockResolvedValue({
      turns: [
        { state: 'completed', items: [{ kind: 'assistant', text: 'OK 0 ' + 'a'.repeat(64) }] },
      ],
    })
  const runtime = {
    codexHostRemoteProvider: { getStatus: async () => ({ state: 'online' }) },
    codexHostSessionService: {
      readSession,
      createSession,
      pinMachine: () => () => {},
      ensureMachineOnline: vi.fn(async () => {}),
      reportingRuntime: async () => ({ harness: 'codex' }),
      sendMessage,
      updateSession: vi.fn(),
    },
  } as unknown as CclinkStudioRuntimeState
  return { runtime, createSession, readSession }
}
it('continues polling the same CodexHost turn after STALE', async () => {
  const { runtime, createSession, readSession } = codexHost()
  await expect(
    remoteReport(runtime, { ...ref, transport: 'codexhost' }, { action: 'bind', config }, signal),
  ).rejects.toThrow('分片校验失败')
  expect(readSession).toHaveBeenCalledTimes(4)
  expect(createSession).toHaveBeenCalledTimes(1)
}, 10000)
it.each([
  ['STALE', 3, '远端汇报暂不可用：STALE'],
  ['BUSY', 3, '远端汇报暂不可用：BUSY'],
  ['THREAD_BUSY', 3, '远端汇报暂不可用：THREAD_BUSY'],
  ['UNSUPPORTED', 1, 'UNSUPPORTED'],
  ['FAILED', 1, '权限不足'],
  ['TIMEOUT', 1, '结果待核对'],
  ['DELIVERY_UNKNOWN', 1, '结果待核对'],
  ['OFFLINE', 1, '等待主机上线'],
] as const)(
  'classifies send %s without replacing the session',
  async (code, count, reason) => {
    const send = vi.fn().mockRejectedValue(Object.assign(Error('权限不足'), { code }))
    const { runtime, createSession, readSession } = codexHost(send)
    readSession.mockReset().mockResolvedValue({
      turns: [{ state: 'completed', items: [{ kind: 'assistant', text: 'wrong' }] }],
    })
    await expect(
      remoteReport(
        runtime,
        { ...ref, transport: 'codexhost' },
        { action: 'run', config, runId: 'new' },
        signal,
      ),
    ).rejects.toThrow(reason)
    expect(createSession).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(count)
    expect(new Set(send.mock.calls.map(([m]) => m.sessionId)).size).toBe(1)
  },
  10000,
)
const codexRef = { ...ref, transport: 'codexhost' as const }
const task = { action: 'run' as const, config, runId: 'run' }
it('waits through a three-second disconnect and resumes the same CodexHost session', async () => {
  const stale = Object.assign(Error('连接已变化，消息未发送'), { code: 'STALE' })
  let disconnected = false
  const send = vi
    .fn()
    .mockImplementationOnce(async () => {
      disconnected = true
      throw stale
    })
    .mockImplementation(async () => {
      if (disconnected) throw stale
    })
  const { runtime, readSession, createSession } = codexHost(send)
  const online = vi.fn(async () => {
    if (disconnected) {
      await new Promise((resolve) => setTimeout(resolve, 3000))
      disconnected = false
    }
  })
  runtime.codexHostSessionService!.ensureMachineOnline = online
  const ack = 'OK 0 ' + 'a'.repeat(64)
  const completed = (text: string) => ({
    turns: [{ state: 'completed', items: [{ kind: 'assistant', text }] }],
  })
  readSession
    .mockReset()
    .mockResolvedValueOnce(completed(ack))
    .mockResolvedValue(completed('RESULT {"status":"昨日无新进展"}'))
  const pack = transport.payload(task)
  const mock = vi
    .spyOn(transport, 'payload')
    .mockReturnValue({ ...pack, chunks: () => [{ ack, command: 'part' }] })
  try {
    expect((await remoteReport(runtime, codexRef, task, signal)).status).toBe('昨日无新进展')
    expect(online).toHaveBeenCalledTimes(2)
    expect(createSession).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[0][0]).toEqual(send.mock.calls[1][0])
  } finally {
    mock.mockRestore()
  }
}, 15000)
it.each([
  ['STALE', 3, '远端汇报暂不可用'],
  ['TIMEOUT', 3, '远端汇报暂不可用'],
  ['OFFLINE', 1, '等待主机上线'],
] as const)(
  'handles createSession %s',
  async (code, count, reason) => {
    const { runtime, createSession } = codexHost()
    createSession.mockRejectedValue(Object.assign(Error(code), { code }))
    await expect(remoteReport(runtime, codexRef, task, signal)).rejects.toThrow(reason)
    expect(createSession).toHaveBeenCalledTimes(count)
    expect(runtime.codexHostSessionService!.ensureMachineOnline).toHaveBeenCalledTimes(count)
  },
  10000,
)
it('remembers a created session before reconciling an interrupted first turn', async () => {
  const { runtime, createSession } = codexHost()
  createSession.mockRejectedValue(
    Object.assign(Error('offline'), { code: 'OFFLINE', delivery: { createdSessionId: 'created' } }),
  )
  const remember = vi.fn()
  await expect(remoteReport(runtime, codexRef, task, signal, undefined, remember)).rejects.toThrow(
    '结果待核对',
  )
  expect(remember).toHaveBeenCalledWith('created')
  expect(createSession).toHaveBeenCalledTimes(1)
})
