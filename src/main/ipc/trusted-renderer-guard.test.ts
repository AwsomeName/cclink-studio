import { gitIpcContracts } from '../../shared/git'
import { gitBackupIpcContracts } from '../../shared/ipc/workbench-contract'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockIpcMain = vi.hoisted(() => ({
  handle: vi.fn(),
  on: vi.fn(),
  removeHandler: vi.fn(),
  removeListener: vi.fn(),
}))

vi.mock('electron', () => ({ ipcMain: mockIpcMain }))

import {
  createTrustedRendererGuard,
  createTrustedRendererRegistry,
  createTrustedIpcRegistrar,
  disposeTrustedIpcRegistrations,
  isAllowedMainRendererUrl,
  registerTrustedIpcHandler,
  registerTrustedIpcContract,
  registerTrustedIpcListener,
} from './trusted-renderer-guard'
import { defineIpcInvoke, defineNoArgsIpc } from '../../shared/ipc/contract'

beforeEach(() => {
  mockIpcMain.handle.mockReset()
  mockIpcMain.on.mockReset()
  mockIpcMain.removeHandler.mockReset()
  mockIpcMain.removeListener.mockReset()
})

describe('TrustedRendererGuard', () => {
  it('accepts only the main frame of the configured renderer WebContents', () => {
    const mainFrame = { url: 'http://localhost:5173/settings' }
    const webContents = { isDestroyed: () => false, mainFrame }
    const guard = createTrustedRendererGuard(
      { isDestroyed: () => false, webContents } as never,
      'http://localhost:5173/',
    )

    expect(guard.isTrusted({ sender: webContents, senderFrame: mainFrame } as never)).toBe(true)
    expect(guard.isTrusted({ sender: {}, senderFrame: mainFrame } as never)).toBe(false)
    expect(
      guard.isTrusted({ sender: webContents, senderFrame: { url: mainFrame.url } } as never),
    ).toBe(false)
  })

  it('guards every foreground repository mutation by the window receipt and exact root', async () => {
    const guard = {
      assert: vi.fn(),
      isTrusted: () => true,
      workspaceActivation: () => ({ workspacePath: '/a', generation: 9 }),
    }
    const run = vi.fn()
    const revision = 'a'.repeat(64)
    for (const [contract, input] of [
      [
        gitIpcContracts.commit,
        { workspacePath: '/a', expectedRevision: revision, message: 'test', pathsToStage: [] },
      ],
      [gitIpcContracts.sync, { workspacePath: '/a', expectedRevision: revision }],
      [gitIpcContracts.push, { workspacePath: '/a', expectedHeadOid: 'b'.repeat(40) }],
      [gitBackupIpcContracts.backup, { workspacePath: '/a' }],
    ] as const) {
      registerTrustedIpcContract(contract as typeof gitIpcContracts.commit, guard, run)
      const invoke = mockIpcMain.handle.mock.calls.at(-1)![1]
      expect(() => invoke({}, 7, input)).toThrow('已变化')
      expect(() => invoke({}, 9, { ...input, workspacePath: '/b' })).toThrow('不一致')
      expect(run).not.toHaveBeenCalled()
      await invoke({}, 9, input)
      expect(run).toHaveBeenCalledOnce()
      run.mockClear()
    }
  })

  it('rejects a trusted WebContents after navigation to another origin', () => {
    const mainFrame = { url: 'https://example.com/' }
    const webContents = { isDestroyed: () => false, mainFrame }
    const guard = createTrustedRendererGuard(
      { isDestroyed: () => false, webContents } as never,
      'http://localhost:5173/',
    )

    expect(() => guard.assert({ sender: webContents, senderFrame: mainFrame } as never)).toThrow(
      'IPC 调用方不是受信任的工作台主页面',
    )
  })

  it('keeps existing IPC main-only while allowing explicit auxiliary role checks', () => {
    const mainFrame = { url: 'http://localhost:5173/' }
    const mainContents = { isDestroyed: () => false, mainFrame }
    const auxiliaryFrame = { url: 'http://localhost:5173/' }
    const auxiliaryContents = { isDestroyed: () => false, mainFrame: auxiliaryFrame }
    const registry = createTrustedRendererRegistry()
    registry.register({
      windowId: 'main',
      role: 'main',
      webContents: mainContents as never,
      rendererEntryUrl: 'http://localhost:5173/',
    })
    registry.register({
      windowId: 'aux-1',
      role: 'auxiliary',
      webContents: auxiliaryContents as never,
      rendererEntryUrl: 'http://localhost:5173/',
    })
    const auxiliaryEvent = {
      sender: auxiliaryContents,
      senderFrame: auxiliaryFrame,
    } as never

    expect(registry.isTrusted(auxiliaryEvent)).toBe(false)
    expect(() => registry.assert(auxiliaryEvent)).toThrow('IPC 调用方不是受信任')
    expect(registry.assertRole(auxiliaryEvent, ['auxiliary'])).toMatchObject({
      windowId: 'aux-1',
      role: 'auxiliary',
    })
    expect(() => registry.assertRole(auxiliaryEvent, ['main'])).toThrow('IPC 调用方不是受信任')
  })

  it('unregisters exact auxiliary WebContents without trusting a spoofed frame', () => {
    const frame = { url: 'file:///app/index.html#auxiliary' }
    const webContents = { isDestroyed: () => false, mainFrame: frame }
    const registry = createTrustedRendererRegistry()
    const unregister = registry.register({
      windowId: 'aux-1',
      role: 'auxiliary',
      webContents: webContents as never,
      rendererEntryUrl: 'file:///app/index.html',
    })

    expect(
      registry.resolve({ sender: webContents, senderFrame: { url: frame.url } } as never),
    ).toBeNull()
    expect(registry.resolve({ sender: webContents, senderFrame: frame } as never)).toMatchObject({
      windowId: 'aux-1',
    })
    unregister()
    expect(registry.resolve({ sender: webContents, senderFrame: frame } as never)).toBeNull()
  })

  it('checks the guard before invoking a registered handler', () => {
    const guard = { assert: vi.fn(() => assertNever()), isTrusted: vi.fn(() => false) }
    const handler = vi.fn()
    registerTrustedIpcHandler('test:secure', guard, handler)
    const registered = mockIpcMain.handle.mock.calls[0]?.[1]

    expect(() => registered?.({ sender: {} }, 'value')).toThrow('blocked')
    expect(handler).not.toHaveBeenCalled()
  })

  it('drops an untrusted one-way event before invoking its listener', () => {
    const guard = { assert: vi.fn(), isTrusted: vi.fn(() => false) }
    const listener = vi.fn()
    registerTrustedIpcListener('test:event', guard, listener)
    const registered = mockIpcMain.on.mock.calls[0]?.[1]

    registered?.({ sender: {} }, 'value')
    expect(listener).not.toHaveBeenCalled()

    guard.isTrusted.mockReturnValue(true)
    registered?.({ sender: {} }, 'value')
    expect(listener).toHaveBeenCalledWith({ sender: {} }, 'value')
  })

  it('provides integrations only a trusted handler registrar', () => {
    const guard = { assert: vi.fn(() => assertNever()), isTrusted: vi.fn(() => false) }
    const handler = vi.fn()
    createTrustedIpcRegistrar(guard).handle('integration:secure', handler)
    const registered = mockIpcMain.handle.mock.calls[0]?.[1]

    expect(() => registered?.({ sender: {} }, 'value')).toThrow('blocked')
    expect(handler).not.toHaveBeenCalled()
  })

  it('disposes exactly the handlers and listeners registered by one window scope', () => {
    const mainFrame = { url: 'http://localhost:5173/' }
    const webContents = { isDestroyed: () => false, mainFrame }
    const guard = createTrustedRendererGuard(
      { isDestroyed: () => false, webContents } as never,
      'http://localhost:5173/',
    )
    registerTrustedIpcHandler('test:scoped-handler', guard, vi.fn())
    registerTrustedIpcListener('test:scoped-listener', guard, vi.fn())
    const registeredListener = mockIpcMain.on.mock.calls[0]?.[1]

    disposeTrustedIpcRegistrations(guard)
    disposeTrustedIpcRegistrations(guard)

    expect(mockIpcMain.removeHandler).toHaveBeenCalledTimes(1)
    expect(mockIpcMain.removeHandler).toHaveBeenCalledWith('test:scoped-handler')
    expect(mockIpcMain.removeListener).toHaveBeenCalledTimes(1)
    expect(mockIpcMain.removeListener).toHaveBeenCalledWith(
      'test:scoped-listener',
      registeredListener,
    )
  })

  it('rejects duplicate handlers inside the same registration scope', () => {
    const mainFrame = { url: 'http://localhost:5173/' }
    const webContents = { isDestroyed: () => false, mainFrame }
    const guard = createTrustedRendererGuard(
      { isDestroyed: () => false, webContents } as never,
      'http://localhost:5173/',
    )

    registerTrustedIpcHandler('test:duplicate', guard, vi.fn())

    expect(() => registerTrustedIpcHandler('test:duplicate', guard, vi.fn())).toThrow(
      'IPC handler 重复注册',
    )
  })

  it('parses shared contract arguments before invoking a handler', () => {
    const guard = { assert: vi.fn(), isTrusted: vi.fn(() => true) }
    const handler = vi.fn(() => ({ success: true }))
    registerTrustedIpcContract(defineNoArgsIpc('test:contract'), guard, handler)
    const registered = mockIpcMain.handle.mock.calls[0]?.[1]

    expect(() => registered?.({ sender: {} }, 'unexpected')).toThrow('不接受参数')
    expect(handler).not.toHaveBeenCalled()
    expect(registered?.({ sender: {} })).toEqual({ success: true })
  })

  it('maps parser failures without swallowing handler failures', async () => {
    const guard = { assert: vi.fn(), isTrusted: vi.fn(() => true) }
    const contract = defineIpcInvoke<[string], { success: boolean }>(
      'test:mapped-contract',
      (args) => {
        if (typeof args[0] !== 'string') throw new Error('invalid argument')
        return [args[0]]
      },
      async () => ({ success: false }),
    )
    const handler = vi.fn((_event: unknown, _value: string) => {
      throw new Error('handler failed')
    })
    registerTrustedIpcContract(contract, guard, handler)
    const registered = mockIpcMain.handle.mock.calls[0]?.[1]

    await expect(registered?.({ sender: {} }, 42)).resolves.toEqual({ success: false })
    expect(() => registered?.({ sender: {} }, 'valid')).toThrow('handler failed')
  })
})

describe('isAllowedMainRendererUrl', () => {
  it('recognizes Chromium and Node encodings of the same Windows short-path entry', () => {
    const chromiumUrl =
      'file:///C:/Users/RUNNER~1/Studio/resources/app.asar/out/renderer/index.html'
    const nodeUrl = 'file:///C:/Users/RUNNER%7E1/Studio/resources/app.asar/out/renderer/index.html'
    expect(isAllowedMainRendererUrl(chromiumUrl, nodeUrl)).toBe(true)
    expect(isAllowedMainRendererUrl(`${chromiumUrl}#settings`, nodeUrl)).toBe(true)
    expect(isAllowedMainRendererUrl(chromiumUrl.replace('index.html', 'other.html'), nodeUrl)).toBe(
      false,
    )
    expect(isAllowedMainRendererUrl(chromiumUrl.replace('RUNNER~1', 'OTHER~1'), nodeUrl)).toBe(
      false,
    )
  })

  it('rejects encoded separators and non-file URLs when comparing production files', () => {
    const entry = 'file:///app/renderer/index.html'
    expect(isAllowedMainRendererUrl('file:///app%2Frenderer/index.html', entry)).toBe(false)
    expect(isAllowedMainRendererUrl('file:///app%5Crenderer/index.html', entry)).toBe(false)
    expect(isAllowedMainRendererUrl('https://example.com/app/renderer/index.html', entry)).toBe(
      false,
    )
    expect(isAllowedMainRendererUrl('file:///app/renderer/index.html%00', entry)).toBe(false)
    expect(isAllowedMainRendererUrl('file:///app/renderer/%2569ndex.html', entry)).toBe(false)
  })

  it('allows same-origin development routes and exact production files', () => {
    expect(
      isAllowedMainRendererUrl('http://localhost:5173/settings', 'http://localhost:5173/'),
    ).toBe(true)
    expect(isAllowedMainRendererUrl('http://127.0.0.1:5173/', 'http://localhost:5173/')).toBe(false)
    expect(
      isAllowedMainRendererUrl('file:///app/index.html#settings', 'file:///app/index.html'),
    ).toBe(true)
    expect(isAllowedMainRendererUrl('file:///app/other.html', 'file:///app/index.html')).toBe(false)
  })
})

function assertNever(): never {
  throw new Error('blocked')
}

it('binds capability calls to the foreground generation and the full project ref', async () => {
  const { customCapabilityIpcContracts: contracts } =
    await import('../../shared/ipc/custom-capability-contract')
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'host',
    workspaceId: 'id',
    path: '/root',
  } as const
  const guard = {
    assert: vi.fn(),
    isTrusted: () => true,
    workspaceActivation: () => ({ ref, workspacePath: null, generation: 4 }),
  }
  const run = vi.fn()
  registerTrustedIpcContract(contracts.list, guard, run)
  const invoke = mockIpcMain.handle.mock.calls.at(-1)![1]
  for (const patch of [
    { kind: 'global' },
    { path: '/other' },
    { workspaceId: 'other' },
    { endpointId: 'other' },
    { transport: 'cclink' },
  ])
    expect(() => invoke({}, 4, { workspaceRef: { ...ref, ...patch } })).toThrow()
  expect(() => invoke({}, 4, { workspaceRef: { kind: 'global' } })).toThrow()
  expect(() => invoke({}, 4, { workspacePath: ref.path })).toThrow()
  expect(() => invoke({}, 3, { workspaceRef: ref })).toThrow()
  expect(run).not.toHaveBeenCalled()
  await invoke({}, 4, { workspaceRef: ref })
  expect(run).toHaveBeenCalledOnce()
})
