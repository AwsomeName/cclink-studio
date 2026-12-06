import { beforeEach, describe, expect, it, vi } from 'vitest'

const existsSync = vi.fn<(path: string) => boolean>()
const getDevices = vi.fn()

vi.mock('fs', () => ({ existsSync: (path: string) => existsSync(path) }))
vi.mock('./android-platform', () => ({
  getAdbPath: () => '/studio/android-sdk/platform-tools/adb',
  getExternalSdkRoots: () => ['/home/sdk'],
  withExe: (name: string) => name,
  isWindows: () => false,
}))
vi.mock('./node-adb-connector', () => ({ NodeAdbServerConnector: class {} }))
vi.mock('@yume-chan/adb', () => ({
  AdbServerClient: class {
    getDevices = getDevices
  },
}))
vi.mock('child_process', () => ({
  execFile: (
    _file: string,
    _args: string[],
    _options: unknown,
    callback: (err: Error | null, stdout: string, stderr: string) => void,
  ) => callback(new Error('not found'), '', ''),
  exec: (_cmd: string, _options: unknown, callback: (err: Error | null) => void) =>
    callback(new Error('not found')),
}))

const { AdbBridge } = await import('./adb-bridge')

describe('AdbBridge.getDiagnostics', () => {
  beforeEach(() => {
    existsSync.mockReset()
    getDevices.mockReset()
  })

  it('reports missing adb and unreachable server instead of an empty device list', async () => {
    existsSync.mockReturnValue(false)
    getDevices.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:5037'))

    const result = await new AdbBridge().getDiagnostics()

    expect(result.adbPath).toBeNull()
    expect(result.adbPathError).toContain('未找到 adb')
    expect(result.searchedPaths).toEqual([
      '/studio/android-sdk/platform-tools/adb',
      '/home/sdk/platform-tools/adb',
      '/usr/local/bin/adb',
      '/opt/homebrew/bin/adb',
      'PATH',
    ])
    expect(result.serverReachable).toBe(false)
    expect(result.serverError).toContain('ECONNREFUSED')
    expect(result.devices).toEqual([])
  })

  it('lists devices with their state, including unauthorized ones', async () => {
    existsSync.mockImplementation((path) => path === '/opt/homebrew/bin/adb')
    getDevices.mockResolvedValue([{ serial: 'R5CT1234', state: 'unauthorized' }])

    const bridge = new AdbBridge()
    bridge.setSerial('R5CT1234')
    const result = await bridge.getDiagnostics()

    expect(result.adbPath).toBe('/opt/homebrew/bin/adb')
    expect(result.adbPathError).toBeUndefined()
    expect(result.serverReachable).toBe(true)
    expect(result.devices).toEqual([{ serial: 'R5CT1234', state: 'unauthorized' }])
    expect(result.boundSerial).toBe('R5CT1234')
  })
})

describe('AdbBridge.discoverAdb', () => {
  beforeEach(() => existsSync.mockReset())

  it("forgets a found adb once it is removed (e.g. Studio's copy was uninstalled)", async () => {
    const studioAdb = '/studio/android-sdk/platform-tools/adb'
    let installed = true
    existsSync.mockImplementation((path) => installed && path === studioAdb)
    const bridge = new AdbBridge()
    await expect(bridge.discoverAdb()).resolves.toBe(studioAdb)

    installed = false
    await expect(bridge.discoverAdb()).rejects.toThrow('未找到 adb')
  })
})
