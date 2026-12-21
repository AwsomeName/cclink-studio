import { it, expect, describe } from 'vitest'
import { TerminalSessionRegistry } from './terminal-session-registry'
import { terminalReadModule } from './terminal-mounts'
import { TerminalOutputReader } from './terminal-output-reader'
import type { TerminalSessionStore } from './terminal-session-store'
import type { ToolExecutionContext } from '../agent-core/tools/types'
import type { TerminalRuntimeRef } from '../../shared/terminal'
const runtime: TerminalRuntimeRef = {
  location: 'local',
  transport: 'local',
  backend: 'local-shell',
  workspaceRef: { kind: 'local', path: '/project' },
}
function setup() {
  const registry = new TerminalSessionRegistry()
  registry.register({ sessionId: 'a', runtime })
  const { mounts } = registry
  mounts.attach('a', 'tab')
  const key = mounts.mount('a', 'tab', 'chat')
  const controller = new AbortController()
  const context: ToolExecutionContext = {
    terminalMounts: [{ key, tabId: 'tab', ref: 't1' }],
    agentRunId: 'run',
    conversationId: 'chat',
    sessionEndSignal: controller.signal,
    trustedWorkspace: { kind: 'local', workspaceKey: '/project', rootPath: '/project' },
  }
  const outputBuffer = [
    { id: 'i', kind: 'input', text: 'private input' },
    { id: 'x', kind: 'stdout', text: 'failed\n' },
  ]
  const module = terminalReadModule({
    terminalSessionRegistry: registry,
    terminalSessionStore: {
      getSession: async () => ({ runtime, status: 'running', outputBuffer }),
    } as unknown as TerminalSessionStore,
  })
  const read = (args: Record<string, unknown> = { ref: 't1' }, ctx = context) =>
    module.execute('terminal_read_output', args, ctx)
  return { registry, mounts, key, module, outputBuffer, context, controller, read }
}
describe('mounted terminal', () => {
  it('reads the same PTY again, omits input, respects clear and revoke during reads', async () => {
    const { read, outputBuffer, mounts, key } = setup()
    expect(await read()).toMatchObject({ output: 'failed' })
    outputBuffer.push({ id: 'y', kind: 'stderr', text: 'passed\n' })
    expect(await read()).toMatchObject({ output: 'failed\npassed' })
    mounts.clear('a', 'x')
    expect(await read()).toMatchObject({ output: 'passed' })
    const pending = read()
    mounts.revoke(key)
    await expect(pending).rejects.toThrow()
  })
  it('denies wrong scope, task, tab, run, raw session input, cancellation and replacement', async () => {
    const { read, module, context, key, mounts, controller } = setup()
    expect(module.isVisible?.({})).toBe(false)
    for (const ctx of [
      { ...context, conversationId: 'b' },
      { ...context, agentRunId: '' },
      { ...context, ownerExecutionId: 'worker' },
      { ...context, terminalMounts: [{ ref: 't1', tabId: 'other', key }] },
      { ...context, trustedWorkspace: { kind: 'global' as const, workspaceKey: null } },
    ])
      await expect(read(undefined, ctx)).rejects.toThrow()
    await expect(read({ ref: 't1', sessionId: 'b' })).rejects.toThrow()
    await expect(read({ ref: 't2' })).rejects.toThrow()
    controller.abort()
    await expect(read()).rejects.toThrow()
    mounts.close('a')
    mounts.attach('a', 'tab')
    expect(mounts.resolve(key, 'chat')).toBeUndefined()
  })
  it('retires the previous PTY grant when the tab restarts', async () => {
    const { mounts, registry, read } = setup()
    registry.register({ sessionId: 'b', runtime })
    mounts.attach('b', 'tab')
    await expect(read()).rejects.toThrow('已失效')
    expect(() => mounts.mount('a', 'tab', 'chat')).toThrow()
  })
  it('joins split escapes, masks before paging and fails closed on old cursors', () => {
    const reader = new TerminalOutputReader()
    const chunks = [
      { id: '1', text: 'old\r\n\x1b[3' },
      { id: '2', text: '1mERROR\x1b[0m\r\nTOKEN=foo' },
      { id: '3', text: 'bar\n' + 'OK\n'.repeat(199) },
    ]
    const page = reader.read({ ref: 't1' }, chunks)
    expect(page.lines).toBe(200)
    expect(page.output).not.toContain('foobar')
    expect(page.masked).toBe(1)
    expect(() => reader.read({ ref: 't2', before: page.before }, chunks)).toThrow()
    expect(reader.read({ ref: 't1', before: page.before }, chunks).output).toBe('old\nERROR')
    expect(() => reader.read({ ref: 't1', before: page.before }, chunks)).toThrow()
    expect(reader.read({ ref: 't1' }, [{ id: 'x', text: 'before\x1b[2Jafter' }]).output).toBe(
      'after',
    )
  })
  it.each(['\x1b[2J', '\x1b[3J', '\x1bc'])(
    'invalidates older pages on a split screen reset %j but preserves them on append',
    (reset) => {
      const reader = new TerminalOutputReader()
      const chunks = [{ id: '1', text: 'older\n' + 'ok\n'.repeat(200) }]
      const { before } = reader.read({ ref: 't1' }, chunks)
      chunks.push({ id: '2', text: 'append\n' })
      expect(reader.read({ ref: 't1', before }, chunks).output).toBe('older')
      chunks.push({ id: '3', text: reset.slice(0, -1) })
      const page = reader.read({ ref: 't1' }, chunks)
      expect(page.before).toBeTruthy()
      chunks.push({ id: '4', text: reset.slice(-1) + 'after\n' })
      expect(() => reader.read({ ref: 't1', before: page.before }, chunks)).toThrow('输出已变化')
      expect(reader.read({ ref: 't1' }, chunks).output).toBe('after')
    },
  )
  it('bounds unicode output and per-run quota', () => {
    const reader = new TerminalOutputReader()
    const chunks = [{ id: 'a', text: '中'.repeat(40000) }]
    for (let i = 0; i < 3; i++) {
      const page = reader.read({ ref: 't1' }, chunks)
      expect(page.output).not.toContain('�')
      expect(Buffer.byteLength(page.output)).toBeLessThanOrEqual(32768)
      expect(page.truncated).toBe(true)
    }
    reader.read({ ref: 't1' }, chunks)
    expect(() => reader.read({ ref: 't1' }, chunks)).toThrow()
  })
})
