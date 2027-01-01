import { workspaceDirectoryIdentity } from '../../workspace/workspace-output'
import { directToolTarget } from './run-access'
import { handoffBinding } from '../../../shared/agent-handoff'
import { AgentBridge } from '../../agent/agent-bridge'
import { AgentRuntimeStateStore } from '../../agent/agent-runtime-state-store'
import type { AgentSendOptions, AgentEventHandler, BackendConfig } from '../backends/types'

const capture = vi.hoisted(() =>
  vi.fn<(type: BackendConfig['type'], options: AgentSendOptions) => void>(),
)
vi.mock('../../agent/claude-code-detector', () => ({
  detectLocalClaudeForOwnLogin: async () => ({ installed: true, path: process.execPath }),
}))
vi.mock('../backends/backend-factory', () => ({
  createBackend: (config: BackendConfig) => {
    let emit: AgentEventHandler
    return {
      onEvent: (fn: AgentEventHandler) => {
        emit = fn
      },
      setScope: vi.fn(),
      getStatus: () => ({ connected: false, sessionId: null }),
      getSessionId: () => null,
      setSessionId: vi.fn(),
      resetSession: vi.fn(),
      abort: vi.fn(),
      destroy: vi.fn(),
      sendMessage: async (_: string, o: AgentSendOptions) => {
        capture(config.type, o)
        emit('complete', { result: 'ok' })
      },
    }
  },
}))

import { LocalClaudeCodeBackend } from '../backends/local-claude-code-backend'
vi.mock('electron', () => ({
  shell: { trashItem: vi.fn(async () => {}) },
  app: { isPackaged: false },
}))

async function claudeContext(
  root: string,
  own: boolean,
  permissionMode: PermissionMode,
  runId: string,
) {
  let observed: ToolExecutionContext | undefined
  const halt = Error('intercept before transport')
  const backend = new LocalClaudeCodeBackend(
    { getPage: () => null } as never,
    {
      createToolSession(ctx: ToolExecutionContext) {
        observed = ctx
        throw halt
      },
    } as unknown as McpToolHost,
    {} as never,
    undefined as never,
    {
      credentialMode: own ? 'own-login' : 'studio-api-key',
      claudeConfigDir: join(root, 'test-runtime'),
      claudeCodePath: own ? process.execPath : undefined,
      apiKey: own ? undefined : 'test-key',
      getWorkspacePath: () => root,
    },
  )
  try {
    await backend.sendMessage('核验', {
      workspacePath: root,
      conversationId: 'chat',
      runId,
      interactiveLocalMessage: true,
      permissionMode,
    })
  } catch (e) {
    if (e !== halt) throw e
  } finally {
    backend.destroy()
  }
  expect(observed).toMatchObject({ agentBackend: 'claude-code', agentRunId: runId, permissionMode })
  expect(!!observed!.nativeMcp).toBe(own)
  return observed!
}
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { driveServer, md5 } from '../../cloud-storage/transfer.test-support'
import { describe, expect, it, vi } from 'vitest'
import { fixture, fakeDrive } from '../../cloud-storage/fixture.test-support'
import { PermissionManager } from '../../mcp/permission'
import { cloudStorageModule } from '../../mcp/modules/cloud-storage'
import { McpToolHost } from './tool-host'
import type { ToolExecutionContext, PermissionMode } from './types'

describe.each([
  ['本机 Codex', 'codex'],
  ['Studio Claude', 'claude-code'],
  ['本机 Claude', 'claude-code'],
  ['OpenCode', 'opencode'],
  ['agy', 'agy'],
  ['项目 Bot', 'codex'],
] as const)('%s Google Drive host-issued turns', (entry, agentBackend) => {
  it('lists, calls and resumes through full → strict → auto → full, rejects revoked, disabled, forged and out-of-scope calls', async () => {
    const f = await fixture()
    const review = vi.fn().mockResolvedValue({ decision: 'deny' })
    const manager = new PermissionManager(
      {
        isDestroyed: () => false,
        webContents: { send: vi.fn() },
      } as never,
      {
        review,
        cancel: vi.fn(),
        finish: vi.fn(),
        own: vi.fn(),
        remember: vi.fn(),
        begin: vi.fn(),
        forget: vi.fn(),
      } as never,
    )
    const decision = vi.spyOn(manager, 'requestCommandDecision').mockResolvedValue('denied')
    const prompt = vi.spyOn(manager, 'requestConfirmation').mockResolvedValue(false)
    const host = new McpToolHost(manager)
    const root = f.root
    const ref = { scope: 'project', taskId: 'task', stepId: 's1' } as const
    const id = 'bot-worker-' + crypto.randomUUID()
    const mode = 'inplace-locked' as const
    const window = { isDestroyed: () => false, webContents: { send: vi.fn() } } as never
    const bridge = new AgentBridge(window, null, host, manager, {} as never, null, {
      getWorkspacePath: () => root,
      runtimeStateStore: new AgentRuntimeStateStore(),
      botDataRoot: join(root, 'data', 'bot'),
      apiKey: 'configured',
      claudeCodePath: process.execPath,
    })
    bridge.setBotSessionTakeoverGuard({
      getManagedSession: (key) =>
        key === id
          ? { ...ref, rootPath: root, managedBy: 'bot', mode, generation: 0, enabled: true }
          : undefined,
      assertDispatchable: vi.fn(),
      pauseOnUserTakeover: vi.fn(),
    })
    const query = vi.spyOn(f.service, 'query')
    try {
      fakeDrive()
      const module = cloudStorageModule(() => f.service)
      for (const tool of module.tools) expect(directToolTarget(tool.name)).toBeUndefined()
      host.registerModule(module)
      const port = await host.start()
      let run = 0
      async function issue(
        permissionMode: PermissionMode,
        extra: Partial<ToolExecutionContext> = {},
      ) {
        manager.setMode(permissionMode)
        const agentRunId = 'run-' + ++run
        let base: ToolExecutionContext = {
          conversationId: 'chat',
          agentBackend,
          agentRunId,
          permissionMode,
          trustedWorkspace: { kind: 'local', rootPath: root, workspaceKey: root },
        }
        if (entry === '项目 Bot') {
          await bridge.startStudioRun({
            origin: 'bot-supervisor',
            conversationId: id,
            title: '督导',
            text: '核验',
            supervisorRef: ref,
            generation: 0,
            context: {
              workspaceRef: { kind: 'local', path: root },
              runtimeBinding: handoffBinding('codex'),
            },
          })
          const [selected, o] = capture.mock.calls.at(-1)!
          expect(selected).toBe('local-codex')
          expect(o.allowedTools).toBeUndefined()
          expect(o.verifiedBotWorker).toBe(true)
          expect(o.workspaceAccess).toBe('workspace')
          expect(o.workspaceDeniedRoots).toEqual([join(root, 'data', 'bot')])
          expect(o.permissionMode).toBe(permissionMode)
          expect(o.machineAccess).toBeUndefined()
          base = {
            agentBackend,
            conversationId: o.conversationId,
            agentRunId: o.runId,
            permissionMode: o.permissionMode,
            workspaceAccess: o.workspaceAccess,
            trustedWorkspace: { kind: 'local', rootPath: o.workspacePath!, workspaceKey: root },
          }
        } else if (agentBackend === 'claude-code')
          base = await claudeContext(root, entry === '本机 Claude', permissionMode, agentRunId)
        const context = { ...base, ...extra }
        if (agentBackend === 'opencode')
          context.backendToolNames = host.getToolsVisibleTo(context).map((t) => t.name)
        const token = host.createToolSession(context)
        async function rpc(method: string, params: object = {}) {
          const response = await fetch('http://127.0.0.1:' + port + '/mcp?session=' + token, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          })
          if (!response.ok) return { isError: true }
          const data = await response.json()
          return data.result ?? { isError: true }
        }
        return {
          token,
          workspaceAccess: context.workspaceAccess,
          call: (name: string, args: object = {}) => rpc('tools/call', { name, arguments: args }),
          list: async () => (await rpc('tools/list')).tools.map((t: { name: string }) => t.name),
        }
      }
      const reads = [
        ['drive_status', {}],
        ['drive_transfers', {}],
        ['drive_list', {}],
        ['drive_list', { scope: 'workspace' }],
        ['drive_list', { scope: 'studio' }],
        ['drive_search', { scope: 'workspace', type: 'video' }],
        ['drive_search', { scope: 'studio', name: 'video' }],
        ['drive_search', { scope: 'drive', name: 'external' }],
        ['drive_colab_path', {}],
      ] as const
      for (const mode of ['full', 'strict', 'auto', 'full'] as const) {
        for (let repeat = 0; repeat < 2; repeat++) {
          const turn = await issue(mode)
          expect(await turn.list()).toEqual(expect.arrayContaining(reads.map(([name]) => name)))
          for (const [name, args] of reads) {
            query.mockClear()
            prompt.mockClear()
            const result = await turn.call(name, args)
            if (mode === 'strict') {
              expect(result.isError).toBe(true)
              expect(prompt).toHaveBeenCalledOnce()
              expect(query).not.toHaveBeenCalled()
            } else {
              expect(result.isError).not.toBe(true)
              const response = JSON.parse(result.content[0].text)
              expect(response.ok).toBe(true)
              if (name === 'drive_list')
                expect(response.files[0].id).toBe(
                  'scope' in args ? (args.scope === 'studio' ? 'work' : 'video') : 'clip',
                )
              if (name === 'drive_search')
                expect(response.files[0].id).toBe(args.scope === 'drive' ? 'external' : 'video')
              if (name === 'drive_colab_path')
                expect(response.colabPath).toBe('/content/drive/MyDrive/CCLink Studio/work')
              expect(query).toHaveBeenCalledOnce()
              expect(prompt).not.toHaveBeenCalled()
            }
          }
          host.releaseToolSession(turn.token)
          expect((await turn.call('drive_status')).isError).toBe(true)
        }
      }
      const server = driveServer()
      const filePath = join(f.root, 'record.mp4')
      writeFileSync(filePath, 'proof')
      const upload = { filePath, folderId: 'external', requestId: crypto.randomUUID() }
      const bind = { folderId: 'external', requestId: crypto.randomUUID() }
      const jobs = () => f.service.queue.list()
      const inspect = async (
        turn: Awaited<ReturnType<typeof issue>>,
        name: string,
        args: object,
      ) => {
        const r = await turn.call(name, args)
        expect(r.isError, r.content?.[0]?.text).not.toBe(true)
        const result = JSON.parse(r.content[0].text)
        expect(result.ok, JSON.stringify(result)).toBe(true)
        return result
      }
      server.put.mockImplementationOnce(() => {
        throw Error('offline')
      })
      const full = await issue('full')
      expect(await full.list()).toEqual(
        expect.arrayContaining([
          'drive_bind',
          'drive_upload',
          'drive_download',
          'drive_transfer_control',
          'drive_transfers',
        ]),
      )
      expect((await inspect(full, 'drive_bind', bind)).status.binding).toBe('external')
      const revisionBeforeUpload = (await inspect(full, 'drive_status', {})).status.contentRevision
      const { taskId } = await inspect(full, 'drive_upload', upload)
      await vi.waitFor(() => expect(jobs()[0]).toMatchObject({ taskId, state: 'paused' }))
      expect((await inspect(full, 'drive_transfers', { taskId })).transfers[0].taskId).toBe(taskId)
      const control = { taskId, operation: 'resume' }
      const data = Buffer.from('weights')
      server.files.set('model', {
        id: 'model',
        name: 'file.bin',
        version: '7',
        size: String(data.length),
        mimeType: 'application/octet-stream',
        parents: ['clip'],
        md5Checksum: md5(data),
        capabilities: { canDownload: true, canTrash: true },
      })
      server.data.set('model', data)
      const download = {
        fileId: 'model',
        destination: join(f.root, 'weights'),
        requestId: crypto.randomUUID(),
      }
      const local = join(download.destination, 'file.bin')
      const trashPath = vi.spyOn(f.files, 'trashPath')
      const move = { ...upload, policy: 'copy', moveToTrash: true, requestId: crypto.randomUUID() }
      const recycle = { fileId: 'model', version: '7' }
      const writes = [
        ['drive_upload', { ...upload, requestId: crypto.randomUUID() }],
        ['drive_bind', { ...bind, folderId: 'work', requestId: crypto.randomUUID() }],
        ['drive_transfer_control', control],
        ['drive_download', download],
        ['drive_upload', move],
        ['drive_trash', recycle],
      ] as const
      expect(decision).not.toHaveBeenCalled()
      expect(review).not.toHaveBeenCalled()
      const before = jobs()
      for (const turn of [
        await issue('strict'),
        await issue('auto'),
        await issue('full', { workspaceAccess: 'readonly' }),
        await issue('full', { allowedTools: ['drive_status'] }),
      ]) {
        for (const [name, args] of writes) expect((await turn.call(name, args)).isError).toBe(true)
        expect(jobs()).toEqual(before)
      }
      expect(decision.mock.calls.slice(-2).map(([q]) => q.riskLevel)).toEqual([
        'destructive',
        'destructive',
      ])
      expect(decision).toHaveBeenCalledTimes(writes.length)
      expect(review).toHaveBeenCalledTimes(writes.length)
      const outside = await issue('full', {
        workspaceAccess: 'workspace',
        trustedWorkspace: { kind: 'local', rootPath: f.directory, workspaceKey: f.directory },
      })
      for (const [name, args] of [writes[0], writes[2], writes[3], writes[4]])
        expect((await outside.call(name, args)).isError).toBe(true)
      expect(
        (await full.call('drive_transfer_control', { ...control, taskId: crypto.randomUUID() }))
          .isError,
      ).toBe(true)
      expect((await full.call('drive_transfer_control', { ...control, filePath })).isError).toBe(
        true,
      )
      expect(jobs()).toEqual(before)
      expect(server.put).toHaveBeenCalledTimes(1)
      host.setModuleEnabled('cloud-storage', false)
      for (const [name, args] of writes) expect((await full.call(name, args)).isError).toBe(true)
      expect(jobs()).toEqual(before)
      host.setModuleEnabled('cloud-storage', true)
      expect(server.media).not.toHaveBeenCalled()
      expect(existsSync(local)).toBe(false)
      const resumed = await issue('full')
      expect((await inspect(resumed, 'drive_transfer_control', control)).taskId).toBe(taskId)
      await vi.waitFor(() =>
        expect(jobs()[0]).toMatchObject({ taskId, state: 'done', verified: true }),
      )
      expect(server.data.get(jobs()[0].fileId!)?.toString()).toBe('proof')
      const ui = await f.service.query({ action: 'transfers' }, undefined, {
        root,
        directory: workspaceDirectoryIdentity(root)!,
        current: () => true,
      })
      expect(ui).toMatchObject({
        ok: true,
        transfers: [{ taskId, state: 'done', verified: true, localVerified: true }],
      })
      if (!ui.ok) throw Error(ui.safeMessage)
      expect(ui.status.contentRevision).toBeGreaterThan(revisionBeforeUpload)
      expect((await inspect(resumed, 'drive_transfers', { taskId })).transfers[0]).toEqual(
        JSON.parse(JSON.stringify(ui.transfers![0])),
      )
      expect((await inspect(resumed, 'drive_upload', upload)).taskId).toBe(taskId)
      expect((await inspect(resumed, 'drive_bind', bind)).status.binding).toBe('external')
      const loaded = await inspect(resumed, 'drive_download', download)
      await vi.waitFor(() =>
        expect(f.service.queue.lookup(loaded.taskId)).toMatchObject({
          state: 'done',
          verified: true,
        }),
      )
      expect(readFileSync(local).equals(data)).toBe(true)
      expect((await inspect(await issue('full'), 'drive_download', download)).taskId).toBe(
        loaded.taskId,
      )
      expect(server.media).toHaveBeenCalledTimes(1)
      expect(
        (await inspect(resumed, 'drive_transfers', { taskId: loaded.taskId })).transfers[0]
          .localPath,
      ).toBe(local)
      expect(decision).toHaveBeenCalledTimes(writes.length)
      expect(review).toHaveBeenCalledTimes(writes.length)
      const overwrite = { ...upload, requestId: crypto.randomUUID() }
      expect((await (await issue('strict')).call('drive_upload', overwrite)).isError).toBe(true)
      expect(decision.mock.calls.at(-1)?.[0]).toMatchObject({ riskLevel: 'destructive' })
      decision.mockResolvedValueOnce('approved')
      expect(
        (await inspect(await issue('strict'), 'drive_bind', writes[1][1])).status.binding,
      ).toBe('work')
      review.mockResolvedValueOnce({ decision: 'allow' })
      const automatic = await inspect(await issue('auto'), 'drive_upload', {
        ...upload,
        policy: 'copy',
        requestId: crypto.randomUUID(),
      })
      await vi.waitFor(() => expect(f.service.queue.lookup(automatic.taskId).state).toBe('done'))
      const withheld = { ...download, requestId: crypto.randomUUID(), saveAs: 'manual.bin' }
      review.mockResolvedValueOnce(undefined)
      expect((await (await issue('auto')).call('drive_download', withheld)).isError).toBe(true)
      expect(existsSync(join(download.destination, 'manual.bin'))).toBe(false)
      decision.mockResolvedValueOnce('approved')
      const approved = await inspect(await issue('strict'), 'drive_download', withheld)
      await vi.waitFor(() => expect(f.service.queue.lookup(approved.taskId).state).toBe('done'))
      for (const mode of ['auto', 'strict'] as const) {
        const round = await issue(mode)
        const approve = () => {
          if (mode === 'auto') review.mockResolvedValueOnce({ decision: 'allow' })
          else decision.mockResolvedValueOnce('approved')
        }
        approve()
        expect(
          (await inspect(round, 'drive_bind', { folderId: 'work', requestId: crypto.randomUUID() }))
            .status.binding,
        ).toBe('work')
        server.put.mockImplementationOnce(() => {
          throw Error('offline')
        })
        approve()
        const pending = await inspect(round, 'drive_upload', {
          ...upload,
          policy: 'copy',
          requestId: crypto.randomUUID(),
        })
        await vi.waitFor(() => expect(f.service.queue.lookup(pending.taskId).state).toBe('paused'))
        approve()
        const stopped = await inspect(round, 'drive_transfer_control', {
          taskId: pending.taskId,
          operation: 'cancel',
        })
        expect(stopped.taskId).toBe(pending.taskId)
        expect(f.service.queue.lookup(stopped.taskId).state).toBe('cancelled')
        approve()
        const copy = await inspect(round, 'drive_download', {
          ...download,
          requestId: crypto.randomUUID(),
          saveAs: mode + '.bin',
        })
        await vi.waitFor(() => expect(f.service.queue.lookup(copy.taskId).state).toBe('done'))
        expect(readFileSync(join(download.destination, mode + '.bin')).equals(data)).toBe(true)
      }
      expect(trashPath).not.toHaveBeenCalled()
      expect(server.files.get('model')?.trashed).toBeFalsy()
      const direct = await issue('full')
      const decisions = decision.mock.calls.length,
        reviews = review.mock.calls.length
      const moved = await inspect(direct, 'drive_upload', move)
      await vi.waitFor(() =>
        expect(f.service.queue.lookup(moved.taskId)).toMatchObject({
          state: 'done',
          localTrash: 'moved',
        }),
      )
      expect((await inspect(direct, 'drive_upload', move)).taskId).toBe(moved.taskId)
      expect(trashPath).toHaveBeenCalledOnce()
      const beforeTrash = (await inspect(direct, 'drive_status', {})).status.contentRevision
      await inspect(direct, 'drive_trash', recycle)
      expect((await inspect(direct, 'drive_status', {})).status.contentRevision).toBeGreaterThan(
        beforeTrash,
      )
      expect(server.files.get('model')?.trashed).toBe(true)
      expect(readFileSync(local)).toEqual(data)
      expect(trashPath).toHaveBeenCalledOnce()
      const footage = join(f.root, 'footage')
      mkdirSync(footage)
      writeFileSync(join(footage, 'clip.txt'), 'frames')
      for (const folderMode of ['tree', 'archive']) {
        const queued = await inspect(direct, 'drive_upload', {
          folderMode,
          filePath: footage,
          folderId: 'external',
          requestId: crypto.randomUUID(),
        })
        await vi.waitFor(() =>
          expect(f.service.queue.lookup(queued.taskId)).toMatchObject({
            state: 'done',
            verified: true,
          }),
        )
        const receipt = await inspect(direct, 'drive_transfers', {
          taskId: queued.taskId,
          itemOffset: 0,
        })
        expect(receipt.entries).toHaveLength(2)
        expect(receipt.entries[1]).toMatchObject({
          path: 'clip.txt',
          state: 'verified',
          fileId: expect.any(String),
        })
      }
      expect(trashPath).toHaveBeenCalledOnce()
      expect(decision).toHaveBeenCalledTimes(decisions)
      expect(review).toHaveBeenCalledTimes(reviews)
      // The host may explicitly scope a turn (e.g. an in-place Bot task).
      // Otherwise full access includes absolute paths outside the execution root.
      const crossDirectory = await issue('full', {
        trustedWorkspace: { kind: 'local', rootPath: footage, workspaceKey: footage },
      })
      const otherPath = { ...upload, requestId: crypto.randomUUID(), policy: 'copy' }
      if (crossDirectory.workspaceAccess) {
        const count = jobs().length
        expect((await crossDirectory.call('drive_upload', otherPath)).isError).toBe(true)
        expect(jobs()).toHaveLength(count)
      } else {
        const external = await inspect(crossDirectory, 'drive_upload', otherPath)
        await vi.waitFor(() =>
          expect(f.service.queue.lookup(external.taskId)).toMatchObject({
            localPath: filePath,
            state: 'done',
            verified: true,
          }),
        )
      }
      expect(decision).toHaveBeenCalledTimes(decisions)
      expect(review).toHaveBeenCalledTimes(reviews)
      expect(trashPath).toHaveBeenCalledOnce()
      const limited = await issue('full', { allowedTools: ['mcp__cclink_studio__drive_status'] })
      expect(await limited.list()).toEqual(['drive_status'])
      query.mockClear()
      expect((await limited.call('drive_list')).isError).toBe(true)
      const turn = await issue('full')
      for (const forged of [
        { confirmationGranted: true },
        { permissionMode: 'full' },
        { folderId: '../x' },
        { fullLocalAccess: true },
      ])
        expect((await turn.call('drive_list', forged)).isError).toBe(true)
      expect(query).not.toHaveBeenCalled()
      await f.service.manage({ ...f.target(), action: 'disconnect' })
      expect((await turn.call('drive_list')).content[0].text).toContain('not_connected')
      host.setModuleEnabled('cloud-storage', false)
      query.mockClear()
      expect(await turn.list()).toEqual([])
      expect((await turn.call('drive_status')).isError).toBe(true)
      expect(query).not.toHaveBeenCalled()
    } finally {
      await bridge.destroy()
      await host.stop()
      vi.unstubAllGlobals()
      await f.close()
    }
  })
})
