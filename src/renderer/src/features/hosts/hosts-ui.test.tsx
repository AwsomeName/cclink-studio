// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { studioToolPermissions } from '../../components/agent-panel/studio-tool-permissions'
import type { SshHost } from '@shared/hosts'
import { useAgentStore } from '../../stores/agent-store'
import * as conversationNavigation from '../agent-conversations/visit-conversation'
import { useAndroidStore } from '../../stores/android-store'
import { useToastStore } from '../../components/common/Toast'
import { AddEditSshHostDialog } from './AddEditSshHostDialog'
import { ConnectAndroidDialog } from './ConnectAndroidDialog'
import { HostAgentBanner } from './HostAgentBanner'
import { HostAiConfirmDialog } from './HostAiConfirmDialog'
import { HostOverview } from './HostOverview'
import { ImportSshConfigDialog } from './ImportSshConfigDialog'
import { SetupPasswordlessDialog } from './SetupPasswordlessDialog'
import { useHostsStore } from './hosts-store'

const id = '11111111-1111-4111-8111-111111111111'
const host: SshHost = {
  id,
  name: 'gpu',
  source: 'manual',
  address: '8.8.8.8',
  port: 22,
  user: 'root',
  auth: 'password',
  hasPassword: true,
  passwordVariable: 'CCLINK_HOST_GPU_PASSWORD',
  lan: false,
  production: false,
  allowAi: false,
  note: '',
  links: {},
  command: 'ssh root@8.8.8.8',
  createdAt: 1,
}
const api = {
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  setFlag: vi.fn(),
  setCodexHostFlag: vi.fn(),
  revokeUsage: vi.fn(),
  probe: vi.fn(),
  setupPasswordless: vi.fn(),
  scanSshConfig: vi.fn(),
  importSshConfig: vi.fn(),
}
let root: Root
let container: HTMLDivElement
const render = (node: React.ReactNode) => act(async () => root.render(node))
const button = (text: string) =>
  [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === text)!
const field = (text: string) =>
  [...document.querySelectorAll('label')]
    .find((item) => item.textContent?.includes(text))!
    .querySelector<HTMLInputElement>('input, select')!
const click = (element: HTMLElement) => act(async () => element.click())
const type = (element: HTMLElement, value: string) =>
  act(async () => {
    const prototype =
      element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    )
  })
const snapshot = (value: SshHost) => ({ hosts: [value], sshpass: { available: true } })

beforeEach(() => {
  vi.stubGlobal('React', React)
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  for (const mock of Object.values(api)) mock.mockReset()
  api.list.mockResolvedValue(snapshot(host))
  ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = { hosts: api }
  useAndroidStore.getState().reset()
  useHostsStore.setState({
    ...useHostsStore.getInitialState(),
    snapshot: snapshot(host),
    selectedId: id,
  })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  useAgentStore.setState(useAgentStore.getInitialState())
  vi.unstubAllGlobals()
})

describe('hosts page', () => {
  it('asks for the risk dialog before a host is handed to AI, and turns off at once', async () => {
    await render(<HostOverview />)
    const toggle = () => document.querySelector<HTMLElement>('[aria-label="交给 AI 使用"]')!
    await click(toggle())
    expect(api.setFlag).not.toHaveBeenCalled()
    expect(useHostsStore.getState().dialog).toEqual({ kind: 'confirm-ai', id })

    await render(<HostAiConfirmDialog id={id} />)
    expect(document.querySelectorAll('[role=dialog] li')).toHaveLength(3)
    api.list.mockResolvedValue(snapshot({ ...host, allowAi: true }))
    await click(button('确认交给 AI'))
    expect(api.setFlag).toHaveBeenCalledWith({
      id,
      flag: 'allowAi',
      value: true,
      riskAccepted: true,
    })

    await render(<HostOverview />)
    expect(document.querySelector('.hosts-preview')?.textContent).toContain(
      'CCLINK_HOST_GPU_PASSWORD',
    )
    await click(toggle())
    expect(api.setFlag).toHaveBeenLastCalledWith({ id, flag: 'allowAi', value: false })
  })

  it('says next to the chat whether AI may use the host', async () => {
    await render(<HostAgentBanner />)
    expect(container.textContent).toContain('未交给 AI')
    await act(async () =>
      useHostsStore.setState({ snapshot: snapshot({ ...host, allowAi: true, production: true }) }),
    )
    expect(container.textContent).toContain('每条远程命令都要你确认')
  })

  it('detects LAN addresses, tests before saving and never sends an unset password', async () => {
    await render(<AddEditSshHostDialog />)
    await type(field('主机名称'), ' lab ')
    await type(field('主机地址'), '192.168.1.8')
    expect(field('环境标注').value).toBe('lan')
    expect(document.body.textContent).toContain('所有主机默认不交给 AI')
    await type(field('环境标注'), 'production')
    expect(document.body.textContent).toContain('所有主机默认不交给 AI')
    await type(field('环境标注'), 'lan')

    api.probe.mockResolvedValue({ reachable: false, message: '连接超时', checkedAt: 1 })
    await click(button('测试连接'))
    expect(api.probe).toHaveBeenCalledWith({ address: '192.168.1.8', port: 22 })
    expect(document.body.textContent).toContain('连接超时')

    api.create.mockRejectedValueOnce(
      new Error("Error invoking remote method 'hosts:create': Error: 已有同名主机：lab"),
    )
    await click(button('保存并查看'))
    expect(document.querySelector('[role=alert]')?.textContent).toBe('已有同名主机：lab')
    api.create.mockResolvedValue({ ...host, name: 'lab', allowAi: false })
    await click(button('保存并查看'))
    const sent = api.create.mock.calls.at(-1)![0]
    expect(sent).toMatchObject({ name: 'lab', lan: true, production: false, auth: 'key' })
    expect(sent).not.toHaveProperty('password')
    expect(sent).not.toHaveProperty('allowAi')
    expect(useToastStore.getState().message).toContain('默认不交给 AI')
  })

  it('keeps a saved password hidden and unchanged when editing', async () => {
    await render(<AddEditSshHostDialog id={id} />)
    expect(field('登录密码').value).not.toContain('secret')
    api.update.mockResolvedValue(host)
    api.probe.mockResolvedValue({ reachable: true, message: '', checkedAt: 1 })
    await type(field('用途备注'), '训练')
    await click(button('保存'))
    expect(api.update).toHaveBeenCalledWith(expect.objectContaining({ id, note: '训练' }))
    expect(api.update.mock.calls[0]![0]).not.toHaveProperty('password')
  })

  it('imports only new aliases and shows skipped lines', async () => {
    const candidate = { address: '10.0.0.1', port: 22, lan: true, imported: false }
    api.scanSshConfig.mockResolvedValue({
      state: 'ready',
      candidates: [
        { ...candidate, alias: 'new' },
        { ...candidate, alias: 'old', imported: true },
      ],
      warnings: ['第 3 行无法识别，已跳过'],
    })
    api.importSshConfig.mockResolvedValue([{ ...host, allowAi: false }])
    await render(<ImportSshConfigDialog />)
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
    expect(boxes.map((box) => box.disabled)).toEqual([false, true])
    expect(document.body.textContent).toContain('第 3 行')
    await click(button('导入所选主机'))
    expect(api.importSshConfig).toHaveBeenCalledWith(['new'])
  })

  it('explains a missing ssh config', async () => {
    api.scanSshConfig.mockResolvedValue({ state: 'missing', candidates: [], warnings: [] })
    await render(<ImportSshConfigDialog />)
    expect(document.body.textContent).toContain('没有 ~/.ssh/config')
    expect(button('导入所选主机').disabled).toBe(true)
  })

  it('opens passwordless setup dialog from overview and installs key', async () => {
    await render(<HostOverview />)
    await click(button('配置免密'))
    expect(useHostsStore.getState().dialog).toEqual({ kind: 'setup-passwordless', id })

    api.setupPasswordless.mockResolvedValue({
      host: { ...host, auth: 'key', hasPassword: false },
      publicKeyPath: '/Users/test/.ssh/id_ed25519.pub',
      createdKey: false,
      passwordCleared: true,
      alreadyAuthorized: false,
    })
    api.list.mockResolvedValue(snapshot({ ...host, auth: 'key', hasPassword: false }))
    await render(<SetupPasswordlessDialog id={id} />)
    await click(button('开始配置免密'))
    expect(api.setupPasswordless).toHaveBeenCalledWith({ id, createKeyIfMissing: true })
    expect(useHostsStore.getState().dialog).toBeNull()
    expect(useHostsStore.getState().probes[id]).toMatchObject({ reachable: true })
  })

  it('preserves LAN flag on a LAN production host and supports clearing saved password', async () => {
    const lanProd: SshHost = { ...host, address: '192.168.1.10', lan: true, production: true }
    useHostsStore.setState({ snapshot: snapshot(lanProd), selectedId: id })
    api.update.mockResolvedValue({ ...lanProd, hasPassword: false })
    api.list.mockResolvedValue(snapshot({ ...lanProd, hasPassword: false }))
    api.probe.mockResolvedValue({ reachable: true, message: '', checkedAt: 1 })

    await render(<AddEditSshHostDialog id={id} />)
    await click(button('清除已保存密码'))
    await click(button('保存'))
    expect(api.update).toHaveBeenCalledWith(
      expect.objectContaining({ id, lan: true, production: true, password: null }),
    )
  })

  it('renders one personal decision for a production host, with no persistent choice', () => {
    const summary = [{ label: '任务内容', value: '首行\n' + '长'.repeat(20000) }]
    const [card] = studioToolPermissions([
      {
        id,
        toolName: 'codexhost_delegate_start',
        summary,
        riskLevel: 'destructive',
        allowAlways: false,
      },
    ])
    expect(card.tone).toBe('warning')
    expect(card.title).toContain('生产主机')
    expect(card.rows).toEqual(summary)
    expect(card.actions.map((action) => action.label)).toEqual(['允许本次', '拒绝'])
  })

  it('O15 opens the originating conversation and revokes without stopping the host, then blocks all AI requests', async () => {
    const machineId = '22222222-2222-4222-8222-222222222222'
    useHostsStore.setState({
      ...useHostsStore.getInitialState(),
      snapshot: {
        hosts: [],
        sshpass: { available: true },
        codexHostPolicies: {},
        codexHostUsage: [
          {
            grantId: id,
            machineId,
            conversationId: 'agent-2-test',
            callerPath: '/source',
            task: '构建完整任务',
            project: '/repo',
            source: 'full',
          },
        ],
      },
      collab: {
        machines: [{ id: machineId, name: '副Mac-Pro', originKind: 'lan' }],
        probes: {},
        shares: [],
        error: null,
      },
      selectedId: `codexhost:${machineId}`,
    })
    const visit = vi.spyOn(conversationNavigation, 'visitConversation').mockResolvedValue(undefined)
    const conversationId = useAgentStore
      .getState()
      .createConversation({ id: 'agent-2-test', activate: false })
    useAgentStore.setState(({ conversations }) => ({
      conversations: {
        ...conversations,
        [conversationId]: { ...conversations[conversationId], title: '本地构建会话' },
      },
    }))
    await render(<HostOverview />)
    expect(button('撤销').matches('.hosts-btn.danger')).toBe(true)
    await click(button('本地构建会话'))
    expect(visit).toHaveBeenCalledWith(conversationId, { workspaceKey: '/source' })
    expect(api.revokeUsage).not.toHaveBeenCalled()
    expect(container.textContent).toContain('构建完整任务')
    expect(container.textContent).toContain('/repo · 完全访问')
    expect(container.textContent).toContain('未授权时 AI 可见的信息')
    expect(document.querySelector('[aria-label="交给 AI 使用"]')).toBeNull()
    api.list.mockResolvedValue({ hosts: [], sshpass: { available: true } })
    await click(button('撤销'))
    expect(api.revokeUsage).toHaveBeenCalledWith(id)
    expect(container.textContent).toContain('暂无有效授权')
    await click(document.querySelector<HTMLElement>('[aria-label="禁止 AI 申请"]')!)
    expect(api.setCodexHostFlag).toHaveBeenCalledWith({ machineId, flag: 'blockAi', value: true })
  })

  it('R08 renders the effective policy on the first linked SSH row', async () => {
    const machineId = '22222222-2222-4222-8222-222222222222'
    const linked = { ...host, links: { codexhost: machineId } }
    useHostsStore.setState({
      snapshot: {
        hosts: [
          linked,
          { ...linked, id: '33333333-3333-4333-8333-333333333333', name: 'prod', production: true },
        ],
        sshpass: { available: true },
        codexHostPolicies: { [machineId]: { blockAi: false, production: true, note: 'linked' } },
      },
      collab: {
        machines: [{ id: machineId, name: 'Mac', originKind: 'lan' }],
        probes: {},
        shares: [],
        error: null,
      },
      selectedId: id,
    })
    await render(
      <>
        <HostAgentBanner />
        <HostOverview />
      </>,
    )
    expect(container.textContent).toContain('生产主机，每次委派都须本人确认')
    expect(container.textContent).toContain('用途：linked')
    expect(
      document.querySelector('[aria-label="生产主机保护"]')?.getAttribute('aria-checked'),
    ).toBe('true')
  })

  it('never offers this computer as a cross-host target', async () => {
    const machineId = '22222222-2222-4222-8222-222222222222'
    useHostsStore.setState({
      snapshot: {
        hosts: [],
        sshpass: { available: true },
        codexHostPolicies: { [machineId]: { blockAi: false, production: false } },
      },
      collab: {
        machines: [{ id: machineId, name: '本机 CodexHost', originKind: 'loopback' }],
        probes: {},
        shares: [],
        error: null,
      },
      selectedId: `codexhost:${machineId}`,
    })
    await render(
      <>
        <HostAgentBanner />
        <HostOverview />
      </>,
    )
    expect(container.textContent).toContain('不能跨主机委派给自己')
    expect(container.textContent).not.toContain('已交给 AI')
    expect(document.querySelector('[aria-label="交给 AI 使用"]')).toBeNull()
    expect(useHostsStore.getState().dialog).toBeNull()
  })

  it('renders Android device overview safely without hijacking active device and supports remembered offline Wi-Fi reconnect', async () => {
    const androidApi = {
      getDeviceScreenState: vi.fn(async () => ({
        serial: '192.168.31.104:41927',
        state: 'unlocked',
      })),
      getHostsSnapshot: vi.fn(async () => ({
        adbAvailable: true,
        devices: [],
        knownDevices: [],
        activeSerial: null,
      })),
      pairWifi: vi.fn(async () => ({
        success: true,
        address: '192.168.31.88:37129',
        message: '已配对 192.168.31.88:37129',
      })),
      connectWifi: vi.fn(async () => ({
        success: true,
        address: '192.168.31.88:43195',
        message: '已连接 192.168.31.88:43195',
        knownDevice: {
          id: '33333333-3333-4333-8333-333333333333',
          name: 'Vivo X100',
          address: '192.168.31.88:43195',
          note: '',
          createdAt: '2026-12-27T00:00:00.000Z',
          updatedAt: '2026-12-27T00:00:00.000Z',
        },
      })),
    }
    ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = {
      hosts: api,
      android: androidApi,
    }
    useAndroidStore.getState().applyHostsSnapshot({
      adbAvailable: true,
      activeSerial: null,
      devices: [
        {
          serial: '192.168.31.104:41927',
          state: 'device',
          isEmulator: false,
          model: 'Pixel 8',
          androidVersion: '15',
          transport: 'wifi',
        },
      ],
      knownDevices: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          name: 'OnePlus 12 · 展厅机',
          address: '192.168.31.156:38412',
          note: '离线记忆',
          createdAt: '2026-12-27T00:00:00.000Z',
          updatedAt: '2026-12-27T00:00:00.000Z',
        },
      ],
    })
    useHostsStore.setState({ selectedId: 'android:192.168.31.104:41927' })
    await render(
      <>
        <HostAgentBanner />
        <HostOverview />
      </>,
    )
    expect(container.textContent).toContain('安全浏览模式')
    expect(container.textContent).toContain('未设为活跃')
    expect(container.textContent).not.toContain('这台主机上的项目')

    useHostsStore.setState({ selectedId: 'android-known:22222222-2222-4222-8222-222222222222' })
    await render(<HostOverview />)
    expect(container.textContent).toContain('OnePlus 12 · 展厅机')
    expect(button('一键重连')).toBeTruthy()
    expect(button('更新端口重连')).toBeTruthy()

    await render(<ConnectAndroidDialog initialTab="wifi" />)
    await type(field('配对地址'), '192.168.31.88:37129')
    await type(field('配对码'), '482910')
    await click(button('执行配对 (adb pair)'))
    expect(androidApi.pairWifi).toHaveBeenCalledWith({
      address: '192.168.31.88:37129',
      pairingCode: '482910',
    })
    // 配对后一次性配对码自动清空
    expect(field('配对码').value).toBe('')
  })
})
