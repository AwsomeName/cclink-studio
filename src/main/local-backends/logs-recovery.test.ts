import { randomUUID } from 'node:crypto'
import { appendFile, rm, stat, writeFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { ipcMain } from 'electron'
import { localBackendsIpc, type LocalResult } from '../../shared/ipc/local-backends'
import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { localBackendModule } from '../mcp/modules/local-backend'
import { fixture } from './fixture.test-support'
import { registerLocalBackendsIpc } from './local-backends-ipc'
import { BackendLogs } from './logs'
import { ProcessGroupSupervisor } from './process-group-supervisor'
import { LocalBackendService } from './service'
import { BackendStore } from './store'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

it.skipIf(process.platform !== 'darwin')(
  'recovers a live group and shares safe history through IPC and MCP',
  async () => {
    const { root, config, clean } = await fixture()
    const supervisor = new ProcessGroupSupervisor()
    const service = new LocalBackendService(
      root,
      {
        listOpenLocalProjects: () => [],
        hostingIdentity: async () => config.project.id,
        isLocalProjectOpen: () => true,
        onLocalProjectsChanged: () => () => {},
      },
      () => true,
      () => null,
      vi.fn(),
      supervisor,
    )
    try {
      const { id } = config
      const runId = randomUUID()
      const store = new BackendStore(root)
      config.envFiles = ['fixture.env']
      await writeFile(root + '/fixture.env', 'X=markerA-demo')
      await store.load()
      await store.save(id, undefined, config)
      const logs = new BackendLogs(root)
      const paths = await logs.create(config, runId)
      const ref = await supervisor.start({
        ...paths,
        id,
        runId,
        executable: config.start.executable,
        cwd: root,
        env: {},
        args: [
          '-e',
          "console.log('out markerA-demo');console.error('err markerA-demo');setInterval(()=>{},1000)",
        ],
      })
      try {
        await store.record(id, ref)
        await vi.waitFor(async () => expect((await stat(paths.stderrPath)).size).toBeGreaterThan(0))
        const before = await stat(paths.stdoutPath)
        await appendFile(
          paths.stdoutPath,
          'x'.repeat(21 * 1024 * 1024) + '\nrotated markerA-demo\n',
        )
        await logs.collect(id)
        const after = await stat(paths.stdoutPath)
        expect(after.ino).toBe(before.ino)
        expect(after.size).toBeLessThan(6 * 1024 * 1024)
        await rm(root + '/fixture.env')
        await appendFile(paths.stdoutPath, 'crash-tail markerA-demo\n')
        service.start()
        const guard: TrustedRendererGuard = {
          assert: vi.fn(),
          isTrusted: () => true,
          workspaceActivation: () => ({ workspacePath: root, generation: 1 }),
        }
        registerLocalBackendsIpc(
          guard,
          service,
          () => true,
          async () => undefined,
        )
        const module = localBackendModule(
          guard,
          () => service,
          () => true,
          () => true,
        )
        const input = { action: 'logs' as const, id, runId }
        const [channel, invoke] = vi.mocked(ipcMain.handle).mock.calls[0]
        expect(channel).toBe(localBackendsIpc.workspace.channel)
        const ui: LocalResult = await invoke({} as Electron.IpcMainInvokeEvent, 1, root, input)
        if (!ui.ok) throw Error(ui.error)
        const agent = await module.execute('local_backend', input, {
          conversationId: 'fixture',
          agentRunId: randomUUID(),
          agentBackend: 'codex',
          trustedWorkspace: { kind: 'local', rootPath: root, workspaceKey: root },
        })
        expect((await supervisor.inspect(ref)).alive).toBe(false)
        expect(agent).toEqual(ui.value)
        expect(JSON.stringify(agent)).not.toMatch(/markerA-demo|crash-tail/)
        expect(ui.value.logs?.map((l) => l.text)).toEqual([
          '较早日志已清理',
          'rotated [REDACTED]',
          'err [REDACTED]',
          expect.stringContaining('不可安全展示'),
        ])
      } finally {
        await service.stop()
        await supervisor.stop(ref, 200)
      }
    } finally {
      await clean()
    }
  },
  10000,
)
