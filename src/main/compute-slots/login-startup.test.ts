import { describe, it, expect, vi } from 'vitest'
import { computeSlotsContracts } from '../../shared/ipc/compute-slots-contract'
import { LoginStartup } from './login-startup'
function fixture() {
  let enabled = false
  const setLoginItemSettings = vi.fn(({ openAtLogin }: { openAtLogin: boolean }) => {
    enabled = openAtLogin
  })
  const app = {
    isPackaged: true,
    getLoginItemSettings: () => ({ openAtLogin: enabled }) as Electron.LoginItemSettings,
    setLoginItemSettings,
  }
  let on = false
  const cli = vi.fn(async (_: unknown, command: string): Promise<string> => {
    if (command !== 'status') on = command === 'on'
    return on ? 'on' : 'off'
  })
  const service = new LoginStartup({
    platform: 'darwin',
    inspect: async () => ({
      launcher: { cli: '/cli', node: '/node', runtime: '', binary: '', version: '1' },
      web: undefined,
      conflict: false,
    }),
    routes: async () => ({ lan: 'saved', relay: 'off' }),
    cli,
  })
  return { service, cli, app }
}
const request = { target: 'codexhost', action: 'enable', confirmed: true, routes: 'lan' } as const
describe('登录自启', () => {
  it('快速切换面板时两种登录项独立读取，同一项重复检测不误报未知', async () => {
    const { service, app } = fixture()
    const read = (target: 'studio' | 'codexhost') =>
      service.run({ target, action: 'inspect' }, app, () => true)
    const rows = await Promise.all([read('codexhost'), read('studio'), read('codexhost')])
    expect(rows.map((row) => row.state)).toEqual(['off', 'off', 'off'])
  })

  it('只接受固定目标与确认过的操作', () => {
    for (const input of [
      { ...request, confirmed: false },
      { ...request, path: '/tmp/program' },
      { ...request, target: 'shell' },
    ])
      expect(() => computeSlotsContracts.loginStartup.parseArgs([input])).toThrow()
  })
  it('按当前保存入口确认，重新读取，两个登录项相互独立', async () => {
    const { app, cli, service } = fixture()
    await service.run({ ...request, routes: 'none' }, app, () => true)
    await service.run(request, app, () => false)
    expect(cli.mock.calls.map((x) => x[1])).toEqual(['status', 'status'])
    expect(await service.run(request, app, () => true)).toMatchObject({ state: 'on' })
    expect(cli.mock.calls.slice(-3).map((x) => x[1])).toEqual(['status', 'on', 'status'])
    expect(app.setLoginItemSettings).not.toHaveBeenCalled()
    expect(
      await service.run({ ...request, target: 'studio', routes: 'none' }, app, () => true),
    ).toMatchObject({ state: 'on' })
    expect(await service.run({ ...request, action: 'disable' }, app, () => true)).toMatchObject({
      state: 'off',
    })
    expect(app.getLoginItemSettings().openAtLogin).toBe(true)
  })
  it('拒绝未知输出，开发态不注册 Electron', async () => {
    const { app, service, cli } = fixture()
    cli.mockResolvedValueOnce('unexpected')
    expect((await service.run(request, app, () => true)).state).toBe('unknown')
    expect(cli).toHaveBeenCalledTimes(1)
    app.isPackaged = false
    expect(
      (await service.run({ ...request, target: 'studio', routes: 'none' }, app, () => true)).state,
    ).toBe('unsupported')
    expect(app.setLoginItemSettings).not.toHaveBeenCalled()
  })
})
