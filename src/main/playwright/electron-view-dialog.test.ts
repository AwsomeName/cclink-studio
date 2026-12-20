import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { scopeViewDialogs } from './electron-view-dialog'

function fixture() {
  const events = Object.assign(new EventEmitter(), { isDestroyed: () => false })
  const native = vi.fn((_details: object, _answer: () => void) => {})
  events.on('-run-dialog', native)
  const background = vi.fn(() => true)
  const install = (explicit?: () => boolean) =>
    scopeViewDialogs(events as unknown as WebContents, background, explicit)
  return { events, native, background, install }
}

describe('per-view native dialogs', () => {
  it('checks visibility on each event and returns the same native handler on release', () => {
    const { events, native, background, install } = fixture()
    const scope = install()
    const answer = vi.fn()
    events.emit('-run-dialog', { dialogType: 'confirm' }, answer)
    expect(scope.pending).toBe(true)
    expect(native).not.toHaveBeenCalled()
    scope.closed()
    background.mockReturnValue(false)
    events.emit('-run-dialog', { dialogType: 'confirm' }, answer)
    expect(native).toHaveBeenCalledWith({ dialogType: 'confirm' }, answer)
    background.mockReturnValue(true)
    events.emit('-run-dialog', { dialogType: 'prompt' }, answer)
    expect(native).toHaveBeenCalledTimes(2)
    scope.dispose()
    scope.dispose()
    expect(answer).not.toHaveBeenCalled()
    expect(events.rawListeners('-run-dialog')).toEqual([native])
  })

  it('reserves only an explicitly awaited foreground dialog and returns it on timeout', () => {
    const { events, native, background, install } = fixture()
    background.mockReturnValue(false)
    const explicit = vi.fn(() => true)
    const scope = install(explicit)
    const answer = vi.fn()
    events.emit('-run-dialog', { dialogType: 'confirm' }, answer)
    expect(scope.pending).toBe(false)
    expect(native).not.toHaveBeenCalled()
    scope.closed()
    scope.returnForegroundToUser()
    expect(native).not.toHaveBeenCalled()
    events.emit('-run-dialog', { dialogType: 'alert' }, answer)
    scope.returnForegroundToUser()
    scope.returnForegroundToUser()
    expect(native).toHaveBeenCalledExactlyOnceWith({ dialogType: 'alert' }, answer)
    explicit.mockReturnValue(false)
    events.emit('-run-dialog', { dialogType: 'confirm' }, answer)
    expect(native).toHaveBeenCalledTimes(2)
    scope.dispose()
    expect(answer).not.toHaveBeenCalled()
  })

  it('cancels only the still pending question if ownership ends during a dialog', () => {
    const { events, install } = fixture()
    const scope = install()
    const answer = vi.fn()
    events.emit('-run-dialog', { dialogType: 'confirm' }, answer)
    scope.dispose()
    expect(answer).toHaveBeenCalledExactlyOnceWith(false, '')
  })

  it('leaves an unrecognized listener arrangement untouched', () => {
    const { events, install } = fixture()
    events.on('-run-dialog', vi.fn())
    const previous = events.rawListeners('-run-dialog')
    expect(install).toThrow('不兼容')
    expect(events.rawListeners('-run-dialog')).toEqual(previous)
  })
})
