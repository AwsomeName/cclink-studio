// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { copyTextToClipboard } from '../../../utils/clipboard'
import { LocalCodexHostAccess } from './LocalCodexHostAccess'

vi.mock('../../../utils/clipboard', () => ({ copyTextToClipboard: vi.fn() }))

const copy = vi.mocked(copyTextToClipboard)
const localAccess = vi.fn()
const onReady = vi.fn()
const LAN = 'http://192.168.1.24:8080'
const LAN2 = 'http://10.0.0.5:8080'
const RELAY = 'https://demo.example.invalid'
const lan = { route: 'lan', origin: LAN }
const relay = { route: 'relay', origin: RELAY }
const reply = (value: object) => ({ success: true, value })
const ready = (endpoints: object[] = [lan, relay]) =>
  reply({ state: 'ready', routes: { lan: 'ready', relay: 'ready' }, endpoints })
let container: HTMLElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  localAccess.mockReset().mockResolvedValue(reply({ state: 'unchecked' }))
  copy.mockReset().mockResolvedValue(undefined)
  onReady.mockReset()
  vi.stubGlobal('cclinkStudio', { computeSlots: { localAccess } })
  container = document.createElement('div')
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})

async function render() {
  await act(async () => root.render(<LocalCodexHostAccess onReady={onReady} />))
}
function button(name: string, scope = '') {
  const parent = scope ? container.querySelector(`[aria-label="${scope}"]`)! : container
  const found = Array.from(parent.querySelectorAll('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name,
  )
  expect(found).toBeDefined()
  return found!
}
async function click(name: string, scope?: string) {
  await act(async () => button(name, scope).click())
}
function deferred<T = unknown>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}
const actions = () => localAccess.mock.calls.map(([input]) => input.action)

it('only inspects on open, and global check never writes the clipboard', async () => {
  await render()
  expect(actions()).toEqual(['inspect'])
  localAccess.mockResolvedValueOnce(ready())
  await click('检查访问状态')
  expect(copy).not.toHaveBeenCalled()
  expect(container.querySelectorAll('code')).toHaveLength(2)
})

it.each([
  ['可信局域网', LAN],
  ['官方加密中转', RELAY],
])('verifies once and copies only the %s origin', async (name, origin) => {
  await render()
  localAccess.mockResolvedValueOnce(ready())
  await click('核实并复制地址', name)
  expect(actions()).toEqual(['inspect', 'refresh'])
  expect(copy.mock.calls).toEqual([[origin]])
  expect(container.textContent).toContain('地址已复制')
  expect(container.textContent?.match(/已开启/g)).toHaveLength(2)
})

it('lets the user choose among multiple adapters', async () => {
  await render()
  localAccess.mockResolvedValueOnce(ready([lan, { route: 'lan', origin: LAN2 }, relay]))
  await click('核实并复制地址', '可信局域网')
  expect(copy).not.toHaveBeenCalled()
  expect(container.textContent).toContain('尚未复制')
  await click(`复制地址 ${LAN2}`)
  expect(copy.mock.calls).toEqual([[LAN2]])
  expect(container.textContent).not.toContain('尚未复制')
})

it('does not copy a missing route or anything carrying credentials', async () => {
  await render()
  localAccess.mockResolvedValueOnce(ready([lan, { route: 'relay', origin: RELAY + '/#token=x' }]))
  await click('核实并复制地址', '官方加密中转')
  expect(copy).not.toHaveBeenCalled()
  expect(container.textContent).toContain('未复制')
  await click(`复制地址 ${LAN}`)
  expect(copy.mock.calls).toEqual([[LAN]])
})

it('reports a failed verification and retries without writing', async () => {
  await render()
  localAccess.mockRejectedValueOnce(new Error('private'))
  await click('核实并复制地址', '可信局域网')
  expect(container.textContent).toContain('核实失败，未复制')
  expect(container.textContent).not.toContain('private')
  localAccess.mockResolvedValueOnce(ready())
  await click('重试核实', '可信局域网')
  expect(actions()).toEqual(['inspect', 'refresh', 'refresh'])
  expect(copy).not.toHaveBeenCalled()
})

it('does not use another route or an unavailable address when the relay is connecting', async () => {
  await render()
  localAccess.mockResolvedValueOnce(
    reply({
      state: 'ready',
      routes: { lan: 'ready', relay: 'connecting' },
      endpoints: [lan, relay],
    }),
  )
  await click('核实并复制地址', '官方加密中转')
  expect(copy).not.toHaveBeenCalled()
  expect(container.textContent).toContain('连接中')
  expect(container.textContent).not.toContain(RELAY)
  expect(container.textContent).toContain('未复制')
  expect(button(`复制地址 ${LAN}`).disabled).toBe(false)
})

it('offers manual selection and retry when the clipboard fails', async () => {
  localAccess.mockResolvedValue(ready())
  await render()
  copy.mockRejectedValueOnce(new Error('denied'))
  await click(`复制地址 ${LAN}`)
  expect(container.querySelector<HTMLInputElement>('[aria-label="手动复制地址"]')?.value).toBe(LAN)
  expect(container.textContent).toContain('复制失败')
  expect(container.textContent).not.toContain('地址已复制')
  await click('重试')
  expect(container.textContent).toContain('地址已复制')
  expect(copy.mock.calls).toEqual([[LAN], [LAN]])
  expect(container.querySelector('input')).toBeNull()
})

it('drops a verification that returns after leaving', async () => {
  await render()
  const pending = deferred()
  localAccess.mockReturnValueOnce(pending.promise)
  await click('核实并复制地址', '可信局域网')
  await act(async () => root.render(null))
  await act(async () => pending.resolve(ready()))
  expect(copy).not.toHaveBeenCalled()
  expect(onReady).not.toHaveBeenCalled()
})

it('does not report a clipboard write that finishes after a refresh', async () => {
  localAccess.mockResolvedValue(ready())
  await render()
  const pending = deferred<void>()
  copy.mockReturnValueOnce(pending.promise)
  await click(`复制地址 ${LAN}`)
  await click('刷新状态')
  await act(async () => pending.resolve(undefined))
  expect(container.textContent).not.toContain('地址已复制')
})

it('blocks other copies until a pending address write settles, even across a refresh', async () => {
  localAccess.mockResolvedValue(ready())
  await render()
  const pending = deferred<void>()
  copy.mockReturnValueOnce(pending.promise)
  await click(`复制地址 ${LAN}`)
  await click('刷新状态')
  expect(actions()).toEqual(['inspect', 'refresh'])
  expect(button(`复制地址 ${RELAY}`).disabled).toBe(true)
  await click('复制登录链接', '官方加密中转')
  expect(actions()).not.toContain('copy')
  await act(async () => pending.resolve(undefined))
  localAccess.mockResolvedValueOnce(reply({ ...ready().value, copied: true }))
  await click('复制登录链接', '官方加密中转')
  expect(localAccess).toHaveBeenLastCalledWith({ action: 'copy', route: 'relay', origin: RELAY })
  expect(button('已复制', '官方加密中转').disabled).toBe(false)
  expect(copy.mock.calls).toEqual([[LAN]])
})

it('blocks login link copying during the write after verification and releases it on failure', async () => {
  await render()
  const pending = deferred<void>()
  copy.mockReturnValueOnce(pending.promise.then(() => Promise.reject(new Error('denied'))))
  localAccess.mockResolvedValueOnce(ready())
  await click('核实并复制地址', '可信局域网')
  expect(copy.mock.calls).toEqual([[LAN]])
  expect(button('复制登录链接', '官方加密中转').disabled).toBe(true)
  await act(async () => pending.resolve(undefined))
  expect(container.textContent).toContain('复制失败')
  expect(button('复制登录链接', '官方加密中转').disabled).toBe(false)
  expect(button('重试').disabled).toBe(false)
})

it('keeps an unfinished write exclusive when reopening the access tab', async () => {
  localAccess.mockResolvedValueOnce(ready())
  await render()
  const pending = deferred<void>()
  copy.mockReturnValueOnce(pending.promise)
  await click(`复制地址 ${LAN}`)
  await act(async () => root.render(null))
  await render()
  expect(button('核实并复制地址', '官方加密中转').disabled).toBe(true)
  localAccess.mockResolvedValueOnce(ready())
  await click('检查访问状态')
  expect(button('复制登录链接', '官方加密中转').disabled).toBe(true)
  await act(async () => pending.resolve())
  expect(button('复制登录链接', '官方加密中转').disabled).toBe(false)
  expect(container.textContent).not.toContain('地址已复制')
})

it('keeps login link copying in the main process', async () => {
  localAccess.mockResolvedValue(ready())
  await render()
  localAccess.mockResolvedValueOnce(reply({ ...ready().value, copied: true }))
  await click('复制登录链接', '官方加密中转')
  expect(localAccess).toHaveBeenLastCalledWith({ action: 'copy', route: 'relay', origin: RELAY })
  expect(copy).not.toHaveBeenCalled()
  expect(container.textContent).toContain('添加主机」，粘贴')
})

it('keeps the LAN address usable while relay is being enabled', async () => {
  const proto = HTMLDialogElement.prototype
  proto.showModal = vi.fn()
  proto.close = vi.fn()
  localAccess.mockResolvedValue(
    reply({ state: 'ready', routes: { lan: 'ready', relay: 'off' }, endpoints: [lan] }),
  )
  await render()
  const pending = deferred()
  localAccess.mockReturnValueOnce(pending.promise)
  await click('开启官方加密中转')
  await click('开启并生成登录链接')
  await click(`复制地址 ${LAN}`)
  expect(copy.mock.calls).toEqual([[LAN]])
  await act(async () => pending.resolve(ready()))
  expect(button(`复制地址 ${RELAY}`).disabled).toBe(false)
})
