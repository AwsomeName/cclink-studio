import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { McpToolHost } from '../agent-core/tools/tool-host'
import { createDefaultAgentConversationConfiguration } from '../../shared/agent-conversation'
import { workspaceRefKey } from '../../shared/workspace-ref'
import { AgentBridge } from './agent-bridge'
import { AgentRuntimeStateStore } from './agent-runtime-state-store'

// Opt-in: installed agy, real requests. Bridge level: handoff, native tools, restart, switch back.
it.skipIf(process.env.CCLINK_AGY_REAL_SMOKE !== '1')(
  'hands a chat to agy, survives a restart and switches back',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-agy-bridge-')))
    const project = join(root, 'project')
    await mkdir(project)
    await writeFile(join(project, 'code.txt'), 'KIWI5521')
    const state = new AgentRuntimeStateStore()
    const ask = vi.fn(async () => false)
    const permissions = {
      getMode: () => 'full',
      needsConfirmation: () => false,
      requestConfirmation: ask,
      cancelForRun: () => {},
    }
    const host = new McpToolHost(permissions as never)
    await host.start()
    const send = vi.fn()
    const open = () =>
      new AgentBridge(
        { isDestroyed: () => false, webContents: { send } } as never,
        null,
        host as never,
        permissions as never,
        {} as never,
        null,
        {
          getWorkspacePath: () => project,
          runtimeStateStore: state,
          acpWorkspaceRoot: join(root, 'scratch'),
        } as never,
      )
    const id = 'agent-77-agyreal'
    const workspaceRef = { kind: 'local' as const, path: project }
    const agy = { kind: 'acp', implementationId: 'agy' } as const
    const chat = { workspaceRef, runtimeBinding: agy, interactiveLocalMessage: true as const }
    let bridge = open()
    try {
      const moved = await bridge.handoff(
        id,
        { from: 'codex', targets: ['agy'], workspaceRef },
        () => true,
      )
      expect(moved.target).toBe('agy')
      await bridge.sendMessage(
        '读取 code.txt，把其中内容追加一个字母 Z 后写入 out.txt，最后只回复新内容。',
        id,
        chat,
      )
      expect((await readFile(join(project, 'out.txt'), 'utf8')).trim()).toBe('KIWI5521Z')
      const saved = state.getSession(id)!
      expect(saved.runtimeBindingKey).toBe('acp:agy')
      await bridge.destroy()

      bridge = open()
      await bridge.restoreConversation(
        id,
        saved.sessionId,
        createDefaultAgentConversationConfiguration(),
        saved.compatibilityFingerprint,
        [],
        agy,
        workspaceRefKey(workspaceRef),
      )
      send.mockClear()
      await bridge.sendMessage('不用工具：刚才写入的内容是什么？只回复内容。', id, chat)
      expect(JSON.stringify(send.mock.calls)).toContain('KIWI5521Z')
      expect(state.getSession(id)?.sessionId).toBe(saved.sessionId)
      const back = await bridge.handoff(
        id,
        { from: 'agy', targets: ['codex'], workspaceRef },
        () => true,
      )
      expect(back.target).toBe('codex')
      expect(ask).not.toHaveBeenCalled()
    } finally {
      await bridge.destroy()
      await host.stop()
      await rm(root, { recursive: true, force: true })
    }
  },
  150_000,
)
