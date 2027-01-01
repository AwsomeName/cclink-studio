import { mkdtemp, mkdir, rename, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { AgentRuntimeRunRecord } from '../../shared/agent-protocol'
import { DEFAULT_SETTINGS } from '../../shared/settings-constants'
import { StudioNotifications } from './studio-notifications'
const shown = vi.hoisted(() => vi.fn())
const display = vi.hoisted(() => ({
  getCursorScreenPoint: vi.fn(() => ({ x: -20, y: 40 })),
  getDisplayMatching: vi.fn(() => ({ id: 1 })),
  getDisplayNearestPoint: vi.fn(() => ({
    id: 2,
    workArea: { x: -1920, y: 30, width: 1920, height: 1050 },
  })),
}))
vi.mock('electron', () => ({
  screen: display,
  Notification: class extends EventEmitter {
    static isSupported() {
      return true
    }
    constructor(readonly options: unknown) {
      super()
    }
    show() {
      shown(this.options, this)
    }
    close() {
      this.emit('close')
    }
  },
}))
beforeEach(() => {
  shown.mockClear()
})
it('brings the plan to the display of the click, leaving same-display and full-screen layouts intact', () => {
  const service = new StudioNotifications(() => DEFAULT_SETTINGS)
  const win = {
    isDestroyed: () => false,
    isMinimized: () => false,
    isFullScreen: vi.fn(() => false),
    getBounds: () => ({ x: 10, y: 30, width: 1400, height: 870 }),
    setBounds: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
  }
  const event = vi.fn()
  service.bind(win as unknown as BrowserWindow, event)
  const target = { kind: 'plan', scope: null, file: 'test.reminder.md', row: 'a' } as const
  const open = () => {
    service.send('notifySchedule', '喝水', '作息', target)
    shown.mock.calls.at(-1)![1].emit('click')
  }
  open()
  expect(win.setBounds).toHaveBeenCalledWith({ x: -1660, y: 120, width: 1400, height: 870 })
  display.getDisplayMatching.mockReturnValueOnce({ id: 2 })
  open()
  win.isFullScreen.mockReturnValueOnce(true)
  open()
  expect(win.setBounds).toHaveBeenCalledTimes(1)
  display.getDisplayNearestPoint.mockReturnValueOnce({
    id: 2,
    workArea: { x: 1440, y: -100, width: 1000, height: 700 },
  })
  open()
  expect(win.setBounds).toHaveBeenLastCalledWith({ x: 1440, y: -100, width: 1000, height: 700 })
  display.getDisplayNearestPoint.mockImplementationOnce(() => {
    throw Error('display disconnected')
  })
  open()
  expect(event).toHaveBeenCalledTimes(5)
  expect(event).toHaveBeenLastCalledWith(target)
  expect(win.focus).toHaveBeenCalledTimes(5)
  service.dispose()
})
it('routes notification clicks without approving requests and only alerts for unseen runs', () => {
  const settings = { ...DEFAULT_SETTINGS }
  const service = new StudioNotifications(() => settings)
  const event = vi.fn()
  const win = {
    isDestroyed: () => false,
    isFocused: () => true,
    isMinimized: () => true,
    show: vi.fn(),
    restore: vi.fn(),
    focus: vi.fn(),
  }
  service.bind(win as unknown as BrowserWindow, event)
  const run = { conversationId: 'chat', runId: 'one', status: 'succeeded' } as AgentRuntimeRunRecord
  service.viewing = ['chat']
  service.run(run)
  service.approval('chat')
  service.viewing = []
  service.run(run)
  service.run({ ...run, runId: 'two', status: 'cancelled' })
  expect(shown).not.toHaveBeenCalled()
  service.approval('chat')
  expect(win.show).not.toHaveBeenCalled()
  shown.mock.calls[0][1].emit('click')
  expect(event).toHaveBeenCalledWith({ kind: 'conversation', id: 'chat' })
  expect(win.restore).toHaveBeenCalledOnce()
  settings.notifyPreview = false
  service.message('chat', 'one', 'hidden')
  expect(shown.mock.calls[1][0].body).not.toContain('hidden')
  expect(() => service.message('chat', 'one', 'again')).toThrow()
  settings.notifySuccess = false
  service.run({ ...run, runId: 'three' })
  expect(shown).toHaveBeenCalledTimes(2)
  service.run({ ...run, runId: 'four', status: 'failed' })
  service.run({ ...run, runId: 'four', status: 'failed' })
  expect(shown).toHaveBeenCalledTimes(3)
  service.dispose()
})

it('binds clicks, suppression and completion to the source run and physical project', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'notify-project-')))
  const path = join(root, 'project')
  const run = {
    conversationId: 'same',
    runId: 'one',
    status: 'succeeded',
    workspaceKey: path,
  } as AgentRuntimeRunRecord
  const service = new StudioNotifications(
    () => DEFAULT_SETTINGS,
    () => run,
  )
  const event = vi.fn()
  service.bind(
    {
      isDestroyed: () => false,
      isFocused: () => true,
      isMinimized: () => false,
      show: vi.fn(),
      focus: vi.fn(),
    } as unknown as BrowserWindow,
    event,
  )
  try {
    await mkdir(path)
    service.viewing = ['same']
    service.viewingWorkspace = null
    service.run({ ...run, workspaceKey: null })
    expect(shown).not.toHaveBeenCalled()
    service.run(run)
    service.approval('same', false, 'one')
    service.message('same', 'one', 'progress')
    expect(shown).toHaveBeenCalledTimes(3)
    for (const [, notice] of shown.mock.calls.slice(0, 2)) notice.emit('click')
    expect(event).toHaveBeenCalledTimes(2)
    expect(event).toHaveBeenLastCalledWith({
      kind: 'conversation',
      id: 'same',
      runId: 'one',
      workspaceKey: path,
    })
    await rename(path, path + '-old')
    await mkdir(path)
    shown.mock.calls[2][1].emit('click')
    expect(event).toHaveBeenLastCalledWith({ kind: 'unavailable' })
  } finally {
    service.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

it('distinguishes native receipt and async rejection from a show request', async () => {
  const service = new StudioNotifications(() => DEFAULT_SETTINGS)
  service.bind({ isDestroyed: () => false } as BrowserWindow, vi.fn())
  const first = service.test()
  shown.mock.calls
    .at(-1)![1]
    .emit('failed', {}, 'The operation couldn’t be completed. (UNErrorDomain error 1.)')
  await expect(first).resolves.toContain('系统拒绝通知')
  const second = service.test()
  shown.mock.calls.at(-1)![1].emit('show')
  await expect(second).resolves.toBe('系统已接收通知')
  service.dispose()
})

it('reserves the timeout warning for timed approvals', () => {
  const service = new StudioNotifications(() => ({ ...DEFAULT_SETTINGS, notifyPreview: true }))
  service.bind(
    { isDestroyed: () => false, isFocused: () => false } as unknown as BrowserWindow,
    vi.fn(),
  )
  service.approval('chat', true)
  service.approval('chat')
  expect(shown.mock.calls[0][0].body).toContain('放行或拒绝')
  expect(shown.mock.calls[0][0].body).not.toContain('60 秒')
  expect(shown.mock.calls[1][0].body).toContain('60 秒')
  service.dispose()
})

it('routes a remote waiting notice only to the scoped CodexHost child and respects approval settings', async () => {
  const { parseReminderEvent } = await import('../../shared/scheduled-task/scheduled-task-contract')
  const settings = { ...DEFAULT_SETTINGS }
  const service = new StudioNotifications(() => settings)
  const deliver = vi.fn()
  service.bind(
    {
      isDestroyed: () => false,
      isFocused: () => false,
      isMinimized: () => false,
      show: vi.fn(),
      focus: vi.fn(),
    } as unknown as BrowserWindow,
    deliver,
  )
  const target = { kind: 'codexhost', id: 'ch1:' + 'a'.repeat(43) } as const
  service.send('notifyApproval', '远程委派等待审批', '打开子会话', target)
  expect(deliver).not.toHaveBeenCalled()
  shown.mock.calls[0][1].emit('click')
  expect(parseReminderEvent(deliver.mock.calls[0][0])).toEqual(target)
  expect(parseReminderEvent({ ...target, id: 'agent-1-child' })).toBeNull()
  const scoped = { ...target, workspaceKey: 'codexhost://host/w' }
  expect(parseReminderEvent(scoped)).toEqual(scoped)
  expect(parseReminderEvent({ ...scoped, extra: true })).toBeNull()
  settings.notifyApproval = false
  service.send('notifyApproval', '远程委派等待回答', '打开子会话', target)
  expect(shown).toHaveBeenCalledOnce()
  service.dispose()
})

it('suppresses only focused remote views, honors settings and clicks without a local directory', () => {
  const settings = { ...DEFAULT_SETTINGS }
  const service = new StudioNotifications(() => settings)
  const deliver = vi.fn()
  let focused = true
  const win = {
    isDestroyed: () => false,
    isMinimized: () => true,
    isFocused: () => focused,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
  }
  service.bind(win as unknown as BrowserWindow, deliver)
  const target = {
    kind: 'codexhost',
    id: 'ch1:' + 'a'.repeat(43),
    workspaceKey: 'codexhost://machine/w',
  } as const
  service.viewing = [target.id]
  service.viewingWorkspace = target.workspaceKey
  const send = () => service.send('notifySuccess', 'reply', 'body', target)
  expect(send()).toBe('正在查看此会话')
  service.viewingWorkspace = 'codexhost://another/w'
  expect(service.send('notifyApproval', 'wait', 'body', { kind: 'codexhost', id: target.id })).toBe(
    '正在查看此会话',
  )
  send()
  expect(shown).toHaveBeenCalledOnce()
  shown.mock.calls[0][1].emit('click')
  expect(deliver).toHaveBeenCalledWith(target)
  expect(win.restore).toHaveBeenCalledOnce()
  service.viewingWorkspace = target.workspaceKey
  focused = false
  for (const key of ['notifySuccess', 'notifyFailure', 'notifyApproval'] as const) {
    settings[key] = false
    expect(service.send(key, 'reply', 'body', target)).toBe('已关闭此类通知')
    settings[key] = true
  }
  settings.notifyPreview = false
  send()
  expect(shown.mock.calls[1][0]).toEqual({
    title: 'CCLink Studio',
    body: '你有一条新通知，点击查看。',
  })
  service.dispose()
})

it('skips only successful local child runs and keeps failures and approvals', () => {
  const service = new StudioNotifications(() => DEFAULT_SETTINGS)
  service.bind(
    { isDestroyed: () => false, isFocused: () => false } as unknown as BrowserWindow,
    vi.fn(),
  )
  const run = {
    conversationId: 'agent-1-child',
    runId: 'a',
    status: 'succeeded',
  } as AgentRuntimeRunRecord
  service.run(run, true)
  expect(shown).not.toHaveBeenCalled()
  service.run({ ...run, runId: 'b', status: 'failed' }, true)
  service.approval(run.conversationId)
  expect(shown.mock.calls.map(([options]) => options.title)).toEqual([
    '本轮运行失败',
    'CCLink Studio 工具审批',
  ])
  service.dispose()
})
