// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CclinkServer } from '@shared/cclink'
import type { CclinkAgentHostStatus } from '@shared/ipc/cclink-agent-host'
import { useCclinkStore } from '../../stores'
import { useWorkspaceOpenStore } from '../workspace-open/workspace-open-store'
import { useAgentHostStatusStore } from './cclink-agent-host-status'
import { CclinkHostList } from './CclinkHostList'

const NOW = Date.now()
const server = (id: string, name: string, extra: Partial<CclinkServer> = {}): CclinkServer => ({
  id,
  name,
  hostname: name,
  os: 'darwin',
  status: 'offline',
  agentVersion: 'unknown',
  lastSeen: NOW - 3 * 86_400_000,
  workspaces: [],
  ...extra,
})

const hostStatus: CclinkAgentHostStatus = {
  supported: true,
  enabled: false,
  phase: 'disabled',
  detail: null,
  version: '0.8.50',
  pendingVersion: null,
  lastCheckedAt: null,
  updateError: null,
  pairing: false,
  agentId: 'agent-mbp-9f3a',
}

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('React', React)
  const studio = {
    cclinkAgentHost: {
      getStatus: vi.fn(async () => hostStatus),
      identify: vi.fn(async () => hostStatus),
    },
  }
  vi.stubGlobal('cclinkStudio', studio)
  Object.assign(window, { cclinkStudio: studio })
  useAgentHostStatusStore.setState({ status: hostStatus })
  useCclinkStore.setState({
    servers: [
      server('agent-air-1c8e', 'lcs-MacBook-Air.local', { status: 'online' }),
      server('agent-old-2d19', 'appledeMacBook-Pro.local'),
      server('agent-mbp-9f3a', 'appledeMacBook-Pro.local'),
      server('agent-nuc-5a03', 'lc-NH5x', { status: 'connecting' }),
    ],
    realtime: { ...useCclinkStore.getState().realtime, state: 'online' },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('lists CCLink hosts as shared cards, with this computer apart and twins told apart', () => {
  act(() => root.render(<CclinkHostList />))
  const cards = [...container.querySelectorAll('.cs-host')]
  expect(cards.map((card) => card.querySelector('strong')?.textContent)).toEqual([
    'lcs-MacBook-Air.local',
    'appledeMacBook-Pro.local',
    'lc-NH5x',
    'appledeMacBook-Pro.local',
  ])
  const [air, old, nuc, mine] = cards
  expect(container.textContent).toContain('发现同名主机：appledeMacBook-Pro.local')
  expect(old.textContent).toContain('同名 · ID …2d19')
  expect(old.textContent).toContain('离线 · 最后在线 3 天前')
  expect(nuc.textContent).toContain('连接中')
  expect(mine.textContent).toContain('这台电脑')
  expect(mine.textContent).toContain('同名 · ID …9f3a')

  const button = (card: Element, label: string) =>
    [...card.querySelectorAll('button')].find((item) => item.textContent === label)!
  expect(button(old, '打开远程项目').disabled).toBe(true)
  expect(button(mine, '打开远程项目').disabled).toBe(true)
  expect(button(old, '重命名').disabled).toBe(true)

  const open = button(air, '打开远程项目')
  expect(open.disabled).toBe(false)
  act(() => open.click())
  expect(useWorkspaceOpenStore.getState()).toMatchObject({
    open: true,
    step: 'remote',
    initialCclinkServerId: 'agent-air-1c8e',
  })
})

it('removes a host from the account after confirming, then refreshes the list', async () => {
  const unpairServer = vi.fn(async () => undefined)
  const refreshServers = vi.fn(async () => [])
  Object.assign(window.cclinkStudio, { cclink: { unpairServer } })
  useCclinkStore.setState({ refreshServers })
  act(() => root.render(<CclinkHostList />))
  const old = [...container.querySelectorAll('.cs-host')][1]
  const removeButton = [...old.querySelectorAll('button')].find((b) => b.textContent === '移除')!
  expect(removeButton.disabled).toBe(false)
  act(() => removeButton.click())
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('这个账号的所有设备')
  expect(dialog.textContent).toContain('ID …2d19')
  expect(unpairServer).not.toHaveBeenCalled()
  const confirm = [...dialog.querySelectorAll('button')].find(
    (b) => b.textContent === '从账号删除',
  )!
  await act(async () => confirm.click())
  expect(unpairServer).toHaveBeenCalledWith('agent-old-2d19')
  expect(refreshServers).toHaveBeenCalled()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})
