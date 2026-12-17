import { beforeEach, expect, it, vi } from 'vitest'
import { dialog } from 'electron'
import { SpaceApi, type SpaceServices } from './space-api'

vi.mock('electron', () => ({ dialog: { showMessageBox: vi.fn() } }))
const confirm = vi.mocked(dialog.showMessageBox)
const generate = vi.fn()
const intent = vi.fn()
let active = true
const api = new SpaceApi(
  {} as never,
  '/project',
  { directory: '日记', planDirectory: '计划', timezone: 'Asia/Shanghai' },
  {} as never,
  {} as never,
  { techDailyService: { generate } } as unknown as SpaceServices,
  () => active,
  intent,
)
beforeEach(() => {
  active = true
  vi.resetAllMocks()
})
it('rejects generic desktop fallbacks, arbitrary task arguments and untrusted calendar paths', async () => {
  for (const input of [
    { op: 'native' },
    { op: 'setupTasks', kind: 'all', enable: true },
    { op: 'setupTasks', kind: 'import', workspacePath: '/other' },
    { op: 'taskRun', id: 'a', command: 'other' },
    { op: 'reportGenerate', overwrite: true, workspacePath: '/elsewhere' },
    { op: 'calendar', today: '2026-12-16', dates: ['2026-02-31'] },
    { op: 'calendar', today: '2026-12-16', dates: ['../secret'] },
  ])
    await expect(api.run(input)).rejects.toThrow('无权')
  expect(confirm).not.toHaveBeenCalled()
  expect(intent).not.toHaveBeenCalled()
})
it('binds report generation to the active project and confirms overwrite outside the app', async () => {
  const request = { op: 'reportGenerate', overwrite: true }
  confirm.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
  await expect(api.run(request)).rejects.toThrow('取消')
  expect(generate).not.toHaveBeenCalled()
  confirm.mockResolvedValueOnce({ response: 1, checkboxChecked: false })
  await api.run(request)
  expect(confirm).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ detail: expect.stringContaining('覆盖') }),
  )
  expect(generate).toHaveBeenCalledExactlyOnceWith({ workspacePath: '/project', overwrite: true })
})
it('revokes pending actions when the view closes during confirmation', async () => {
  confirm.mockImplementationOnce(async () => {
    active = false
    return { response: 1, checkboxChecked: false }
  })
  await expect(api.run({ op: 'setupTasks', kind: 'all' })).rejects.toThrow('取消')
  expect(intent).not.toHaveBeenCalled()
})
