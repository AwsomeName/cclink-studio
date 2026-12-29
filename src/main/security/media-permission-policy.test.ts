import { describe, expect, it, vi } from 'vitest'
import {
  applyMediaPermissionPolicy,
  decideMediaCheck,
  decideMediaRequest,
} from './media-permission-policy'

describe('media permission policy', () => {
  it('allows audio-only requests from the main workbench', () => {
    expect(decideMediaRequest(7, 7, { mediaTypes: ['audio'] })).toBe(true)
  })

  it('denies embedded pages and other windows, even in the same session', () => {
    expect(decideMediaRequest(12, 7, { mediaTypes: ['audio'] })).toBe(false)
    expect(decideMediaRequest(null, 7, { mediaTypes: ['audio'] })).toBe(false)
    expect(decideMediaRequest(7, null, { mediaTypes: ['audio'] })).toBe(false)
  })

  it('denies camera and empty requests from the main workbench', () => {
    expect(decideMediaRequest(7, 7, { mediaTypes: ['video'] })).toBe(false)
    expect(decideMediaRequest(7, 7, { mediaTypes: ['audio', 'video'] })).toBe(false)
    expect(decideMediaRequest(7, 7, {})).toBe(false)
  })

  it('checks follow the same rule', () => {
    expect(decideMediaCheck(7, 7, 'audio')).toBe(true)
    expect(decideMediaCheck(7, 7, 'video')).toBe(false)
    expect(decideMediaCheck(9, 7, 'audio')).toBe(false)
  })

  it('leaves every other permission as Electron grants it today', () => {
    let request: ((...args: unknown[]) => void) | undefined
    let check: ((...args: unknown[]) => boolean) | undefined
    const session = {
      setPermissionRequestHandler: (handler: typeof request) => (request = handler),
      setPermissionCheckHandler: (handler: typeof check) => (check = handler),
    }
    applyMediaPermissionPolicy(session as never, { mainWebContentsId: () => 7 })
    const callback = vi.fn()
    request?.({ id: 12 }, 'notifications', callback, {})
    request?.({ id: 12 }, 'clipboard-sanitized-write', callback, {})
    request?.({ id: 12 }, 'media', callback, { mediaTypes: ['audio'] })
    request?.({ id: 7 }, 'media', callback, { mediaTypes: ['audio'] })
    expect(callback.mock.calls.map((call) => call[0])).toEqual([true, true, false, true])
    expect(check?.({ id: 12 }, 'notifications', '', {})).toBe(true)
    expect(check?.({ id: 12 }, 'media', '', { mediaType: 'audio' })).toBe(false)
  })
})

it('only allows explicit empty media types for a ticketed workbench', () => {
  const allow = vi.fn(() => true)
  expect(decideMediaRequest(7, 7, { mediaTypes: [] })).toBe(false)
  expect(decideMediaRequest(8, 7, { mediaTypes: [] }, allow)).toBe(false)
  expect(decideMediaRequest(7, 7, {}, allow)).toBe(false)
  expect(decideMediaRequest(7, 7, { mediaTypes: ['video'] }, allow)).toBe(false)
  expect(decideMediaRequest(7, 7, { mediaTypes: ['audio', 'video'] }, allow)).toBe(false)
  expect(decideMediaRequest(7, 7, { mediaTypes: [] }, allow)).toBe(true)
  expect(allow).toHaveBeenCalledExactlyOnceWith(7)
})
