// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCclinkStore } from '../../stores/cclink-store'
import { CclinkPairingDialog } from './CclinkPairingDialog'

const setupCode = 'CC-ABCDEFGHJKLMNPQR@demo'
const issue = vi.fn()
const listServers = vi.fn()
const copy = vi.fn()
const browse = vi.fn()
let root: Root
let host: HTMLDivElement
const machine = { id: 'mac-1', name: 'Mac mini', hostname: 'mini', status: 'online' }
async function click(label: string) {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent === label)
  expect(button?.disabled).toBe(false)
  await act(async () => button!.click())
}
async function mount() {
  await act(async () => root.render(<CclinkPairingDialog onClose={vi.fn()} onBrowse={browse} />))
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', { cclink: { listServers, generateSetupCode: issue } })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
  HTMLDialogElement.prototype.showModal = vi.fn()
  HTMLDialogElement.prototype.close = vi.fn()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  useCclinkStore.setState({
    initialized: true,
    service: { configured: true },
    session: { loggedIn: true, user: { id: 'demo' } as never },
    realtime: { state: 'online' },
  })
  issue.mockResolvedValue({ code: setupCode, expiresAt: Date.now() + 2000 })
  listServers.mockResolvedValue([])
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useCclinkStore.setState(useCclinkStore.getInitialState(), true)
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('CCLink host pairing dialog', () => {
  it('requires explicit consent and never requests a code on account restore', async () => {
    useCclinkStore.setState({
      session: { loggedIn: true, user: { id: 'demo' } as never, accountOnly: true },
      realtime: { state: 'idle' },
    })
    await mount()
    expect(host.textContent).toContain('确认连接')
    expect(issue).not.toHaveBeenCalled()
    expect(listServers).not.toHaveBeenCalled()
  })
  it('copies only on demand, expires locally and removes the code on disconnect', async () => {
    await mount()
    expect(issue).not.toHaveBeenCalled()
    await click('生成配对码')
    expect(copy).not.toHaveBeenCalled()
    await click('复制配对码')
    expect(copy).toHaveBeenCalledWith(setupCode)
    act(() => {
      vi.advanceTimersByTime(2500)
    })
    expect(host.textContent).toContain('配对码已过期')
    expect(host.textContent).not.toContain(setupCode)
    issue.mockResolvedValue({ code: setupCode, expiresAt: Date.now() + 3000 })
    await click('重新生成')
    expect(host.textContent).toContain(setupCode)
    act(() => useCclinkStore.setState({ realtime: { state: 'offline' } }))
    expect(host.textContent).not.toContain(setupCode)
  })
  it('blocks stale online entries after failed verification without claiming code expiry', async () => {
    await mount()
    await click('生成配对码')
    listServers.mockResolvedValue([machine])
    await click('检查配对结果')
    expect(host.textContent).toContain('打开远程项目')
    const cloud = host.querySelector<SVGElement>('.cc-pair-host > svg')!
    expect(cloud.style.color).toBe('var(--remote-host-amber)')
    expect(cloud.querySelector('rect')).toBeNull()
    expect(cloud.querySelector('path')?.getAttribute('stroke')).toBe('currentColor')
    listServers.mockRejectedValueOnce(new Error('offline'))
    await click('刷新状态')
    expect(host.textContent).toContain('未能核对')
    expect(host.textContent).not.toContain('打开远程项目')
    expect(host.textContent).not.toContain('配对码已过期')
    await click('检查配对结果')
    expect(host.textContent).toContain('打开远程项目')
    listServers.mockResolvedValue([])
    await click('刷新状态')
    expect(host.textContent).not.toContain('配对码已过期')
    expect(host.textContent).not.toContain('打开远程项目')
    expect(issue).toHaveBeenCalledOnce()
  })
  it('distinguishes an existing machine, a failed check and an offline addition by id', async () => {
    listServers.mockResolvedValue([machine])
    await mount()
    await click('生成配对码')
    listServers.mockRejectedValueOnce(new Error('offline'))
    await click('检查配对结果')
    expect(host.textContent).toContain('未能核对')
    await click('检查配对结果')
    expect(host.textContent).toContain('暂未发现新增主机')
    listServers.mockResolvedValue([machine, { ...machine, id: 'mac-2', status: 'offline' }])
    await click('检查配对结果')
    expect(host.textContent).toContain('发现新配对的主机')
    expect(host.textContent).not.toContain(setupCode)
    expect(host.querySelector<HTMLButtonElement>('.cc-pair-host button')?.disabled).toBe(true)
    listServers.mockResolvedValue([machine, { ...machine, id: 'mac-2' }])
    await click('刷新状态')
    expect(browse).not.toHaveBeenCalled()
    await click('打开远程项目')
    expect(browse).toHaveBeenCalledWith('mac-2')
  })
})
