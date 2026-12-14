import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  },
}))

import { registerCodexRecoveryIpc } from './codex-recovery-ipc'

describe('codex recovery IPC', () => {
  const getSnapshot = vi.fn()
  const event = { sender: { id: 7 } }
  beforeEach(() => {
    handlers.clear()
    getSnapshot.mockReset()
    registerCodexRecoveryIpc(
      { getSnapshot, setSection: vi.fn() },
      { assert: () => {}, isTrusted: () => true },
      {
        canAccess: (_id, path) => path === '/w/a',
        isConversationBusy: () => false,
        codexHome: '/missing-codex-home',
      },
    )
  })

  it('refuses projects this window cannot access and malformed input', async () => {
    expect(await handlers.get('codexRecovery:scan')!(event, '/w/b', null)).toEqual({
      success: false,
      error: '只能找回当前项目的会话',
    })
    expect(await handlers.get('codexRecovery:scan')!(event, 'relative', null)).toEqual({
      success: false,
      error: '参数无效',
    })
    expect(await handlers.get('codexRecovery:apply')!(event, '/w/a', null, [])).toEqual({
      success: false,
      error: '参数无效',
    })
    expect(getSnapshot).not.toHaveBeenCalled()
  })

  it('reports a computer without Codex records', async () => {
    expect(await handlers.get('codexRecovery:scan')!(event, '/w/a', null)).toEqual({
      success: true,
      value: { items: [], failedFiles: 0, message: '未找到本机 Codex 记录' },
    })
  })
})
