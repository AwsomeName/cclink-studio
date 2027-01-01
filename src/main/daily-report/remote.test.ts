import { ProjectFiles } from '../fs/project-files'
import * as transport from './transport'
import { afterEach, expect, it, vi } from 'vitest'
import { decodeReportFile, github, remoteReport } from './remote'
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
    getStatus: async () => ({ ref, state: 'online' }),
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
  runtime.projectFiles = new ProjectFiles(runtime.fileService!, {
    provider: () => runtime.cclinkRemoteService,
    accountId: () => runtime.cclinkAuthService?.currentSession().user?.id ?? 'fixture',
  })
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
it('decodes wrapped GitHub Contents base64 without treating JPEG bytes as text', () => {
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])
  const file = { encoding: 'base64', size: bytes.length, content: '/9j/4AAQ\n/9k=\n' }
  expect(decodeReportFile(file)).toEqual(bytes)
  expect(decodeReportFile({ ...file, size: bytes.length + 1 })).toBeUndefined()
  expect(decodeReportFile({ ...file, encoding: 'none' })).toBeUndefined()
})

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
it.each([
  { success: false, error: 'network: ENOENT' },
  {
    success: true,
    file: { path: '/project/.cclink-studio/daily-report.json', complete: false, content: '{}' },
  },
  {
    success: true,
    file: { path: '/other/.cclink-studio/daily-report.json', complete: true, content: '{}' },
  },
])('never treats ambiguous or partial config reads as an unbound project', async (result) => {
  const { runtime } = host({ readFile: async () => result })
  await expect(remoteReport(runtime, ref, { action: 'read' }, signal)).rejects.toThrow()
})
it('drops a report configuration when the account changes during read', async () => {
  let id = 'first'
  const { runtime } = host({
    readFile: async () => {
      id = 'second'
      return {
        success: true,
        file: {
          path: '/project/.cclink-studio/daily-report.json',
          complete: true,
          content: JSON.stringify(config),
        },
      }
    },
  })
  Object.assign(runtime, { cclinkAuthService: { currentSession: () => ({ user: { id } }) } })
  await expect(remoteReport(runtime, ref, { action: 'read' }, signal)).rejects.toMatchObject({
    code: 'stale',
  })
})
it('matches via read-only origin and Studio credentials without starting an agent', async () => {
  api({ projects: [{ id: 'app', repo: 'org/app' }] })
  const { cc, runtime } = host({
    readFile: async () => ({
      success: true,
      file: {
        path: '/project/.git/config',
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
    const progress = vi.fn()
    expect(
      (await remoteReport(runtime, ref, job, signal, 'earlier', undefined, undefined, progress))
        .status,
    ).toBe('已汇报')
    expect(progress.mock.calls).toEqual([[1, 4, '核对上次远端汇报回执']])
    expect(cc.createSession).not.toHaveBeenCalled()
    progress.mockClear()
    expect(
      (await remoteReport(runtime, ref, job, signal, undefined, undefined, undefined, progress))
        .status,
    ).toBe('已汇报')
    expect(progress.mock.calls).toEqual([
      [1, 4, '连接远端主机'],
      [2, 4, '上传脚本并派发远端执行'],
      [3, 4, '等待远端执行完成'],
      [4, 4, '核验远端汇报回执'],
    ])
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
  const send = vi.fn()
  const { runtime, createSession, readSession } = codexHost(send)
  await expect(
    remoteReport(runtime, { ...ref, transport: 'codexhost' }, { action: 'bind', config }, signal),
  ).rejects.toThrow('分片校验失败')
  expect(readSession).toHaveBeenCalledTimes(5)
  expect(send.mock.calls.filter(([m]) => m.text.includes('仅清理本次'))).toHaveLength(1)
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
it.each([
  'blocked',
  'missing',
  'cleanup-busy',
  'result-error',
  'aborted',
  'offline',
  'unknown',
  'running',
])(
  'only cleans uploaded fragments after a settled fallback failure (%s)',
  async (mode) => {
    const controller = new AbortController()
    const sent = vi.fn()
    const { runtime, createSession, readSession } = codexHost(sent)
    const pack = transport.payload({ action: 'bind', config })
    const part = pack.chunks(2400)[0]
    const dir = Buffer.from('/tmp/studio-daily-report-' + pack.id).toString('base64')
    const one = vi.spyOn(transport, 'payload').mockReturnValue({ ...pack, chunks: () => [part] })
    const completed = (text: string) => ({
      turns: [{ state: 'completed', items: [{ kind: 'assistant', text }] }],
    })
    readSession.mockReset().mockResolvedValueOnce(completed(part.ack + ' DIR ' + dir + ' END'))
    const blocked = 'BLOCKED 原始拒绝原因'
    let error = blocked
    if (mode === 'offline' || mode === 'unknown') {
      const code = mode === 'offline' ? 'OFFLINE' : 'DELIVERY_UNKNOWN'
      sent.mockRejectedValueOnce(Object.assign(Error(code), { code }))
      error = mode === 'offline' ? '等待主机上线' : '结果待核对'
    } else if (mode === 'running') {
      readSession
        .mockResolvedValueOnce({ activeTurnId: 'busy', turns: completed(blocked).turns })
        .mockRejectedValueOnce(Object.assign(Error('offline'), { code: 'OFFLINE' }))
      error = '等待主机上线'
    } else {
      if (mode === 'missing') error = '回复为空'
      if (mode === 'result-error') error = '脚本已清理'
      readSession
        .mockImplementationOnce(async () => {
          if (mode === 'aborted') controller.abort()
          return completed(
            mode === 'result-error'
              ? 'RESULT {"error":"脚本已清理"}'
              : mode === 'missing'
                ? ''
                : blocked,
          )
        })
        .mockResolvedValue(completed('CLEANED'))
      if (mode === 'cleanup-busy')
        sent
          .mockResolvedValueOnce(undefined)
          .mockRejectedValue(Object.assign(Error('busy'), { code: 'BUSY' }))
    }
    try {
      const progress = vi.fn()
      await expect(
        remoteReport(
          runtime,
          codexRef,
          { action: 'bind', config },
          controller.signal,
          undefined,
          undefined,
          undefined,
          progress,
        ),
      ).rejects.toThrow(error)
      const clean = ['blocked', 'missing', 'cleanup-busy'].includes(mode)
      expect(createSession).toHaveBeenCalledTimes(1)
      expect(sent).toHaveBeenCalledTimes(clean ? 2 : 1)
      if (clean) {
        expect(sent.mock.calls[1][0]).toMatchObject({
          sessionId: sent.mock.calls[0][0].sessionId,
          text: pack.cleanup(),
        })
        expect(progress.mock.calls.map(([step]) => step)).toEqual([1, 2, 3])
      }
    } finally {
      one.mockRestore()
    }
  },
  10000,
)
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
  const mock = vi.spyOn(transport, 'payload').mockReturnValue({
    ...pack,
    chunks: () => [{ ack, command: 'part', purpose: '', remember: undefined }],
  })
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

it.each([
  'RESULT {"error":"first"}\nRESULT {"status":"已汇报"}\nRESULT {',
  'RESULT {"error":"failed"}',
  'RESULT {"status":',
  'BLOCKED 权限不足',
])('checks the receipt before failing %s', async (content) => {
  api({ ...config, runId: 'run', reportDate: '2026-12-30', reportedAt: 'now' })
  const { runtime } = host({
    connect: async () => {},
    getStatus: async () => ({
      state: 'online',
      capabilities: { file: { create: true, delete: true } },
    }),
    createFile: async () => ({ success: true }),
    deleteFile: async () => ({ success: true }),
    listMessages: () => [{ type: 'agentText', content }],
  })
  expect(await remoteReport(runtime, ref, task, signal)).toMatchObject({ status: '已汇报' })
  expect(fetch).toHaveBeenCalledTimes(1)
})
it.each([
  [
    'command not found: node\nRESULT {"error":"old"}\nRESULT ' +
      JSON.stringify({ config }) +
      '\nRESULT {',
    '',
  ],
  ['BLOCKED 文件只读', '远端汇报未返回结果：BLOCKED 文件只读'],
  ['没有回执 token=abc123456789', '敏感信息已隐藏'],
  ['command not found: node', '主机未安装 Node'],
])('parses the last complete result or explains its absence %s', async (content, error) => {
  const { runtime } = host({
    getStatus: async () => ({
      state: 'online',
      capabilities: { file: { create: true, delete: true } },
    }),
    createFile: async () => ({ success: true }),
    deleteFile: async () => ({ success: true }),
    listMessages: () => [{ type: 'agentText', content }],
  })
  const work = remoteReport(runtime, ref, { action: 'bind', config }, signal)
  if (error) await expect(work).rejects.toThrow(error)
  else expect(await work).toEqual({ config })
})
it('preserves CCLink send errors', async () => {
  const { runtime } = host({
    sendAgentMessage: async () => ({ success: false, error: 'disallowed' }),
  })
  await expect(remoteReport(runtime, ref, { action: 'bind', config }, signal)).rejects.toThrow(
    'disallowed',
  )
})

it.each([
  ['REMOTE_SERVER_OFFLINE', false, 'offline'],
  ['REMOTE_REQUEST_TIMEOUT', false, 'transient'],
  ['REMOTE_REQUEST_TIMEOUT', true, 'unknown'],
  ['REMOTE_TRANSPORT_SEND_FAILED', true, 'unknown'],
] as const)('classifies CCLink %s during send=%s', async (code, sending, kind) => {
  const remoteError = { layer: 'transport', retryable: true, code, message: 'fixture' }
  const { runtime, cc } = host(
    sending
      ? { sendAgentMessage: vi.fn(async () => ({ success: false, remoteError })) }
      : {
          createSession: async () => {
            throw Object.assign(Error('fixture'), { remoteError })
          },
        },
  )
  await expect(
    remoteReport(runtime, ref, { action: 'bind', config }, signal),
  ).rejects.toMatchObject({ kind })
  expect(cc.sendAgentMessage).toHaveBeenCalledTimes(Number(sending))
})
it('stops waiting when status ignores its signal', async () => {
  const { runtime } = host({ getStatus: () => new Promise(() => {}) })
  const controller = new AbortController()
  const work = remoteReport(runtime, ref, { action: 'read' }, controller.signal)
  controller.abort()
  await expect(work).rejects.toMatchObject({ name: 'AbortError' })
})
it.each([
  ['ORG/HUB', 'app', 2, true],
  ['org/old', 'app', 1, true],
  ['org/old', 'app', 2, false],
  ['org/old', 'other', 1, false],
] as const)(
  'checks receipt repo %s project %s against GitHub id %i',
  async (repo, projectId, id, ok) => {
    const { runtime } = host()
    const receipt = { repo, projectId, reportedAt: 'today', runId: 'run', reportDate: '2026-12-30' }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('/contents/')
          ? Response.json({
              encoding: 'base64',
              content: Buffer.from(JSON.stringify(receipt)).toString('base64'),
            })
          : Response.json({ id: url.endsWith('/old') ? id : 1 }),
      ),
    )
    const work = github(config, signal, false, runtime)
    if (ok) expect(await work).toEqual(receipt)
    else await expect(work).rejects.toThrow('格式无效')
    if (projectId !== 'app' || repo === 'ORG/HUB') expect(fetch).toHaveBeenCalledTimes(1)
  },
)
it('distinguishes invalid receipt from inaccessible GitHub', async () => {
  api({ bad: true })
  await expect(remoteReport(host().runtime, ref, task, signal, 's')).rejects.toThrow(
    '结果待核对：汇报记录格式无效',
  )
})
it('does not redispatch even when an unconfirmed CCLink session is no longer listed', async () => {
  api({ ...config, runId: 'other', reportDate: '2026-12-30', reportedAt: 'now' })
  const { runtime, cc } = host()
  await expect(
    remoteReport(runtime, ref, { ...task, verifyOnly: true }, signal, 's'),
  ).rejects.toThrow('结果待核对')
  expect(cc.createSession).not.toHaveBeenCalled()
  expect(cc.sendAgentMessage).not.toHaveBeenCalled()
})

it.each([true, false])(
  'accepts a rename only at the pinned GitHub repository endpoint (%s)',
  async (safe) => {
    const { runtime } = host()
    const receipt = {
      ...config,
      repo: 'org/old',
      runId: 'run',
      reportedAt: 'now',
      reportDate: '2026-12-30',
    }
    const api = vi.fn(async (url: string) => {
      if (url.includes('/contents/'))
        return Response.json({
          encoding: 'base64',
          content: Buffer.from(JSON.stringify(receipt)).toString('base64'),
        })
      if (url.endsWith('/old'))
        return new Response(null, {
          status: 301,
          headers: {
            location: 'https://' + (safe ? 'api.github.com' : 'other.invalid') + '/repositories/12',
          },
        })
      return Response.json({ id: 12 })
    })
    vi.stubGlobal('fetch', api)
    if (safe) expect(await github(config, signal, false, runtime)).toEqual(receipt)
    else {
      const { githubTransport } = await import('../workspace/project-hub-github')
      await expect(githubTransport('fixture', signal)('repos/org/old')).rejects.toThrow('301')
    }
    expect(api.mock.calls.some(([url]) => url.includes('other.invalid'))).toBe(false)
  },
)

it.each(['status', 'read'])(
  'keeps a scheduled read alive when switching during %s',
  async (phase) => {
    let generation = 1
    const switchProject = () => {
      generation++
      runtime.projectFiles!.reset()
    }
    const { runtime } = host({
      getStatus: async () => {
        if (phase === 'status') switchProject()
        return { ref, state: 'online' }
      },
      readFile: async ({ path }: { path: string }) => {
        if (phase === 'read') switchProject()
        return { success: true, file: { path, complete: true, content: JSON.stringify(config) } }
      },
    })
    runtime.projectFiles!.options!.activation = () => ({
      generation,
      ref: { kind: 'local', path: '/foreground-' + generation },
    })
    await expect(remoteReport(runtime, ref, { action: 'read' }, signal)).resolves.toEqual({
      config,
    })
  },
)

it.each(['disconnect', 'cancel', 'shutdown', 'account', 'project', 'success'])(
  'scopes background status, read and cleanup together on %s',
  async (reason) => {
    const controller = new AbortController()
    let finish!: () => void
    const target = { ...ref }
    const readFile = vi.fn(async ({ path }: { path: string }) => ({
      success: true,
      file: { path, complete: true, content: JSON.stringify(config) },
    }))
    const { runtime } = host({
      getStatus: () =>
        new Promise((resolve) => {
          finish = () => resolve({ ref: target, state: 'online' })
        }),
      readFile,
    })
    const files = runtime.projectFiles!
    const task = remoteReport(runtime, target, { action: 'read' }, controller.signal)
    const cancel = Error('caller stopped')
    if (reason === 'account') files.options!.accountId = () => 'other'
    if (reason === 'project') target.workspaceId = 'other'
    if (reason === 'cancel') controller.abort(cancel)
    if (reason === 'shutdown') files.dispose()
    if (reason !== 'success') files.notify(() => true, true)
    else files.notify((candidate) => candidate.endpointId !== ref.endpointId, true)
    finish()
    if (reason === 'success') await expect(task).resolves.toEqual({ config })
    else if (reason === 'cancel') await expect(task).rejects.toBe(cancel)
    else if (reason === 'shutdown') await expect(task).rejects.toMatchObject({ name: 'AbortError' })
    else if (reason === 'disconnect') await expect(task).rejects.toMatchObject({ kind: 'offline' })
    else await expect(task).rejects.toMatchObject({ code: 'stale' })
    expect(readFile).toHaveBeenCalledTimes(reason === 'success' ? 1 : 0)
    const matches = vi.fn(() => true)
    files.notify(matches, true)
    expect(matches).not.toHaveBeenCalled()
  },
)

it('releases a match blocked on status even when the provider ignores disconnect', async () => {
  let finish!: () => void
  const readFile = vi.fn()
  const { runtime } = host({
    getStatus: () =>
      new Promise((resolve) => {
        finish = () => resolve({ ref, state: 'online' })
      }),
    readFile,
  })
  const task = remoteReport(runtime, ref, { action: 'match' }, signal).catch((e) => e)
  runtime.projectFiles!.notify(() => true, true)
  try {
    expect(
      await Promise.race([task, new Promise((resolve) => setImmediate(resolve))]),
    ).toMatchObject({ kind: 'offline' })
  } finally {
    finish()
    await task
  }
  expect(readFile).not.toHaveBeenCalled()
})

it.each(['online', 'offline', 'error'] as const)(
  'allows the wake connection to reach %s before deciding whether to read',
  async (state) => {
    const readFile = vi.fn(async ({ path }: { path: string }) => ({
      success: true,
      file: { path, complete: true, content: JSON.stringify(config) },
    }))
    const { runtime } = host({
      readFile,
      connect: async () => {
        status('connecting')
        status(state)
      },
    })
    const status = (value: 'connecting' | typeof state) =>
      runtime.projectFiles!.notifyConnection((r) => r.transport === 'cclink', value)
    const task = remoteReport(runtime, ref, { action: 'read', wake: true }, signal)
    if (state === 'online') await expect(task).resolves.toEqual({ config })
    else await expect(task).rejects.toMatchObject({ kind: 'offline' })
    expect(readFile).toHaveBeenCalledTimes(state === 'online' ? 1 : 0)
  },
)
