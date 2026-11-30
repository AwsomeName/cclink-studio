import { beforeEach, describe, expect, it } from 'vitest'
import { getBrowserSiteLabel, useBrowserAddressBarStore } from './browser-address-bar-store'

describe('useBrowserAddressBarStore', () => {
  beforeEach(() => {
    useBrowserAddressBarStore.setState({ editingTabId: null, pages: {} })
  })

  it('edits one tab at a time and stops on tab switch', () => {
    const store = useBrowserAddressBarStore.getState()
    store.startEditing('a')
    expect(useBrowserAddressBarStore.getState().editingTabId).toBe('a')
    store.stopEditing('b')
    expect(useBrowserAddressBarStore.getState().editingTabId).toBe('a')
    store.startEditing('b')
    expect(useBrowserAddressBarStore.getState().editingTabId).toBe('b')
    store.stopAllEditing()
    expect(useBrowserAddressBarStore.getState().editingTabId).toBeNull()
  })

  it('stops editing when the user clicks into the page', () => {
    const store = useBrowserAddressBarStore.getState()
    store.applyPageSignals('a', { loading: false, pagePointerSequence: 3 })
    store.startEditing('a')
    store.applyPageSignals('a', { loading: true })
    expect(useBrowserAddressBarStore.getState().editingTabId).toBe('a')
    expect(useBrowserAddressBarStore.getState().pages.a?.loading).toBe(true)
    store.applyPageSignals('a', { pagePointerSequence: 4 })
    expect(useBrowserAddressBarStore.getState().editingTabId).toBeNull()
  })

  it('ignores page clicks in a tab that is not being edited', () => {
    const store = useBrowserAddressBarStore.getState()
    store.applyPageSignals('a', { pagePointerSequence: 0 })
    store.startEditing('b')
    store.applyPageSignals('a', { pagePointerSequence: 1 })
    expect(useBrowserAddressBarStore.getState().editingTabId).toBe('b')
  })
})

describe('getBrowserSiteLabel', () => {
  it('shows the host of web pages without www', () => {
    expect(getBrowserSiteLabel('https://passport.jlc.com/window/login?appId=JLC')).toBe(
      'passport.jlc.com',
    )
    expect(getBrowserSiteLabel('http://www.example.com/a')).toBe('example.com')
    expect(getBrowserSiteLabel('http://127.0.0.1:5173/')).toBe('127.0.0.1')
  })

  it('returns null for blank, internal or invalid addresses', () => {
    expect(getBrowserSiteLabel('')).toBeNull()
    expect(getBrowserSiteLabel(undefined)).toBeNull()
    expect(getBrowserSiteLabel('about:blank')).toBeNull()
    expect(getBrowserSiteLabel('file:///tmp/a.html')).toBeNull()
    expect(getBrowserSiteLabel('not a url')).toBeNull()
  })
})
