// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { LocalCodexDesktop } from './LocalCodexDesktop'
const localDesktop = vi.fn()
let container: HTMLElement
let root: Root
const reply = (state: string, version = '0.41.0') => ({ success: true, value: { state, version } })
beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  localDesktop.mockReset().mockResolvedValue(reply('running'))
  vi.stubGlobal('cclinkStudio', { computeSlots: { localDesktop } })
  container = document.createElement('div')
  root = createRoot(container)
  await act(async () => root.render(<LocalCodexDesktop />))
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
async function click(label: string) {
  const button = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent === label,
  )
  expect(button).toBeDefined()
  await act(async () => button!.click())
}
async function waitForExit() {
  await click('用 CodexHost 重启…')
  expect(container.textContent).toContain('不会替你关闭')
  await click('退出后用 CodexHost 打开')
}
async function tick(ms = 1100) {
  await act(async () => vi.advanceTimersByTimeAsync(ms).then(() => {}))
}
it('waits for a normal quit, opens once, and displays the actual recheck result', async () => {
  await waitForExit()
  await tick()
  expect(localDesktop).not.toHaveBeenCalledWith('open')
  localDesktop.mockResolvedValueOnce(reply('closed')).mockResolvedValue(reply('managed'))
  await tick(2000)
  expect(container.textContent).toContain('已由本机')
  await tick(5000)
  expect(localDesktop.mock.calls.filter(([action]) => action === 'open')).toHaveLength(1)
})
it('offers direct open when closed, no success claim on lost response', async () => {
  localDesktop.mockResolvedValueOnce(reply('closed')).mockRejectedValueOnce(new Error('private'))
  await click('重新检测')
  await click('用 CodexHost 打开')
  expect(container.textContent).toContain('未能确认')
  expect(container.textContent).not.toContain('private')
})
it('cancels in-flight checks', async () => {
  await waitForExit()
  let finish!: (value: unknown) => void
  localDesktop.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await tick()
  await click('取消')
  await act(async () => finish(reply('closed')))
  expect(localDesktop).not.toHaveBeenCalledWith('open')
})
it('stops after timeout, changed installation, or leaving settings', async () => {
  await waitForExit()
  await tick(125000)
  expect(container.textContent).toContain('超时')
  await waitForExit()
  localDesktop.mockResolvedValueOnce(reply('closed', '0.42.0'))
  await tick()
  expect(container.textContent).toContain('已取消')
  localDesktop.mockResolvedValue(reply('running'))
  await click('重新检测')
  await waitForExit()
  await act(async () => root.render(null))
  localDesktop.mockResolvedValue(reply('closed'))
  await tick()
  expect(localDesktop).not.toHaveBeenCalledWith('open')
})
