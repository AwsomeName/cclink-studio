import { expect, it, vi } from 'vitest'
import { cloudServicesIpc } from '../../shared/ipc/cloud-services'
import { createTrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { registerCloudServicesIpc } from './cloud-services-ipc'
const mocks = vi.hoisted(() => ({ handle: vi.fn(), openExternal: vi.fn() }))
vi.mock('electron', () => ({
  ipcMain: { handle: mocks.handle },
  shell: { openExternal: mocks.openExternal },
}))
it('only opens the fixed token dashboard from a trusted frame without caller parameters', async () => {
  const mainFrame = { url: 'http://localhost:5173/settings' }
  const sender = { isDestroyed: () => false, mainFrame }
  const guard = createTrustedRendererGuard(
    { isDestroyed: () => false, webContents: sender } as never,
    'http://localhost:5173/',
  )
  registerCloudServicesIpc(guard, {} as never, () => false)
  const invoke = mocks.handle.mock.calls.find(
    ([channel]) => channel === cloudServicesIpc.settings.channel,
  )![1]
  const input = { action: 'openTokenPage' }
  const event = { sender, senderFrame: mainFrame }
  expect(() => invoke({ ...event, sender: {} }, input)).toThrow()
  expect(await invoke(event, { ...input, url: 'https://example.org' })).toMatchObject({ ok: false })
  expect(mocks.openExternal).not.toHaveBeenCalled()
  expect(await invoke(event, input)).toMatchObject({ ok: true })
  expect(mocks.openExternal).toHaveBeenCalledWith('https://dash.cloudflare.com/profile/api-tokens')
})
