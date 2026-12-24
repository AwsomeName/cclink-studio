import { describe, expect, it, vi } from 'vitest'
import type { TerminalExecutionAdapter } from './terminal-execution-adapter'
import { CompositeTerminalExecutionAdapter } from './terminal-composite-execution-adapter'

function adapter(backend: 'local-shell' | 'remote-shell'): TerminalExecutionAdapter {
  return {
    backend,
    start: vi.fn(async (input) => ({ sessionId: input.sessionId, status: 'running' as const })),
    write: vi.fn(async () => undefined),
    resize: vi.fn(async () => undefined),
    terminate: vi.fn(async () => undefined),
    onEvent: vi.fn(() => () => undefined),
  }
}

describe('CompositeTerminalExecutionAdapter', () => {
  it('CodexHost 只分派到已绑定的主机，不回退到 CCLink 或本机', async () => {
    const local = adapter('local-shell')
    const remote = adapter('remote-shell')
    const codexhost = { ...adapter('remote-shell'), invalidate: vi.fn() }
    const runtime = {
      location: 'remote',
      transport: 'codexhost',
      backend: 'remote-shell',
      endpointId: 'machine',
      cwd: '/work',
      workspaceRef: {
        kind: 'remote',
        transport: 'codexhost',
        endpointId: 'machine',
        workspaceId: '/work',
        path: '/work',
      },
    } as const
    const input = { sessionId: 's', runtime }
    await expect(
      new CompositeTerminalExecutionAdapter({ local, remote }).start(input),
    ).rejects.toThrow('未就绪')
    const composite = new CompositeTerminalExecutionAdapter({ local, remote, codexhost })
    await expect(
      composite.start({ ...input, runtime: { ...runtime, transport: 'cclink' } }),
    ).rejects.toThrow('目标不匹配')
    await composite.start(input)
    await composite.write({ sessionId: 's', actor: 'user', data: 'pwd\r' })
    expect(codexhost.write).toHaveBeenCalledOnce()
    expect(local.start).not.toHaveBeenCalled()
    expect(remote.start).not.toHaveBeenCalled()
  })
  it('按 runtime location 把远程工作区交给 CCLink adapter', async () => {
    const local = adapter('local-shell')
    const remote = adapter('remote-shell')
    const composite = new CompositeTerminalExecutionAdapter({ local, remote })
    await composite.start({
      sessionId: 'terminal-remote',
      runtime: {
        location: 'remote',
        transport: 'cclink',
        backend: 'remote-shell',
        endpointId: 'agent-1',
        workspaceRef: {
          kind: 'remote',
          transport: 'cclink',
          endpointId: 'agent-1',
          workspaceId: 'workspace-1',
          path: '/srv/project',
        },
      },
    })
    expect(remote.start).toHaveBeenCalledOnce()
    expect(local.start).not.toHaveBeenCalled()
    await composite.write({ sessionId: 'terminal-remote', data: 'pwd\r', actor: 'user' })
    expect(remote.write).toHaveBeenCalledOnce()
    await expect(composite.terminate('terminal-remote', 'detach')).rejects.toThrow('只读视图')
    expect(remote.terminate).not.toHaveBeenCalled()
  })
})
