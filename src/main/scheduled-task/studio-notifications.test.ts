import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { AgentRuntimeRunRecord } from '../../shared/agent-protocol'
import { DEFAULT_SETTINGS } from '../../shared/settings-constants'
import { StudioNotifications } from './studio-notifications'
const shown = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  Notification: class extends EventEmitter {
    static isSupported() {
      return true
    }
    constructor(readonly options: unknown) {
      super()
    }
    show() {
      shown(this.options, this)
    }
    close() {
      this.emit('close')
    }
  },
}))
it('routes notification clicks without approving requests and only alerts for unseen runs', () => {
  const settings = { ...DEFAULT_SETTINGS }
  const service = new StudioNotifications(() => settings)
  const event = vi.fn()
  const win = {
    isDestroyed: () => false,
    isFocused: () => true,
    isMinimized: () => true,
    show: vi.fn(),
    restore: vi.fn(),
    focus: vi.fn(),
  }
  service.bind(win as unknown as BrowserWindow, event)
  const run = { conversationId: 'chat', runId: 'one', status: 'succeeded' } as AgentRuntimeRunRecord
  service.viewing = ['chat']
  service.run(run)
  service.approval('chat')
  service.viewing = []
  service.run(run)
  service.run({ ...run, runId: 'two', status: 'cancelled' })
  expect(shown).not.toHaveBeenCalled()
  service.approval('chat')
  expect(win.show).not.toHaveBeenCalled()
  shown.mock.calls[0][1].emit('click')
  expect(event).toHaveBeenCalledWith({ kind: 'conversation', id: 'chat' })
  expect(win.restore).toHaveBeenCalledOnce()
  settings.notifyPreview = false
  service.message('chat', 'one', 'hidden')
  expect(shown.mock.calls[1][0].body).not.toContain('hidden')
  expect(() => service.message('chat', 'one', 'again')).toThrow()
  settings.notifySuccess = false
  service.run({ ...run, runId: 'three' })
  expect(shown).toHaveBeenCalledTimes(2)
  service.run({ ...run, runId: 'four', status: 'failed' })
  service.run({ ...run, runId: 'four', status: 'failed' })
  expect(shown).toHaveBeenCalledTimes(3)
  service.dispose()
})
