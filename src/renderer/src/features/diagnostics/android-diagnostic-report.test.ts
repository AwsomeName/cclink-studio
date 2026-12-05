import { describe, expect, it } from 'vitest'
import type { AndroidDiagnostics } from '@shared/ipc/android'
import { formatAndroidDiagnostic } from './android-diagnostic-report'

const base: AndroidDiagnostics = {
  adbPath: '/opt/homebrew/bin/adb',
  searchedPaths: ['/opt/homebrew/bin/adb', 'PATH'],
  serverReachable: true,
  devices: [],
  boundSerial: null,
  activeSerial: null,
  activeSource: null,
}

const capabilities = [
  {
    name: 'android',
    label: 'Android 真机',
    state: 'unavailable',
    available: false,
    reason: '未连接用户真机',
    updatedAt: 1,
  },
  { name: 'agent-device', label: '设备语义操作', state: 'ready', available: true, updatedAt: 1 },
  { name: 'browser', label: '浏览器', state: 'ready', available: true, updatedAt: 1 },
]

describe('formatAndroidDiagnostic', () => {
  it('names a missing adb as the root cause and lists searched paths', () => {
    const report = formatAndroidDiagnostic(
      {
        ...base,
        adbPath: null,
        adbPathError: '未找到 adb 二进制。',
        serverReachable: false,
        serverError: 'connect ECONNREFUSED 127.0.0.1:5037',
      },
      capabilities,
    )
    expect(report).toContain('结论：本机未找到 adb')
    expect(report).toContain('adb：未找到（未找到 adb 二进制。）')
    expect(report).toContain('adb server：不可连接（connect ECONNREFUSED 127.0.0.1:5037）')
    expect(report).toContain('adb 搜索位置：')
    expect(report).toContain('  - PATH')
    expect(report).toContain('Android 真机：unavailable · 未连接用户真机')
    expect(report).not.toContain('浏览器')
  })

  it('distinguishes unauthorized devices and masks serials', () => {
    const report = formatAndroidDiagnostic(
      { ...base, devices: [{ serial: 'R5CT12345678', state: 'unauthorized' }] },
      capabilities,
    )
    expect(report).toContain('检测到设备但不可用（unauthorized）')
    expect(report).toContain('R5CT…78 · unauthorized')
    expect(report).not.toContain('R5CT12345678')
    expect(report).not.toContain('adb 搜索位置')
  })

  it('reports a detected but unconnected device and a connected one', () => {
    const devices = [{ serial: '192.168.1.5:5555', state: 'device' }]
    expect(formatAndroidDiagnostic({ ...base, devices }, capabilities)).toContain(
      '检测到可用设备，但尚未在 Studio 中连接',
    )
    const connected = formatAndroidDiagnostic(
      {
        ...base,
        devices,
        boundSerial: '192.168.1.5:5555',
        activeSerial: '192.168.1.5:5555',
        activeSource: 'physical',
      },
      capabilities,
    )
    expect(connected).toContain('结论：真机已连接')
    expect(connected).toContain('活跃设备：192.…55 · physical')
  })

  it('keeps the adb chain when capabilities fail', () => {
    const report = formatAndroidDiagnostic(base, new Error('agent ipc down'))
    expect(report).toContain('Agent 能力：采集失败（agent ipc down）')
    expect(report).toContain('adb server：可连接')
  })
})
