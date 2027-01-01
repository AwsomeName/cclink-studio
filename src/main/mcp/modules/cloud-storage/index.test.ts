import { expect, it, vi } from 'vitest'
import { fixture } from '../../../cloud-storage/fixture.test-support'
import { cloudStorageModule } from './index'
import type { ToolExecutionContext } from '../../types'
it('pins connection across approval and consumes the snapshot once', async () => {
  const f = await fixture()
  try {
    const mod = cloudStorageModule(() => f.service)
    const ctx: ToolExecutionContext = {
      conversationId: 'chat',
      agentRunId: 'turn',
      trustedWorkspace: { kind: 'local', rootPath: f.root, workspaceKey: f.root },
    }
    const query = vi.spyOn(f.service, 'query')
    const args = {}
    expect(await mod.getExecutionPolicy?.('drive_status', args, ctx)).toMatchObject({
      riskLevel: 'read',
    })
    await f.credentials.reload()
    expect(await mod.execute('drive_status', args, ctx)).toMatchObject({ code: 'stale' })
    expect(await mod.execute('drive_status', args, ctx)).toMatchObject({ code: 'stale' })
    expect(query).not.toHaveBeenCalled()
  } finally {
    await f.close()
  }
})

import { fakeDrive } from '../../../cloud-storage/fixture.test-support'
import { McpToolHost } from '../../../agent-core/tools/tool-host'
import { PermissionManager } from '../../permission'
it('classifies binding as a write and performs it without approval in full access, with a project identity distinct from execution', async () => {
  const f = await fixture()
  const manager = new PermissionManager({
    isDestroyed: () => false,
    webContents: { send: vi.fn() },
  } as never)
  const prompt = vi.spyOn(manager, 'requestConfirmation').mockResolvedValue(false)
  const host = new McpToolHost(manager)
  try {
    fakeDrive()
    const mod = cloudStorageModule(() => f.service)
    const ctx: ToolExecutionContext = {
      conversationId: 'chat',
      agentRunId: 'turn',
      permissionMode: 'full',
      agentBackend: 'codex',
      trustedWorkspace: {
        kind: 'local',
        rootPath: f.directory,
        workspaceKey: f.root,
        execution: 'session-worktree',
      },
    }
    const args = { folderId: 'external', requestId: crypto.randomUUID() }
    expect(await mod.getExecutionPolicy?.('drive_bind', args, ctx)).toMatchObject({
      riskLevel: 'write',
      requireConfirmation: true,
      allowAlways: false,
    })
    host.registerModule(mod)
    const port = await host.start()
    const token = host.createToolSession(ctx)
    const call = async (name: string, params: object) => {
      const r = await fetch('http://127.0.0.1:' + port + '/mcp?session=' + token, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: params },
        }),
      })
      return (await r.json()).result
    }
    expect((await call('drive_bind', args)).isError).not.toBe(true)
    const read = await call('drive_status', {})
    expect(JSON.parse(read.content[0].text).status.binding).toBe('external')
    expect((await call('drive_bind', { ...args, folderId: 'work' })).content[0].text).toContain(
      'stale',
    )
    expect(prompt).not.toHaveBeenCalled()
  } finally {
    await host.stop()
    vi.unstubAllGlobals()
    await f.close()
  }
})

it.each(['disabled', 'aborted'])('revokes unexecuted binding snapshots when %s', async (reason) => {
  const f = await fixture()
  try {
    const mod = cloudStorageModule(() => f.service)
    const controller = new AbortController()
    const ctx: ToolExecutionContext = {
      conversationId: 'chat',
      agentRunId: 'turn',
      abortSignal: controller.signal,
      sessionEndSignal: new AbortController().signal,
      trustedWorkspace: { kind: 'local', rootPath: f.root, workspaceKey: f.root },
    }
    const args = { folderId: 'external', requestId: crypto.randomUUID() }
    const bind = vi.spyOn(f.service, 'bind')
    await mod.getExecutionPolicy?.('drive_bind', args, ctx)
    if (reason === 'disabled') await mod.onDisabled?.()
    else controller.abort()
    expect(await mod.execute('drive_bind', args, ctx)).toMatchObject({ code: 'stale' })
    expect(bind).not.toHaveBeenCalled()
  } finally {
    await f.close()
  }
})
