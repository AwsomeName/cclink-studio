import { describe, expect, it } from 'vitest'
import { slotBrowserTabFor } from './browser-host-slot'

describe('browser host slot', () => {
  it('projects the hosted page only while its owner Tab is active', () => {
    const slot = { ownerTabId: 'task', browserTabId: 'page', element: {} as HTMLElement }
    expect(slotBrowserTabFor('task', slot)).toBe('page')
    expect(slotBrowserTabFor('other', slot)).toBeNull()
    expect(slotBrowserTabFor(undefined, slot)).toBeNull()
    expect(slotBrowserTabFor('task', null)).toBeNull()
  })
})
