import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAndroidStore } from '../../stores/android-store'
import { AndroidToolbar, describeAndroidToolbarStatus } from './AndroidToolbar'

afterEach(() => {
  useAndroidStore.getState().reset()
  vi.unstubAllGlobals()
})

describe('describeAndroidToolbarStatus', () => {
  it('combines manufacturer and model without duplicating repeated manufacturer prefix', () => {
    expect(
      describeAndroidToolbarStatus({
        deviceMode: 'physical',
        mirrorConnected: true,
        deviceInfo: {
          manufacturer: 'Xiaomi',
          model: '23127PN0CC',
          androidVersion: '14',
          sdkVersion: '34',
        },
        physicalDevices: [],
      }),
    ).toEqual({
      connected: true,
      deviceName: 'Xiaomi 23127PN0CC',
      statusLabel: '已连接',
    })

    expect(
      describeAndroidToolbarStatus({
        deviceMode: 'physical',
        mirrorConnected: true,
        deviceInfo: {
          manufacturer: 'Google',
          model: 'Google Pixel 8',
          androidVersion: '15',
          sdkVersion: '35',
        },
        physicalDevices: [],
      }),
    ).toEqual({
      connected: true,
      deviceName: 'Google Pixel 8',
      statusLabel: '已连接',
    })
  })

  it('falls back to discovered physical device or default label when disconnected', () => {
    expect(
      describeAndroidToolbarStatus({
        deviceMode: null,
        mirrorConnected: false,
        deviceInfo: null,
        physicalDevices: [
          { serial: 'R58M123', state: 'device', isEmulator: false, model: 'Pixel' },
        ],
      }),
    ).toEqual({
      connected: false,
      deviceName: 'Pixel',
      statusLabel: '未连接',
    })

    expect(
      describeAndroidToolbarStatus({
        deviceMode: null,
        mirrorConnected: false,
        deviceInfo: null,
        physicalDevices: [],
      }),
    ).toEqual({
      connected: false,
      deviceName: 'Android 设备',
      statusLabel: '未连接',
    })
  })
})

describe('AndroidToolbar PageBar rendering', () => {
  it('renders PageBar with SVG icons, and accessible labels on all buttons', () => {
    vi.stubGlobal('React', React)
    // Server rendering reads the store's initial state.
    const initial = useAndroidStore.getInitialState()
    const saved = { ...initial }
    Object.assign(initial, {
      deviceMode: 'physical',
      mirrorConnected: true,
      deviceInfo: {
        manufacturer: 'Google',
        model: 'Pixel 8',
        androidVersion: '15',
        sdkVersion: '35',
      },
      physicalDevices: [],
    })

    const html = renderToStaticMarkup(<AndroidToolbar />)
    Object.assign(initial, saved)
    expect(html).toContain('role="toolbar" aria-label="本页栏"')
    expect(html).toContain('Google Pixel 8')
    expect(html).toContain('已连接')
    expect(html.match(/<svg\b/g)?.length ?? 0).toBe(6)

    const buttons = html.match(/<button\b[^>]*>/g) ?? []
    expect(buttons).toHaveLength(6)
    for (const tag of buttons) {
      expect(tag).toMatch(/\btitle="[^"]+"/)
      expect(tag).toMatch(/\baria-label="[^"]+"/)
      expect(tag).not.toContain('disabled')
    }
  })

  it('disables controls and shows 未连接 when mirror is not connected', () => {
    vi.stubGlobal('React', React)
    const html = renderToStaticMarkup(<AndroidToolbar />)
    expect(html).toContain('Android 设备')
    expect(html).toContain('未连接')
    const buttons = html.match(/<button\b[^>]*>/g) ?? []
    expect(buttons).toHaveLength(6)
    for (const tag of buttons) {
      expect(tag).toContain('disabled=""')
    }
  })
})
