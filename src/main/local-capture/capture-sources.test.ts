import { expect, it, vi } from 'vitest'
import { listSources, sourceVisible } from './capture-sources'
const { getSources, mac } = vi.hoisted(() => ({ getSources: vi.fn(), mac: vi.fn(async () => []) }))
vi.mock('./mac-windows', () => ({ macWindows: mac }))
vi.mock('electron', () => ({
  systemPreferences: { getMediaAccessStatus: () => 'granted' },
  desktopCapturer: { getSources },
  BrowserWindow: {
    getAllWindows: () => [{ isDestroyed: () => false, getMediaSourceId: () => 'window:9:1' }],
  },
  screen: {
    getAllDisplays: () => [{ id: 1, label: 'Primary', size: { width: 800, height: 600 } }],
    getDisplayMatching: () => ({ id: 1 }),
    getPrimaryDisplay: () => ({ id: 1 }),
  },
}))
const win = { getBounds: () => ({}) } as Electron.BrowserWindow
const source = (id: string) => ({
  id,
  name: 'Electron',
  display_id: '1',
  thumbnail: { isEmpty: () => true },
})
it('excludes Studio by number even with :0 and preserves other Electron windows without JXA', async () => {
  getSources.mockResolvedValueOnce(['window:9:0', 'window:8:0', 'screen:1:0'].map(source))
  expect(await listSources(win)).toMatchObject({
    ok: true,
    sources: [
      { id: 'window:8:0', title: 'Electron', thumbnail: null },
      { primary: true, title: 'Primary', width: 800, containsStudio: true },
    ],
  })
})
it('bounds source counts independently and keeps failed checks distinct from missing windows', async () => {
  getSources.mockResolvedValueOnce(
    ['window', 'screen'].flatMap((kind) =>
      Array.from({ length: 100 }, (_, i) => source(kind + ':' + (i + 10) + ':0')),
    ),
  )
  const result = await listSources(win)
  expect(result.ok && result.sources.filter((s) => s.kind === 'window')).toHaveLength(80)
  expect(result.ok && result.sources.filter((s) => s.kind === 'display')).toHaveLength(16)
  getSources.mockRejectedValueOnce(Error()).mockResolvedValueOnce([])
  expect(await sourceVisible('window:8:0')).toBeNull()
  expect(await sourceVisible('window:8:0')).toBe(false)
})
