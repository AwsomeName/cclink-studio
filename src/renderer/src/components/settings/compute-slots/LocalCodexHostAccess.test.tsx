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

const proto = HTMLDialogElement.prototype
const originalDialog = Object.getOwnPropertyDescriptors(proto)
beforeEach(() => {
  proto.showModal = vi.fn()
  proto.close = vi.fn()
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
  for (const method of ['showModal', 'close'] as const) {
    if (originalDialog[method]) Object.defineProperty(proto, method, originalDialog[method])
    else Reflect.deleteProperty(proto, method)
  }
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function render(computer?: string) {
  await act(async () => root.render(<LocalCodexHostAccess computer={computer} onReady={onReady} />))
}
function button(name: string, scope = '') {
  const parent =
    scope === 'dialog'
      ? container.querySelector('dialog')!
      : scope
        ? container.querySelector(`[aria-label="${scope}"]`)!
        : container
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

const matrix = { size: 21, modules: '1' + '0'.repeat(439) + '1' }
const withQr = (endpoints = [lan, relay]) => reply({ ...ready(endpoints).value, qr: matrix })
const qrButton = (origin = LAN) => '显示登录二维码 ' + origin
const image = () => container.querySelector('svg[aria-label="登录二维码"]')
const lanReady = reply({ state: 'ready', routes: { lan: 'ready', relay: 'off' }, endpoints: [lan] })

async function openQr(origin = LAN) {
  localAccess.mockResolvedValue(ready())
  await render('Test Mac')
  localAccess.mockResolvedValueOnce(withQr())
  await click(qrButton(origin))
  expect(image()).not.toBeNull()
}

it('only offers QR for individually verified origins, including multiple LAN interfaces', async () => {
  await render()
  const buttons = () => container.querySelectorAll('.rd-qr-button')
  expect(buttons()).toHaveLength(0)
  localAccess.mockResolvedValueOnce(reply({ state: 'idle', routes: { lan: 'off', relay: 'v2' } }))
  await click('检查访问状态')
  expect(buttons()).toHaveLength(0)
  localAccess.mockResolvedValueOnce(
    reply({ ...ready().value, routes: { lan: 'ready', relay: 'v2' } }),
  )
  await click('刷新状态')
  expect(buttons()).toHaveLength(1)
  expect(button(qrButton()).disabled).toBe(false)
  const endpoints = [lan, { ...lan, origin: LAN2 }, relay]
  localAccess.mockResolvedValueOnce(ready(endpoints))
  await click('刷新状态')
  expect(buttons()).toHaveLength(3)
  for (const { origin } of endpoints) expect(button(qrButton(origin)).disabled).toBe(false)
  localAccess.mockResolvedValueOnce(withQr(endpoints))
  await click(qrButton(LAN2))
  expect(localAccess).toHaveBeenLastCalledWith({ action: 'qr', route: 'lan', origin: LAN2 })
  expect(container.querySelector('dialog code')?.textContent).toBe(LAN2)
})

it.each([
  [lan, '可信局域网', '同一 Wi-Fi'],
  [relay, '官方加密中转', '跨网络'],
] as const)(
  'opens a verified %s QR with the selected bare origin and four white modules per side',
  async (endpoint, title, guide) => {
    await openQr(endpoint.origin)
    expect(localAccess).toHaveBeenLastCalledWith({ action: 'qr', ...endpoint })
    const dialog = container.querySelector('dialog')!
    expect(dialog.querySelector('h3')?.textContent).toBe('扫码登录本机 · ' + title)
    expect(dialog.textContent).toContain(guide)
    expect(dialog.textContent).toContain('整机长期登录令牌')
    expect(dialog.textContent).toContain('Test Mac')
    expect(dialog.querySelector('code')?.textContent).toBe(endpoint.origin)
    expect(dialog.outerHTML.includes('#token=')).toBe(false)
    expect(image()?.getAttribute('viewBox')).toBe('0 0 29 29')
    expect(image()?.getAttribute('width')).toBe('232')
    expect(image()?.querySelector('rect')?.getAttribute('fill')).toBe('#fff')
    expect(image()?.querySelectorAll('path')).toHaveLength(1)
    expect(image()?.querySelector('path')?.getAttribute('fill')).toBe('#000')
    expect(image()?.querySelector('path')?.getAttribute('d')).toBe('M4 4h1v1h-1zM24 24h1v1h-1z')
    expect(onReady).not.toHaveBeenCalled()
    expect(copy).not.toHaveBeenCalled()
  },
)

it.each([
  '关闭',
  '关闭弹窗',
  'Escape',
  'cancel',
  'backdrop',
  'blur',
  'pagehide',
  'hidden',
  'unmount',
  '刷新状态',
])('removes QR on %s and never restores it on focus', async (reason) => {
  await openQr()
  const dialog = container.querySelector('dialog')!
  await act(async () => {
    switch (reason) {
      case 'Escape':
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        break
      case 'cancel':
        dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
        break
      case 'backdrop': {
        vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 20, 200, 200))
        dialog.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, clientX: 22, clientY: 22 }),
        )
        break
      }
      case 'blur':
      case 'pagehide':
        window.dispatchEvent(new Event(reason))
        break
      case 'hidden':
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
        document.dispatchEvent(new Event('visibilitychange'))
        break
      case 'unmount':
        root.render(null)
        break
      default:
        button(reason).click()
    }
  })
  if (reason === 'backdrop') {
    expect(image()).not.toBeNull()
    await act(async () => {
      dialog.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 19, clientY: 22 }))
    })
  }
  expect(image()).toBeNull()
  expect(proto.close).toHaveBeenCalledOnce()
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
  })
  expect(image()).toBeNull()
})

it.each(['blur', 'unmount'])(
  'holds the loading lock and discards a late QR after %s',
  async (reason) => {
    localAccess.mockResolvedValue(ready())
    await render()
    const pending = deferred()
    localAccess.mockReturnValueOnce(pending.promise)
    await click(qrButton())
    const loading = button('正在生成登录二维码 ' + LAN)
    expect(loading.disabled).toBe(true)
    expect(loading.textContent).toContain('生成中…')
    expect(button(qrButton(RELAY)).disabled).toBe(true)
    expect(container.querySelector('dialog')).toBeNull()
    await act(async () => {
      if (reason === 'unmount') root.render(null)
      else window.dispatchEvent(new Event('blur'))
    })
    if (reason === 'blur') {
      expect(loading.disabled).toBe(true)
      loading.click()
      window.dispatchEvent(new Event('focus'))
    }
    await act(async () => pending.resolve(withQr()))
    expect(actions()).toEqual(['inspect', 'qr'])
    expect(image()).toBeNull()
    expect(onReady).not.toHaveBeenCalled()
    if (reason === 'blur') {
      expect(container.textContent).toContain('窗口已切到后台')
      expect(button(qrButton()).disabled).toBe(false)
      localAccess.mockResolvedValueOnce(withQr())
      await click(qrButton())
      expect(image()).not.toBeNull()
    }
  },
)

it('reuses copy, reports failure and success in the dialog, and clears a revoked endpoint', async () => {
  await openQr(RELAY)
  await click('复制登录链接', 'dialog')
  expect(localAccess).toHaveBeenLastCalledWith({ action: 'copy', ...relay })
  expect(container.querySelector('dialog [role="alert"]')?.textContent).toContain('未能复制')
  localAccess.mockResolvedValueOnce(reply({ ...ready().value, copied: true }))
  await click('复制登录链接', 'dialog')
  expect(button('已复制', 'dialog').disabled).toBe(false)
  expect(container.querySelector('dialog [role="alert"]')).toBeNull()
  expect(image()).not.toBeNull()
  localAccess.mockResolvedValueOnce(lanReady)
  await click('已复制', 'dialog')
  expect(image()).toBeNull()
  expect(copy).not.toHaveBeenCalled()
  expect(onReady).not.toHaveBeenCalled()
})

it('keeps both close buttons available during a pending copy', async () => {
  await openQr()
  const pending = deferred()
  localAccess.mockReturnValueOnce(pending.promise)
  await click('复制登录链接', 'dialog')
  expect(button('复制登录链接', 'dialog').disabled).toBe(true)
  expect(button('关闭弹窗').disabled).toBe(false)
  await click('关闭')
  await act(async () => pending.resolve(reply({ ...ready().value, copied: true })))
  expect(image()).toBeNull()
})

it('closes on a rejected copy without displaying its error', async () => {
  await openQr()
  localAccess.mockRejectedValueOnce(new Error('sensitive'))
  await click('复制登录链接', 'dialog')
  expect(image()).toBeNull()
  expect(container.textContent).not.toContain('sensitive')
})

it.each(['invalid', 'changed', 'rejected', 'failed'])(
  'does not display a QR or refresh the parent when %s',
  async (reason) => {
    localAccess.mockResolvedValue(ready())
    await render()
    if (reason === 'invalid')
      localAccess.mockResolvedValueOnce(
        reply({ ...ready().value, qr: { size: 21, modules: '<svg/>' } }),
      )
    if (reason === 'changed')
      localAccess.mockResolvedValueOnce(
        reply({ ...lanReady.value, qr: matrix, message: '入口已变化' }),
      )
    if (reason === 'rejected') localAccess.mockRejectedValueOnce(new Error('sensitive'))
    if (reason === 'failed') localAccess.mockResolvedValueOnce({ success: false })
    await click(qrButton(RELAY))
    expect(container.querySelector('dialog')).toBeNull()
    expect(container.textContent).not.toContain('sensitive')
    expect(container.textContent).toContain(
      reason === 'invalid'
        ? '未能生成二维码'
        : reason === 'changed'
          ? '入口已变化'
          : '入口状态待核实',
    )
    expect(onReady).not.toHaveBeenCalled()
  },
)

it.each(['ready', 'failed', 'removed', 'late', 'revoked before reply'])(
  'keeps relay setup independent of a parallel LAN QR (%s)',
  async (result) => {
    localAccess.mockResolvedValue(lanReady)
    await render()
    const setup = deferred()
    localAccess.mockReturnValueOnce(setup.promise)
    await click('开启官方加密中转')
    await click('开启并生成登录链接')
    expect(button(qrButton()).disabled).toBe(false)
    const viewing = deferred()
    localAccess.mockReturnValueOnce(viewing.promise)
    await click(qrButton())
    expect(button('复制登录链接', '可信局域网').disabled).toBe(true)
    const late = result === 'late' || result === 'revoked before reply'
    if (late) await act(async () => setup.resolve(result === 'late' ? ready() : ready([relay])))
    await act(async () =>
      viewing.resolve(
        result === 'failed'
          ? reply({ state: 'unknown' })
          : reply({ ...lanReady.value, qr: matrix }),
      ),
    )
    if (!late) {
      expect(container.textContent).toContain('正在开启')
      if (result === 'failed') expect(container.textContent).toContain('未能核实局域网链接')
      else expect(image()).not.toBeNull()
      await act(async () => setup.resolve(result === 'removed' ? ready([relay]) : ready()))
    }
    expect(button(qrButton(RELAY)).disabled).toBe(false)
    expect(!!image()).toBe(result === 'ready' || result === 'late')
    expect(onReady).toHaveBeenCalledOnce()
  },
)

it('retains manage, cancel and confirmed LAN restart without automatically opening a QR', async () => {
  localAccess.mockResolvedValueOnce(reply({ state: 'idle', routes: { lan: 'off', relay: 'off' } }))
  await render()
  await click('管理远程访问')
  expect(container.querySelector('dialog h3')?.textContent).toContain('管理远程访问')
  await click('知道了')
  await click('开启可信局域网')
  await click('取消')
  expect(actions()).toEqual(['inspect'])
  await click('开启可信局域网')
  expect(button('开启并生成登录链接').disabled).toBe(true)
  await act(async () => container.querySelector<HTMLInputElement>('dialog input')!.click())
  localAccess.mockResolvedValueOnce(lanReady)
  await click('开启并生成登录链接')
  expect(localAccess).toHaveBeenLastCalledWith({
    action: 'enable',
    route: 'lan',
    restartConfirmed: true,
  })
  expect(actions()).toEqual(['inspect', 'enable'])
  expect(container.querySelector('dialog')).toBeNull()
  expect(button(qrButton()).disabled).toBe(false)
})
