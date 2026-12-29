import { expect, it, vi } from 'vitest'
import { activateWindow, macWindows } from './mac-windows'
const run = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: run }),
}))
it('never passes an invalid window number to osascript', async () => {
  for (const id of [
    '1',
    'screen:1:0',
    'window:0:1',
    'window:-1:0',
    'window:9999999999:0',
    'window:11111111111:1',
    'window:1:0;exit',
  ])
    expect(await activateWindow(id)).toBeNull()
  expect(run).not.toHaveBeenCalled()
})
it('uses a fixed script, separate numeric argument and bounded execution', async () => {
  run.mockResolvedValueOnce({ stdout: '{"found":true,"activated":true}' })
  expect(await activateWindow('window:1234:0')).toEqual({ found: true, activated: true })
  expect(run).toHaveBeenCalledWith(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', expect.not.stringContaining('1234'), '1234'],
    expect.objectContaining({ timeout: 3000, maxBuffer: 1024 }),
  )
})
it('contains timeout, malformed and invalid output', async () => {
  run
    .mockRejectedValueOnce(Error('timeout'))
    .mockResolvedValueOnce({ stdout: '{' })
    .mockResolvedValueOnce({ stdout: '[{}]' })
  expect(await activateWindow('window:1:0')).toBeNull()
  expect(await activateWindow('window:1:0')).toBeNull()
  expect(await macWindows()).toEqual([])
})
