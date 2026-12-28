import { EventEmitter } from 'node:events'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeResourceStatus } from '../../shared/ipc/runtime-components'
import { InboxReader } from './inbox'

const dialog = vi.hoisted(() => ({ showMessageBox: vi.fn(), showOpenDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog }))
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof import('node:fs/promises')>()),
  realpath: vi.fn().mockRejectedValue(new Error('absent')),
}))
afterEach(() => {
  vi.clearAllMocks()
})

const sender = () =>
  Object.assign(new EventEmitter(), { id: 17, isDestroyed: () => false }) as unknown as WebContents

function setup(health: RuntimeResourceStatus['health'] = 'healthy', executable = process.execPath) {
  const release = vi.fn()
  const resource: RuntimeResourceStatus = {
    componentId: 'wechat-readonly',
    displayName: 'Reader',
    activation: 'domain-managed',
    constrainedVersion: '1',
    availableVersion: '1',
    installedVersion: health === 'healthy' ? '1' : null,
    health,
    phase: 'idle',
    updateAvailable: false,
    failure: null,
    progress: null,
  }
  const acquireRuntimeResource = vi.fn(async () => ({
    componentId: resource.componentId,
    root: '',
    version: '1',
    files: { 'wechat-readonly': executable },
    release,
  }))
  const reader = new InboxReader({ listRuntimeResources: () => [resource], acquireRuntimeResource })
  return { reader, release, acquireRuntimeResource }
}
describe('WeChat component and consent', () => {
  it('does not open a chooser or start a process without a supported component', async () => {
    const reader = new InboxReader()
    const window = sender()
    expect(await reader.request(window, { action: 'inspect' })).toEqual({
      kind: 'component',
      state: 'unavailable',
    })
    expect(await reader.request(window, { action: 'connect' })).toMatchObject({ kind: 'error' })
    expect(dialog.showOpenDialog).not.toHaveBeenCalled()
    expect(dialog.showMessageBox).not.toHaveBeenCalled()
  })
  it.each([
    ['not-installed', 'install'],
    ['damaged', 'repair'],
    ['healthy', 'managed'],
  ] as const)('reports %s without launching a reader', async (health, state) => {
    const { reader, acquireRuntimeResource } = setup(health)
    expect(await reader.request(sender(), { action: 'inspect' })).toEqual({
      kind: 'component',
      state,
    })
    expect(acquireRuntimeResource).not.toHaveBeenCalled()
  })
  it('locates the reader path for first-run guidance without launching it', async () => {
    const { reader, release, acquireRuntimeResource } = setup()
    const result = await reader.request(sender(), { action: 'locate' })
    expect(result).toEqual({ kind: 'located', path: process.execPath })
    expect(acquireRuntimeResource).toHaveBeenCalledWith('wechat-readonly')
    expect(release).toHaveBeenCalledTimes(1)
    expect(dialog.showMessageBox).not.toHaveBeenCalled()
    expect(dialog.showOpenDialog).not.toHaveBeenCalled()
  })
  it('reports unavailable when locating with no component', async () => {
    const result = await new InboxReader().request(sender(), { action: 'locate' })
    expect(result).toMatchObject({ kind: 'error' })
  })
  it('releases the verified component on cancelled confirmation, reload or disconnect', async ({
    onTestFinished,
  }) => {
    // The runner's Node executable can be world-writable. Control both permission cases.
    const dir = await mkdtemp(join(tmpdir(), 'inbox-consent-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const executable = join(dir, 'reader')
    await writeFile(executable, '')
    await chmod(executable, 0o777)
    const unsafe = setup('healthy', executable)
    expect(await unsafe.reader.request(sender(), { action: 'connect' })).toMatchObject({
      kind: 'error',
    })
    expect(unsafe.release).toHaveBeenCalledOnce()
    expect(dialog.showMessageBox).not.toHaveBeenCalled()
    await chmod(executable, 0o700)
    const { reader, release } = setup('healthy', executable)
    const window = sender()
    dialog.showMessageBox.mockResolvedValueOnce({ response: 0 }).mockResolvedValue({ response: 1 })
    expect(await reader.request(window, { action: 'connect' })).toEqual({ kind: 'cancelled' })
    expect(release).toHaveBeenCalledTimes(1)
    const result = await reader.request(window, { action: 'connect' })
    if (result.kind !== 'connected') throw new Error('expected consent')
    expect(await reader.request(window, { action: 'disconnect', handle: result.handle })).toEqual({
      kind: 'closed',
    })
    expect(release).toHaveBeenCalledTimes(2)
    await reader.request(window, { action: 'connect' })
    window.emit('did-start-loading')
    window.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
    window.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    expect(release).toHaveBeenCalledTimes(2)
    window.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(release).toHaveBeenCalledTimes(3)
    for (const event of ['render-process-gone', 'destroyed']) {
      await reader.request(window, { action: 'connect' })
      window.emit(event)
      expect(window.listenerCount('did-start-navigation')).toBe(0)
      expect(window.listenerCount('destroyed')).toBe(0)
      expect(window.listenerCount('render-process-gone')).toBe(0)
    }
    expect(release).toHaveBeenCalledTimes(5)
    reader.dispose()
    expect(dialog.showOpenDialog).not.toHaveBeenCalled()
  })
  it.for(['preview', 'reload', 'render-process-gone', 'destroyed'])(
    'checks %s while consent is pending',
    async (event, { onTestFinished }) => {
      const dir = await mkdtemp(join(tmpdir(), 'inbox-pending-'))
      onTestFinished(() => rm(dir, { recursive: true, force: true }))
      const executable = join(dir, 'reader')
      await writeFile(executable, '', { mode: 0o700 })
      const { reader, release } = setup('healthy', executable)
      const window = sender()
      dialog.showMessageBox.mockImplementationOnce(async () => {
        window.emit('did-start-loading')
        window.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
        window.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
        if (event === 'reload')
          window.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
        else if (event !== 'preview') window.emit(event)
        return { response: 1 }
      })
      const result = await reader.request(window, { action: 'connect' })
      expect(result.kind).toBe(event === 'preview' ? 'connected' : 'cancelled')
      expect(release).toHaveBeenCalledTimes(event === 'preview' ? 0 : 1)
      reader.dispose()
      expect(release).toHaveBeenCalledOnce()
      expect(window.listenerCount('did-start-navigation')).toBe(0)
    },
  )
})
