import { localWorkspaceRef } from '../../shared/workspace-ref'
import { expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { BrowserWindow, IpcMain } from 'electron'
import { symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture } from './test-fixture'
import { CustomCapabilityService } from './custom-capability-service'
import { FileService } from '../fs/file-service'
import { CapabilityViewManager, serveCapability } from './capability-view-manager'
const ipc = vi.hoisted(() => ({
  handle: vi.fn(),
  removeHandler: vi.fn(),
  send: vi.fn(),
  close: vi.fn(),
  urls: [] as string[],
}))
vi.mock('../browser/browser-context-menu', () => ({ installIsolatedImageMenu: vi.fn() }))
vi.mock('electron', () => ({
  app: { getPath: () => '' },
  shell: {},
  session: {
    fromPartition: () =>
      Object.assign(new EventEmitter(), {
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        webRequest: { onBeforeRequest: vi.fn() },
        protocol: { handle: vi.fn(), unhandle: vi.fn() },
      }),
  },
  WebContentsView: class {
    setBounds = vi.fn()
    webContents = Object.assign(new EventEmitter(), {
      id: ipc.urls.length + 1,
      mainFrame: {},
      setWindowOpenHandler: vi.fn(),
      send: ipc.send,
      isDestroyed: () => false,
      close: ipc.close,
      loadURL: async (url: string) => {
        ipc.urls.push(url)
        await ipc.handle.mock.calls[0][1](
          { sender: this.webContents, senderFrame: this.webContents.mainFrame },
          { type: 'ready' },
        )
      },
    })
  },
}))
it('serves only memory assets with fixed MIME and CSP before guest code', async () => {
  const files = new Map([
    ['main.html', Buffer.from('<script>run()</script>')],
    ['a.js', Buffer.from('42')],
  ])
  const get = (name: string) =>
    serveCapability(files, new Request('studio-capability://instance/' + name))
  const html = get('main.html')
  expect(html.headers.get('content-security-policy')).toContain("connect-src 'self'")
  expect(html.headers.get('content-security-policy')).not.toContain('unsafe-eval')
  expect(html.headers.get('cache-control')).toBe('no-store')
  expect(html.headers.get('x-content-type-options')).toBe('nosniff')
  const text = await html.text()
  expect(text.indexOf('RTCPeerConnection')).toBeLessThan(text.indexOf('run()'))
  expect(get('a.js').headers.get('content-type')).toContain('text/javascript')
  expect(get('sidebar.html').status).toBe(404)
})

it('mounts one or both slots only from trusted bytes, broadcasts selection and closes on reload', async () => {
  const { root, user } = await fixture()
  const addChildView = vi.fn(),
    removeChildView = vi.fn()
  const win = Object.assign(new EventEmitter(), {
    contentView: { addChildView, removeChildView },
    getContentBounds: () => ({ width: 1200, height: 800 }),
    isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      getZoomFactor: () => 1,
    }),
  }) as unknown as BrowserWindow
  const service = new CustomCapabilityService(
    user,
    new FileService({ getActiveWorkspace: () => root }),
  )
  const openFile = vi.fn()
  const views = new CapabilityViewManager(
    win,
    service,
    ipc as unknown as IpcMain,
    () => localWorkspaceRef(root),
    { openFile },
  )
  try {
    const item = await service.create(localWorkspaceRef(root), { name: 'Demo' })
    expect(await views.mount(localWorkspaceRef(root), item.id, 'one')).toMatchObject({
      main: 'ready',
      sidebar: 'default',
    })
    expect(ipc.urls).toHaveLength(1)
    views.unmount('one')
    await writeFile(join(root, item.definitionPath, 'sidebar.html'), 'hello')
    await expect(views.mount(localWorkspaceRef(root), item.id, 'blocked')).rejects.toMatchObject({
      code: 'denied',
    })
    expect(ipc.urls).toHaveLength(1)
    const detail = await service.open(localWorkspaceRef(root), item.id)
    await service.trust(localWorkspaceRef(root), item.id, { expectedHash: detail.hash })
    await service.setSidebar(localWorkspaceRef(root), item.id, {
      expectedHash: detail.hash,
      enabled: true,
    })
    expect(await views.mount(localWorkspaceRef(root), item.id, 'both')).toMatchObject({
      main: 'ready',
      sidebar: 'ready',
    })
    expect(ipc.urls).toHaveLength(3)
    expect(new Set(ipc.urls.map((url) => new URL(url).host)).size).toBe(3)
    const rect = { x: 20, y: 50, width: 300, height: 200 }
    views.bounds('both', 'main', rect, 2)
    views.bounds('both', 'main', null, 1)
    views.bounds('both', 'sidebar', rect, 1)
    expect(addChildView).toHaveBeenCalledTimes(2)
    expect(removeChildView).not.toHaveBeenCalled()
    const sender = addChildView.mock.calls[0][0].webContents
    const request = (path: string) =>
      ipc.handle.mock.calls[0][1](
        { sender, senderFrame: sender.mainFrame },
        { type: 'openFile', path },
      )
    await writeFile(join(root, 'notes.md'), 'ok')
    await symlink(join(root, 'notes.md'), join(root, 'link.md'))
    const click = () => sender.emit('input-event', {}, { type: 'mouseDown' })
    for (const invalid of [
      '../notes.md',
      '/tmp/notes.md',
      'a/../../notes.md',
      'https://example.org',
      'a\\b',
      '.git/config',
    ])
      expect(await request(invalid)).toMatchObject({ code: 'invalid' })
    expect(await request('notes.md')).toMatchObject({ code: 'denied' })
    click()
    expect(await request('link.md')).toMatchObject({ code: 'denied' })
    click()
    expect(await request('notes.md')).toMatchObject({ ok: true })
    expect(await request('notes.md')).toMatchObject({ code: 'denied' })
    expect(openFile).toHaveBeenCalledExactlyOnceWith('both', 'notes.md')
    views.bounds('both', 'main', null, 4)
    views.bounds('both', 'main', rect, 3)
    expect(removeChildView).toHaveBeenCalledTimes(1)
    expect(addChildView).toHaveBeenCalledTimes(2)
    await views.setState('both', { selection: { id: '1', title: 'row' }, transient: true })
    expect(ipc.send).toHaveBeenCalledTimes(2)
    win.webContents.emit('did-start-loading')
    expect(views.inspect('both')).toBeUndefined()
    expect(ipc.close).toHaveBeenCalledTimes(3)
    expect((await views.mount(localWorkspaceRef(root), item.id, 'back'))?.state).toEqual({
      selection: { id: '1', title: 'row' },
    })
  } finally {
    await views.dispose()
  }
  expect(ipc.removeHandler).toHaveBeenCalledWith('capabilityView:invoke')
})
