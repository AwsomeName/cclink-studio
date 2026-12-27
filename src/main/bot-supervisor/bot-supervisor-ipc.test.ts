import { mkdtempSync, mkdirSync, realpathSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { botSupervisorIpc } from '../../shared/ipc/bot-supervisor'
import {
  createTrustedRendererRegistry,
  disposeTrustedIpcRegistrations,
} from '../ipc/trusted-renderer-guard'
import { FileService } from '../fs/file-service'
import { BotSupervisorRuntime } from './bot-supervisor-runtime'
import { BotWorktreeManager } from './bot-worktree-manager'
import { registerBotSupervisorIpc } from './bot-supervisor-ipc'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  ipcMain: {
    handle: (key: string, fn: (...args: unknown[]) => unknown) => handlers.set(key, fn),
    removeHandler: (key: string) => handlers.delete(key),
  },
}))
it('enforces trusted foreground generation, current FileService root and resolved project identity before any materialization', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'bot-ipc-')))
  const root = join(home, 'project'),
    data = join(home, 'data')
  mkdirSync(root)
  mkdirSync(data)
  const guard = createTrustedRendererRegistry()
  let generation = 1
  guard.workspaceActivation = () => ({ workspacePath: root, generation })
  const files = new FileService({ getActiveWorkspace: () => root })
  const runtime = new BotSupervisorRuntime({
    scope: 'project',
    userData: data,
    trees: new BotWorktreeManager(home, data),
    affairs: { dispatch: vi.fn() },
    decisions: { decide: vi.fn() },
    changed: vi.fn(),
  })
  const projectId = vi.fn(async () => 'p')
  try {
    registerBotSupervisorIpc({ runtime, guard, fileService: files, projectId })
    const request = { projectId: 'p', rootPath: root, enabled: true }
    const event = { sender: { id: 1 } }
    const set = handlers.get(botSupervisorIpc.setEnabled.channel)!
    expect(() => set(event, 1, request)).toThrow()
    vi.spyOn(guard, 'assert').mockImplementation(() => {})
    expect(() => set(event, 0, request)).toThrow('工作空间已变化')
    expect(() => set(event, 1, { ...request, rootPath: home })).toThrow('不一致')
    expect(await set(event, 1, { ...request, workspacePath: root })).toMatchObject({
      success: false,
    })
    expect(await set(event, 1, { ...request, projectId: 'other' })).toMatchObject({
      success: false,
    })
    projectId.mockImplementationOnce(async () => {
      generation++
      return 'p'
    })
    expect(await set(event, 1, request)).toMatchObject({ success: false })
    expect(existsSync(join(root, 'Bot'))).toBe(false)
    expect(await set(event, 2, request)).toEqual({ success: true, data: true })
    expect(existsSync(join(root, 'Bot/SOUL.md'))).toBe(true)
    const command = handlers.get(botSupervisorIpc.command.channel)!
    const reset = {
      projectId: 'p',
      rootPath: root,
      taskId: 'task',
      expectedHash: 'a'.repeat(64),
      action: 'reset_baseline',
    }
    const invoke = vi.spyOn(runtime, 'command').mockImplementation(() => {})
    expect(await command(event, 2, { ...reset, base: 'HEAD~1' })).toMatchObject({ success: false })
    expect(invoke).not.toHaveBeenCalled()
    expect(await command(event, 2, reset)).toMatchObject({ success: true })
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({ root }),
      reset.taskId,
      reset.expectedHash,
      reset.action,
      undefined,
    )
  } finally {
    disposeTrustedIpcRegistrations(guard)
    await runtime.stop()
    rmSync(home, { force: true, recursive: true })
  }
  expect(handlers.size).toBe(0)
})
