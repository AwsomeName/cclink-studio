import { mkdirSync, mkdtempSync, writeFileSync, appendFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ root: '' }))
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  app: { getPath: () => paths.root },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  },
}))

import { WorkspaceStateService } from '../workspace/workspace-state-service'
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
        claudeConfigDir: '/missing-claude',
      },
    )
  })

  it('refuses projects this window cannot access and malformed input', async () => {
    expect(await handlers.get('codexRecovery:scan')!(event, '/w/b', null)).toEqual({
      success: false,
      error: '只能导入当前项目的会话',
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

  it('round trips through real workspace files and appends after a fresh service load', async () => {
    const root = (paths.root = mkdtempSync(join(tmpdir(), 'conversation-ipc-')))
    try {
      const cwd = join(root, 'workspace')
      const folder = join(root, 'projects', 'folder')
      mkdirSync(cwd)
      mkdirSync(folder, { recursive: true })
      const file = join(folder, 'external.jsonl')
      const line = (uuid: string) =>
        JSON.stringify({
          type: 'user',
          uuid,
          cwd,
          sessionId: 'external',
          message: { content: uuid },
          timestamp: 1000,
        }) + '\n'
      writeFileSync(file, line('first'))
      async function start() {
        const state = new WorkspaceStateService()
        await state.loadState()
        registerCodexRecoveryIpc(
          state,
          { assert: () => {}, isTrusted: () => true },
          {
            canAccess: () => true,
            isConversationBusy: () => false,
            codexHome: root,
            claudeConfigDir: root,
          },
        )
        return state
      }
      const apply = () =>
        handlers.get('codexRecovery:apply')!(event, cwd, 'local:test', ['claude:external'])
      const first = await start()
      expect(await apply()).toMatchObject({ success: true, value: [{ kind: 'create', ok: true }] })
      await first.flush()
      const second = await start()
      expect(await handlers.get('codexRecovery:scan')!(event, cwd, 'local:test')).toMatchObject({
        success: true,
        value: { items: [] },
      })
      appendFileSync(file, line('second'))
      expect(await apply()).toMatchObject({ success: true, value: [{ kind: 'append', ok: true }] })
      await second.flush()
      const snapshot = await second.getSnapshot(cwd, 'local:test')
      const section = snapshot.sections.agentConversations as {
        conversations: Record<string, unknown>
      }
      expect(Object.values(section.conversations)).toMatchObject([
        {
          sessionId: null,
          importedFrom: { source: 'claude', sessionId: 'external', lastTurnId: 'second' },
          messages: [{ id: 'codex-first-user' }, { id: 'codex-second-user' }],
        },
      ])
    } finally {
      // flush() intentionally excludes the background Documents copy. Let it finish during retries.
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  })

  it('reports a computer without Codex records', async () => {
    expect(await handlers.get('codexRecovery:scan')!(event, '/w/a', null)).toEqual({
      success: true,
      value: { items: [], failedFiles: 0, hiddenCount: 0, message: '没有可导入的会话' },
    })
  })
})
