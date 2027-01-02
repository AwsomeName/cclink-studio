// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { studioToolPermissions } from '../../components/agent-panel/studio-tool-permissions'
import type { SshHost } from '@shared/hosts'
import { useAgentStore } from '../../stores/agent-store'
import * as conversationNavigation from '../agent-conversations/visit-conversation'
import { useAndroidStore } from '../../stores/android-store'
import * as clipboard from '../../utils/clipboard'
import { useToastStore } from '../../components/common/Toast'
import { AddEditSshHostDialog } from './AddEditSshHostDialog'
import { ConnectAndroidDialog } from './ConnectAndroidDialog'
import { HostAgentBanner } from './HostAgentBanner'
import { HostAiConfirmDialog } from './HostAiConfirmDialog'
import { createTabCommands } from '../../bootstrap/commands/tab-commands'
import { useCclinkStore } from '../../stores/cclink-store'
import { useTabStore } from '../../stores/tab-store'
import { useDesktopKeepAliveStore } from '../remote-desktop/desktop-keep-alive'
import { HostTabActions } from './HostTabActions'
import * as terminals from './host-terminals'
import { COLAB_HOST, type ColabSnapshot } from '@shared/colab-compute'
import {
  MODAL_HOST,
  type ModalJob,
  type ModalRequest,
  type ModalResponse,
  type ModalSnapshot,
} from '@shared/modal-compute'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { ModalBadge } from './ModalHostOverview'
import { restoreModalTarget, selectModalTarget } from './modal-view'
import { ColabBadge } from './ColabHostOverview'
import { useColabView } from './colab-view'
import { HostsSidebar } from './HostsSidebar'
import { TransferStatus } from './TransferEntry'
import { browse, readFolder, transfer, useTransfersView } from './transfer-view'
import { TRANSFER_SCOPE_ID } from './navigation'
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
  transfer: vi.fn(),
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
  useCclinkStore.setState({ servers: [] })
  useTabStore.setState(useTabStore.getInitialState(), true)
  useDesktopKeepAliveStore.setState({ parked: {} })
  useAgentStore.setState(useAgentStore.getInitialState())
  vi.unstubAllGlobals()
})

describe('hosts page', () => {
  it('projects Colab in cloud hosts, switches high memory and warns globally for orphans', async () => {
    const state: ColabSnapshot = {
      version: 1,
      probe: 'ready',
      account: 'a***@example.org',
      usage: { rate: 2.5, balance: 80, assignments: 1 },
      policy: { enabled: true, minutes: 10 },
      jobs: [],
      instances: [
        {
          endpoint: 'ep1',
          name: '?',
          orphan: true,
          managed: false,
          hardware: 'L4',
          variant: 'GPU',
          shape: 'standard',
          observedAt: Date.now(),
          lastActivity: Date.now(),
        },
      ],
    }
    const request = vi.fn(async () => ({ ok: true, snapshot: state }))
    Object.assign(window.cclinkStudio, { colab: { request, onChanged: () => () => {} } })
    useHostsStore.setState({ snapshot: { ...snapshot(host), colab: true }, selectedId: COLAB_HOST })
    await render(
      <>
        <HostsSidebar />
        <HostOverview />
        <ColabBadge />
      </>,
    )
    await click(button('云算力'))
    expect(container.textContent).toContain('云端 GPU 算力')
    expect(container.textContent).toContain('孤儿卡 [?]')
    expect(container.textContent).toContain('10 分钟')
    await click(button('＋ 开长驻 GPU & SSH'))
    await type(field('GPU 型号'), 'H100')
    expect(field('主机内存').disabled).toBe(true)
    await type(field('GPU 型号'), 'A100')
    expect(field('主机内存').disabled).toBe(false)
    await click(button('取消'))
    await render(<ColabBadge />)
    const badge = container.querySelector<HTMLButtonElement>('.colab-badge')!
    expect(badge.textContent).toContain('2.50 CU/h')
    await click(badge)
    expect(button('主机 → Google Colab GPU')).toBeTruthy()
    await click(button('释放'))
    expect(request).toHaveBeenCalledWith({ action: 'stop', endpoint: 'ep1' })
  })
  it('offers terminal setup only when the CLI is missing, hides cloud on unsupported hosts', async () => {
    const state = {
      version: 1,
      probe: 'CLI_UNAVAILABLE',
      policy: { enabled: true, minutes: 10 },
      jobs: [],
      instances: [],
    }
    useColabView.setState({ snapshot: undefined })
    await render(<HostsSidebar />)
    expect(button('云算力')).toBeUndefined()
    await render(<></>)
    Object.assign(window.cclinkStudio, {
      colab: { request: async () => ({ ok: true, snapshot: state }) },
    })
    useHostsStore.setState({ snapshot: { ...snapshot(host), colab: true }, selectedId: COLAB_HOST })
    await render(<HostOverview />)
    expect(container.textContent).toContain('uv tool install google-colab-cli')
    expect(button('＋ 开长驻 GPU & SSH').disabled).toBe(true)
    const open = vi.spyOn(terminals, 'openHostTerminal').mockResolvedValue()
    await click(button('打开本机终端处理'))
    expect(open).toHaveBeenCalledWith('local', '本机')
  })
  it.each([
    ['CLI_UNAVAILABLE', 'uv tool install google-colab-cli && colab whoami'],
    ['AUTH_REQUIRED', 'colab whoami'],
  ])(
    'copies the visible setup command for %s and reports clipboard errors',
    async (probe, command) => {
      const state = { probe, instances: [], jobs: [], policy: { enabled: true, minutes: 10 } }
      Object.assign(window.cclinkStudio, {
        colab: { request: async () => ({ ok: true, snapshot: state }) },
      })
      useHostsStore.setState({
        snapshot: { ...snapshot(host), colab: true },
        selectedId: COLAB_HOST,
      })
      const copy = vi
        .spyOn(clipboard, 'copyTextToClipboard')
        .mockResolvedValueOnce()
        .mockRejectedValueOnce(Error('blocked'))
      await render(<HostOverview />)
      expect(container.querySelector('code')?.textContent).toBe(command)
      await click(button('复制命令'))
      expect(copy).toHaveBeenCalledWith(command)
      expect(useToastStore.getState()).toMatchObject({ message: '命令已复制', type: 'success' })
      await click(button('复制命令'))
      expect(useToastStore.getState()).toMatchObject({
        message: '复制失败，请手动复制命令',
        type: 'error',
      })
    },
  )
  it('shows running time without a visible GPU, completed duration, and older records', async () => {
    vi.useFakeTimers()
    try {
      const now = Date.now()
      const state = {
        probe: 'ready',
        instances: [],
        policy: { enabled: true, minutes: 10 },
        jobs: [
          { id: 'studio-one', startedAt: now - 2000, status: 'running', script: 'train.py' },
          {
            id: 'studio-two',
            startedAt: now - 90000,
            endedAt: now - 28000,
            status: 'cleanup_failed',
            script: 'predict.py',
          },
          { id: 'studio-legacy', startedAt: now - 90000, status: 'cancelled' },
        ],
      }
      Object.assign(window.cclinkStudio, {
        colab: { request: async () => ({ ok: true, snapshot: state }) },
      })
      useHostsStore.setState({
        snapshot: { ...snapshot(host), colab: true },
        selectedId: COLAB_HOST,
      })
      await render(<HostOverview />)
      expect(container.textContent).toContain('SSH 终端输入或有效输出')
      const rows = container.querySelectorAll('.colab-audit tbody tr')
      expect(rows[0].textContent).toContain('train.py')
      expect(rows[0].textContent).toContain('00:00:02')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000)
      })
      expect(rows[0].textContent).toContain('00:00:05')
      expect(rows[1].textContent).toContain('00:01:02')
      expect(rows[1].textContent).toContain('重试释放')
      expect(rows[2].querySelector('.colab-script')?.textContent).toBe('—')
    } finally {
      vi.useRealTimers()
    }
  })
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

describe('host connection shortcuts', () => {
  const hostTarget = vi.fn()
  beforeEach(() => {
    hostTarget.mockReset().mockResolvedValue({ candidates: ['10.0.1.4'], device: null })
    Object.assign(window.cclinkStudio, { remoteDesktop: { hostTarget } })
    useHostsStore.setState({
      collab: {
        machines: [{ id: 'a', name: 'Mac', originKind: 'lan' }],
        shares: [{ id: 'd', name: 'Share', online: true } as never],
        probes: {},
        error: null,
      },
    })
    useCclinkStore.setState({
      servers: [
        {
          id: 'b',
          name: 'Server',
          hostname: 's.local',
          os: 'mac',
          status: 'offline',
          agentVersion: '',
          lastSeen: 0,
          workspaces: [],
        },
      ],
    })
    useAndroidStore.getState().applyHostsSnapshot({
      adbAvailable: true,
      activeSerial: null,
      devices: [
        {
          serial: 'phone',
          state: 'offline',
          isEmulator: false,
          transport: 'usb',
          model: 'Pixel',
        },
      ],
      knownDevices: [],
    })
  })
  it('keeps both entries on the same transfer tab and returns a paired host to the chosen pane', async () => {
    useTransfersView.setState(useTransfersView.getInitialState())
    api.transfer.mockResolvedValue({
      ok: true,
      folder: { home: '/demo', path: '/demo', free: 1000, entries: [] },
      jobs: [],
    })
    await show('local')
    await click(button('⇄ 文件互传'))
    expect(useHostsStore.getState().selectedId).toBe(TRANSFER_SCOPE_ID)
    const right = container.querySelector<HTMLSelectElement>('select[aria-label="右栏主机"]')!
    expect([...right.options].map((o) => o.value)).toEqual(
      expect.arrayContaining(['local', id, 'codexhost:a']),
    )
    expect(right.textContent).not.toMatch(/Pixel|Kaggle|Modal|Colab/)
    await type(right, 'codexhost:a')
    await click(button('补充 SSH 登录'))
    const dialog = useHostsStore.getState().dialog
    if (dialog?.kind !== 'add') throw Error('missing dialog')
    expect(dialog).toMatchObject({ name: 'Mac', links: { codexhost: 'a' }, transferSide: 'right' })
    await render(<AddEditSshHostDialog {...dialog} />)
    expect(field('主机名称').value).toBe('Mac')
    await type(field('主机地址'), '10.0.1.4')
    api.create.mockResolvedValue({ ...host, name: 'Mac' })
    await click(button('保存并查看'))
    expect(useTransfersView.getState().right.host).toBe(id)
    expect(useHostsStore.getState().selectedId).toBe(TRANSFER_SCOPE_ID)
    expect(useTransfersView.getState().left.host).toBe('local')
    useTransfersView.setState(useTransfersView.getInitialState())
  })
  it('shows partial copies with skipped paths and no pending action', async () => {
    const initial = useTransfersView.getInitialState()
    const message = '已跳过 2 个链接或特殊文件（project/cycle、project/pipe）'
    api.transfer.mockResolvedValue({
      ok: true,
      folder: { home: '/demo', path: '/demo', free: 1000, entries: [] },
      jobs: [],
    })
    useTransfersView.setState({
      ...initial,
      jobs: [
        {
          id: 'copy',
          name: 'project',
          from: 'local',
          to: id,
          destination: '/demo/project',
          side: 'right',
          state: 'partial',
          total: 10,
          offset: 10,
          speed: 0,
          message,
        },
      ],
    })
    try {
      await show(TRANSFER_SCOPE_ID)
      const row = container.querySelector('.hosts-transfer article')
      expect(row?.textContent).toContain('部分完成')
      expect(row?.textContent).toContain(message)
      expect(row?.textContent).toContain('定位文件')
      expect(row?.textContent).not.toMatch(/已完成|继续|取消/)
    } finally {
      await act(async () => useTransfersView.setState(initial))
    }
  })
  it('suspends status polling while hidden and refreshes when visible', async () => {
    const initial = useTransfersView.getInitialState()
    useTransfersView.setState(initial)
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    api.transfer.mockResolvedValue({ ok: true, jobs: [] })
    await render(<TransferStatus />)
    expect(api.transfer).not.toHaveBeenCalled()
    hidden.mockReturnValue('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(api.transfer).toHaveBeenCalledTimes(1)
  })
  it('discards a stale action response after a newer status update', async () => {
    useTransfersView.setState(useTransfersView.getInitialState())
    let finish!: (r: unknown) => void
    api.transfer.mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = r
        }),
    )
    const first = transfer({ action: 'cancel', id })
    api.transfer.mockResolvedValue({ ok: true, jobs: [] })
    await transfer({ action: 'status' })
    finish({ ok: true, jobs: [{ id, state: 'running' }] })
    await first
    expect(useTransfersView.getState().jobs).toEqual([])
  })
  it('reloads the pane on SSH endpoint edits and drops selections when removed', async () => {
    useTransfersView.setState({
      ...useTransfersView.getInitialState(),
      left: { host: id, selected: [] },
    })
    api.transfer.mockResolvedValue({
      ok: true,
      jobs: [],
      folder: { path: '/demo', home: '/demo', free: 1, entries: [] },
    })
    await show(TRANSFER_SCOPE_ID)
    const count = api.transfer.mock.calls.length
    await act(async () =>
      useHostsStore.setState({
        snapshot: snapshot({ ...host, address: '10.0.0.5', command: 'ssh root@10.0.0.5' }),
      }),
    )
    expect(api.transfer.mock.calls.length).toBeGreaterThan(count)
    await act(async () => useHostsStore.setState({ snapshot: { ...snapshot(host), hosts: [] } }))
    expect(container.textContent).toContain('已移除')
    expect(useTransfersView.getState().left.folder).toBeUndefined()
  })
  it('shows a completed empty folder at 100% and matches a decomposed arrival name', async () => {
    const initial = useTransfersView.getInitialState()
    const file = '中文é'
    const job = {
      id,
      name: file,
      state: 'done' as const,
      from: id,
      to: 'local',
      side: 'left' as const,
      destination: '/demo/' + file,
      total: 0,
      offset: 0,
      speed: 0,
    }
    useTransfersView.setState({
      ...initial,
      left: { host: 'local', path: '/demo', selected: [], arrived: job.destination },
      jobs: [job],
    })
    api.transfer.mockResolvedValue({
      ok: true,
      jobs: [job],
      folder: {
        home: '/demo',
        path: '/demo',
        free: 100,
        entries: [{ name: file.normalize('NFD'), kind: 'dir' }],
      },
    })
    await show(TRANSFER_SCOPE_ID)
    expect(container.textContent).toContain('100%')
    expect(container.querySelector('.arrived')).toBeTruthy()
  })
  it('submits the same copy only once while the first click is still pending', async () => {
    useTransfersView.setState(useTransfersView.getInitialState())
    const request = {
      action: 'copy' as const,
      from: { host: id, path: '/a' },
      to: { host: 'local', path: '/b' },
      names: ['x'],
      targetSide: 'right' as const,
    }
    api.transfer.mockResolvedValue({ ok: true, jobs: [] })
    await Promise.all([transfer(request), transfer(request)])
    expect(api.transfer).toHaveBeenCalledTimes(1)
  })
  it('keeps the latest directory when an earlier list arrives late', async () => {
    useTransfersView.setState(useTransfersView.getInitialState())
    let finish!: (r: unknown) => void
    api.transfer.mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = r
        }),
    )
    browse('left', id, '/old')
    const old = readFolder('left')
    browse('left', 'local', '/new')
    const response = (path: string) => ({
      ok: true,
      folder: { path, home: '/', free: 1, entries: [] },
      jobs: [],
    })
    api.transfer.mockResolvedValue(response('/new'))
    await readFolder('left')
    finish(response('/old'))
    await old
    expect(useTransfersView.getState().left.folder?.path).toBe('/new')
  })
  async function show(hostId: string) {
    useHostsStore.setState({ selectedId: hostId })
    useTabStore.setState({ tabScope: 'host:' + hostId })
    await render(
      <>
        <HostOverview />
        <HostTabActions
          hostId={hostId}
          onNewTerminal={() => void terminals.openCurrentHostTerminal()}
        />
      </>,
    )
  }
  it.each([id, 'codexhost:a', 'cclink:b', 'local', 'share:d', 'android:phone'])(
    'agrees on SSH and desktop for %s',
    async (hostId) => {
      await show(hostId)
      const remote = [id, 'codexhost:a', 'cclink:b'].includes(hostId)
      expect(container.querySelectorAll('.remote-desktop-launch')).toHaveLength(remote ? 2 : 0)
      expect(container.textContent?.includes('打开 SSH 终端')).toBe(remote)
      expect(container.textContent?.includes('新建 SSH 终端')).toBe(remote)
      if (hostId === 'local') expect(container.textContent).toContain('新建本机终端')
    },
  )
  it.each([true, false])(
    'prefills SSH and closes the saved dialog even if terminal fails (%s)',
    async (fail) => {
      const launch = vi.spyOn(terminals, 'openHostTerminal').mockResolvedValue(undefined)
      if (fail) launch.mockRejectedValue(Error('PTY unavailable'))
      await show('codexhost:a')
      await click(button(fail ? '新建 SSH 终端' : '>_ 打开 SSH 终端'))
      const dialog = useHostsStore.getState().dialog
      expect(dialog).toEqual({
        kind: 'add',
        address: '10.0.1.4',
        name: 'Mac',
        links: { codexhost: 'a' },
        connect: true,
      })
      if (dialog?.kind !== 'add') throw Error('missing dialog')
      await render(<AddEditSshHostDialog {...dialog} />)
      expect(field('环境标注').value).toBe('lan')
      api.create.mockResolvedValue({ ...host, name: 'Saved' })
      await click(button('保存并连接'))
      expect(api.create).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ lan: true, address: '10.0.1.4', links: { codexhost: 'a' } }),
      )
      expect(launch).toHaveBeenCalledExactlyOnceWith(id, 'Saved')
      expect(useHostsStore.getState().dialog).toBeNull()
      if (fail)
        expect(useToastStore.getState().message).toContain(
          '主机已保存，终端打开失败：PTY unavailable',
        )
    },
  )
  it('routes the desktop command to the selected host and rejects unsupported scopes', async () => {
    const command = createTabCommands().find((item) => item.id === 'desktop.newTab')!
    for (const hostId of ['local', 'share:d', 'android:phone']) {
      useTabStore.setState({ tabScope: 'host:' + hostId })
      expect(() => command.action()).toThrow('不支持远程桌面')
    }
    useTabStore.setState({ tabs: [], tabScope: 'host:codexhost:a' })
    await command.action()
    expect(useTabStore.getState().getActiveTab()).toMatchObject({
      type: 'remote-desktop',
      tabScope: 'host:codexhost:a',
      desktopTarget: { hostName: 'Mac', hostKey: 'codexhost:a' },
    })
  })
  it('prefills a CCLink address for save only and abandons late terminal prompts', async () => {
    await show('cclink:b')
    await click(button('补充 SSH 信息'))
    expect(useHostsStore.getState().dialog).toMatchObject({
      address: '10.0.1.4',
      connect: false,
      links: { cclink: 'b' },
    })
    await act(async () => {
      useHostsStore.setState({ dialog: null })
      const pending = terminals.openCurrentHostTerminal()
      useTabStore.setState({ tabScope: 'host:local' })
      await pending
    })
    expect(useHostsStore.getState().dialog).toBeNull()
  })
  it('counts parked desktops only on other hosts together with running terminals', async () => {
    const other = {
      type: 'remote-desktop' as const,
      id: 'o',
      desktopMode: 'vnc' as const,
      tabScope: 'host:other',
      title: 'desk',
      icon: '',
    }
    useTabStore.setState({
      tabs: [
        other,
        {
          ...other,
          id: 't',
          type: 'terminal',
          terminal: { status: 'running', sessionId: 's' } as never,
        },
      ],
    })
    await show(id)
    await act(async () =>
      useDesktopKeepAliveStore.setState({
        parked: { o: other, project: { ...other, id: 'project', tabScope: undefined } },
      }),
    )
    expect(container.textContent).toContain('其他 1 个终端、1 个桌面保活')
  })
})

it('warns about uncertain billing even without an identified endpoint', async () => {
  const state = { probe: 'PROBE_FAILED', unverified: true, jobs: [], instances: [] }
  Object.assign(window.cclinkStudio, {
    colab: { request: async () => ({ ok: true, snapshot: state }), onChanged: () => () => {} },
  })
  await render(<ColabBadge />)
  expect(container.querySelector('.colab-badge')?.textContent).toContain('计费待核实')
})

describe('Modal GPU short jobs', () => {
  const job: ModalJob = {
    id: 'studio-' + 'a'.repeat(24),
    action: 'run',
    profile: 'mine',
    workspaceId: '/repo',
    gpu: 'T4',
    minutes: 5,
    script: 'gpu.py',
    output: 'results',
    status: 'running',
    released: false,
    fetched: false,
    cacheReady: false,
    startedAt: 100,
    files: [],
    logs: 'log line',
  }
  const current: ModalSnapshot = {
    config: { guardrail: { maxMinutes: 15, defaultBudgetUsd: 1, spendLimitConfirmed: false } },
    cliInstalled: true,
    cliVersion: '1.7.1',
    shared: false,
    profile: 'mine',
    profiles: ['mine', 'team'],
    account: 'personal',
    accountRevision: 'a'.repeat(24),
    environment: 'main',
    ready: true,
    jobs: [],
  }
  const request = vi.fn<(input: ModalRequest) => Promise<ModalResponse>>()
  const dialog = { showMessageBox: vi.fn(), showOpenDialog: vi.fn() }
  let changed: () => void
  const show = () =>
    render(
      <>
        <HostsSidebar />
        <HostOverview />
        <ModalBadge />
        <HostAgentBanner />
      </>,
    )
  beforeEach(() => {
    localStorage.clear()
    selectModalTarget()
    request.mockReset().mockResolvedValue({ ok: true, snapshot: current })
    dialog.showMessageBox.mockReset()
    dialog.showOpenDialog.mockReset()
    Object.assign(window.cclinkStudio, {
      dialog,
      modalCompute: {
        request,
        onChanged: (fn: () => void) => {
          changed = fn
          return () => {}
        },
      },
    })
    useHostsStore.setState({
      snapshot: { ...snapshot(host), modal: true, colab: true },
      selectedId: MODAL_HOST,
    })
    useFixedSpacesStore.setState({
      spaces: {
        version: 1,
        company: null,
        personal: null,
        legacyDefaultPath: '',
        hosts: { workspacePath: '/hosts', projectId: 'h' },
      },
    })
    useOpenProjectsStore.setState({
      openWorkspaceRefs: [
        localWorkspaceRef('/repo'),
        localWorkspaceRef('/hosts'),
        remoteWorkspaceRef({ endpointId: 'server', workspaceId: 'w', path: '/remote' }),
      ],
      recentWorkspaceRefs: [localWorkspaceRef('/closed')],
    })
  })
  afterEach(async () => {
    await render(<></>)
    selectModalTarget()
    useOpenProjectsStore.setState(useOpenProjectsStore.getInitialState())
    useFixedSpacesStore.setState(useFixedSpacesStore.getInitialState())
  })

  it('shares the cloud list, scopes the quote to an open local project and submits only explicit files', async () => {
    await show()
    await click(button('云算力'))
    expect(container.textContent).toContain('Google Colab GPU')
    expect(container.textContent).toContain('Modal GPU')
    expect(button('＋ 开长驻 GPU & SSH')).toBeUndefined()
    expect(request).toHaveBeenCalledWith({ action: 'refresh', profile: undefined })
    expect(container.textContent).not.toContain('目标本地项目')
    await click(button('＋ 新建任务'))
    expect(field('目标本地项目').textContent).toContain('/repo')
    expect(field('目标本地项目').textContent).not.toMatch(/\/hosts|\/closed|\/remote/)
    expect(document.body.textContent).toContain('$0.1350')
    expect(field('GPU 型号').textContent).toContain('$0.54/小时')
    expect(field('GPU 型号').textContent).toContain('$0.7416/小时')
    expect(field('GPU 型号').textContent).toContain('$2.6892/小时')
    expect(field('本次 GPU 预算').value).toBe('1')
    dialog.showOpenDialog
      .mockResolvedValueOnce({ filePaths: ['/other/x.py'] })
      .mockResolvedValueOnce({ filePaths: ['/repo/scripts/run.py'] })
      .mockResolvedValueOnce({ filePaths: ['/repo/input.csv', '/repo/input.csv'] })
    await click(button('选择脚本'))
    expect(field('Python 脚本').value).toBe('')
    await click(button('选择脚本'))
    await click(button('添加文件'))
    expect(document.querySelector('.modal-task pre')?.textContent).toBe('scripts/run.py\ninput.csv')
    await type(field('最长运行分钟'), '61')
    expect(button('确认并提交任务').disabled).toBe(true)
    await type(field('最长运行分钟'), '5')
    await type(field('GPU 型号'), 'L4')
    expect(document.body.textContent).toContain('$0.0618')
    await type(field('本次 GPU 预算'), '0.04')
    expect(button('确认并提交任务').disabled).toBe(true)
    await type(field('本次 GPU 预算'), '0.10')
    await type(field('结果目录'), '../escape')
    expect(button('确认并提交任务').disabled).toBe(true)
    await type(field('结果目录'), 'output/new')
    expect(request.mock.calls.filter(([input]) => input.action === 'run')).toHaveLength(0)
    await click(button('确认并提交任务'))
    expect(request).toHaveBeenLastCalledWith({
      action: 'run',
      expectedGuardrail: current.config.guardrail,
      accountRevision: current.accountRevision,
      profile: 'mine',
      workspaceId: '/repo',
      script: 'scripts/run.py',
      uploads: ['input.csv'],
      output: 'output/new',
      minutes: 5,
      gpu: 'L4',
      keepCache: false,
      budgetUsd: 0.1,
    })
    expect(document.querySelector('.modal-task')).toBeNull()
  })

  it('discards late reads from a different project or CLI profile, including onChanged', async () => {
    useOpenProjectsStore.setState({
      openWorkspaceRefs: [localWorkspaceRef('/repo'), localWorkspaceRef('/b')],
    })
    await show()
    expect(request).toHaveBeenCalledWith({ action: 'refresh', profile: undefined })
    let late!: (result: ModalResponse) => void
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          late = resolve
        }),
    )
    await act(async () => changed())
    expect(request).toHaveBeenLastCalledWith({
      action: 'snapshot',
      profile: 'mine',
    })
    const team = { ...current, account: 'team-space', profile: 'team' }
    request.mockResolvedValue({ ok: true, snapshot: team })
    await type(field('计费工作区'), 'team')
    await act(async () => late({ ok: true, snapshot: { ...current, jobs: [job] } }))
    expect(container.textContent).toContain('team-space')
    expect(container.textContent).not.toContain('gpu.py')
    await act(async () => changed())
    expect(request).toHaveBeenLastCalledWith({
      action: 'snapshot',
      profile: 'team',
    })
  })

  it('retains a rejected draft, prevents duplicate submissions on missing receipt and restores by id', async () => {
    await show()
    await click(button('＋ 新建任务'))
    await type(field('Python 脚本'), 'gpu.py')
    request.mockResolvedValueOnce({ ok: false, error: '请先核对付款方式', snapshot: current })
    await click(button('确认并提交任务'))
    expect(document.body.textContent).toContain('请先核对付款方式')
    expect(field('Python 脚本').value).toBe('gpu.py')
    request.mockResolvedValueOnce({
      ok: false,
      error: '云端回执丢失',
      snapshot: {
        ...current,
        jobs: [{ ...job, output: field('结果目录').value, status: 'unknown' }],
      },
    })
    await click(button('确认并提交任务'))
    expect(button('确认并提交任务').disabled).toBe(true)
    await click(button('取消'))
    expect(container.textContent).toContain('释放待核实')
    await render(<ModalBadge />)
    request.mockResolvedValue({ ok: true, snapshot: { ...current, jobs: [job] } })
    await show()
    expect(container.textContent).toContain(job.id)
    expect(container.textContent).toContain('log line')
    expect(request.mock.calls.filter(([input]) => input.action === 'run')).toHaveLength(2)
    await click(button('停止并释放 GPU'))
    expect(request).toHaveBeenLastCalledWith({
      action: 'stop',
      accountRevision: current.accountRevision,
      profile: 'mine',
      id: job.id,
    })
    expect(container.textContent).not.toContain('GPU 已释放')
  })

  it('keeps closed projects visible and filters only the table, never the metrics, volumes or badge', async () => {
    useOpenProjectsStore.setState({ openWorkspaceRefs: [] })
    const done: ModalJob = {
      ...job,
      id: 'studio-' + 'b'.repeat(24),
      workspaceId: '/closed',
      script: 'done.py',
      status: 'succeeded',
      released: true,
    }
    request.mockResolvedValue({ ok: true, snapshot: { ...current, jobs: [job, done] } })
    await show()
    expect(request).toHaveBeenCalledWith({ action: 'refresh', profile: undefined })
    expect(container.textContent).toContain('mine · 1 活跃 · 1 待取回')
    expect(container.textContent).toContain('未打开')
    expect(button('停止并释放 GPU').disabled).toBe(false)
    await click(button('停止并释放 GPU'))
    expect(request).toHaveBeenLastCalledWith({
      action: 'stop',
      id: job.id,
      profile: 'mine',
      accountRevision: current.accountRevision,
    })
    await type(document.querySelector('select[aria-label="按所属项目筛选"]')!, '/closed')
    expect(document.querySelector('table')?.textContent).not.toContain('gpu.py')
    expect(container.textContent).toContain('gpu.py')
    expect(document.querySelector('.colab-badge')?.textContent).toContain('1 活跃 · 1 待取回')
    expect(button('打开原项目后取回').disabled).toBe(true)
    expect(button('再次运行').disabled).toBe(true)
    expect(container.textContent).toContain('不会重跑 GPU')
    await click(button('＋ 新建任务'))
    expect(button('确认并提交任务').disabled).toBe(true)
    expect(field('目标本地项目').value).toBe('')
    expect(request.mock.calls.map(([input]) => input.action)).toEqual([
      'refresh',
      'snapshot',
      'stop',
    ])
  })

  it('remembers the last submitted project and clears foreign files and caches on project switch', async () => {
    useOpenProjectsStore.setState({
      openWorkspaceRefs: [localWorkspaceRef('/repo'), localWorkspaceRef('/other')],
    })
    request.mockResolvedValue({
      ok: true,
      snapshot: {
        ...current,
        jobs: [
          { ...job, status: 'stopped', released: true, cacheReady: true },
          {
            ...job,
            profile: 'team',
            id: 'studio-' + 'b'.repeat(24),
            script: 'foreign.py',
            status: 'stopped',
            released: true,
            cacheReady: true,
          },
        ],
      },
    })
    await show()
    await click(button('＋ 新建任务'))
    expect(field('目标本地项目').value).toBe('')
    await type(field('目标本地项目'), '/repo')
    await type(field('Python 脚本'), 'train.py')
    expect(field('挂载持久化卷').textContent).not.toContain('foreign.py')
    await type(field('结果目录'), 'repo/output')
    await type(field('挂载持久化卷'), job.id)
    await type(field('目标本地项目'), '/other')
    expect(field('结果目录').value).not.toBe('repo/output')
    expect(field('挂载持久化卷').textContent).not.toContain('gpu.py')
    expect(field('Python 脚本').value).toBe('')
    await type(field('Python 脚本'), 'other.py')
    await click(button('确认并提交任务'))
    expect(restoreModalTarget()).toEqual({ workspaceId: '/other' })
    await click(button('＋ 新建任务'))
    expect(field('目标本地项目').value).toBe('/other')
  })

  it('guides CLI setup and verifies a default without a project, then edits shared guardrails', async () => {
    useOpenProjectsStore.setState({ openWorkspaceRefs: [] })
    const missing = {
      ...current,
      profile: undefined,
      profiles: [],
      ready: false,
      cliInstalled: false,
      diagnostic: 'CLI 不可用',
    }
    request.mockResolvedValueOnce({ ok: false, error: 'CLI 不可用', snapshot: missing })
    await show()
    expect(container.textContent).toContain('uv tool install modal==1.7.1')
    expect(container.textContent).toContain('未检测到 Modal CLI')
    expect(container.textContent).toContain('余额以平台账单为准')
    const copy = vi.spyOn(clipboard, 'copyTextToClipboard').mockResolvedValue()
    const launch = vi.spyOn(terminals, 'openHostTerminal').mockResolvedValue()
    await click(button('复制命令'))
    expect(copy).toHaveBeenCalledWith('uv tool install modal==1.7.1')
    await click(button('打开本机终端'))
    expect(launch).toHaveBeenCalledWith('local', '本机')
    await click(button('手动指定 CLI 路径…'))
    await type(field('自定义 modal'), '/opt/bin/modal')
    request.mockResolvedValueOnce({
      ok: false,
      error: '请选择',
      snapshot: { ...current, profile: undefined, ready: false },
    })
    await click(button('保存路径并检测'))
    expect(request).toHaveBeenLastCalledWith({ action: 'setCli', cliPath: '/opt/bin/modal' })
    expect(container.textContent).toContain('modal token new --profile')
    expect(container.textContent).toContain('待登录或选择默认工作区')
    request.mockResolvedValueOnce({ ok: true, snapshot: { ...current, shared: true } })
    await click(button('设为默认并验证'))
    expect(request).toHaveBeenLastCalledWith({ action: 'setDefault', profile: 'mine' })
    expect(container.textContent).toContain('共享工作区成员可能访问')
    await click(button('调整护栏'))
    for (const value of ['0', '-1', '1.1', 'NaN', '1e309', '61']) {
      await type(field('默认最长运行时间'), value)
      expect(button('保存设置').disabled).toBe(true)
    }
    expect(button('保存设置').disabled).toBe(true)
    await type(field('默认最长运行时间'), '9')
    for (const value of ['', '0', '-1', '0.049', 'NaN', '1e309', '101']) {
      await type(field('默认单次 GPU'), value)
      expect(button('保存设置').disabled).toBe(true)
    }
    await type(field('默认单次 GPU'), '0.2')
    await click(field('我已在 Modal'))
    const guardrail = { maxMinutes: 9, defaultBudgetUsd: 0.2, spendLimitConfirmed: true }
    request.mockResolvedValueOnce({ ok: true, snapshot: { ...current, config: { guardrail } } })
    await click(button('保存设置'))
    expect(request).toHaveBeenLastCalledWith({
      action: 'setGuardrail',
      profile: 'mine',
      accountRevision: current.accountRevision,
      guardrail,
    })
    await click(button('＋ 新建任务'))
    expect(field('最长运行分钟').value).toBe('9')
    expect(field('本次 GPU 预算').value).toBe('0.2')
  })

  it('does not treat a CLI error as a verified profile and protects a draft after account changes', async () => {
    request.mockResolvedValueOnce({
      ok: false,
      error: 'CLI 不可用',
      snapshot: {
        ...current,
        cliInstalled: false,
        diagnostic: 'CLI 不可用',
        ready: false,
        profiles: [],
        jobs: [],
      },
    })
    await show()
    expect(container.textContent).toContain('CLI 不可用')
    expect(button('＋ 新建任务').disabled).toBe(true)
    await click(button('重新检测'))
    await click(button('＋ 新建任务'))
    await type(field('Python 脚本'), 'gpu.py')
    request.mockResolvedValueOnce({
      ok: true,
      snapshot: { ...current, accountRevision: 'b'.repeat(24) },
    })
    await act(async () => changed())
    expect(button('确认并提交任务').disabled).toBe(true)
    request.mockResolvedValueOnce({ ok: true, snapshot: { ...current, account: 'different' } })
    await act(async () => changed())
    expect(button('确认并提交任务').disabled).toBe(true)
    expect(document.body.textContent).toContain('计费工作区或环境已变化')
  })

  it('keeps release unverified on IPC failure and accepts the final action after an intermediate notification', async () => {
    request.mockResolvedValue({ ok: true, snapshot: { ...current, jobs: [job] } })
    await show()
    request.mockRejectedValueOnce(Error('断线'))
    await act(async () => changed())
    expect(container.textContent).toContain('释放待核实')
    expect(button('停止并释放 GPU').disabled).toBe(true)
    let done!: (value: ModalResponse) => void
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = resolve
        }),
    )
    await click(button('重新检测'))
    await act(async () => changed())
    await act(async () =>
      done({
        ok: true,
        snapshot: { ...current, jobs: [{ ...job, released: true, status: 'stopped' }] },
      }),
    )
    expect(container.textContent).toContain('GPU 已释放')
    expect(button('停止并释放 GPU')).toBeUndefined()
  })

  it('does not overwrite a newer main-process tick with an older action reply', async () => {
    request.mockResolvedValue({ ok: true, snapshot: { ...current, sequence: 1, jobs: [job] } })
    await show()
    let reply!: (result: ModalResponse) => void
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = resolve
        }),
    )
    await click(button('重新检测'))
    request.mockResolvedValueOnce({
      ok: true,
      snapshot: {
        ...current,
        sequence: 3,
        jobs: [{ ...job, status: 'succeeded', released: true, logs: 'newer log' }],
      },
    })
    await act(async () => changed())
    await act(async () =>
      reply({
        ok: false,
        error: 'old',
        snapshot: {
          ...current,
          sequence: 2,
          ready: false,
          diagnostic: 'old diagnostic',
          jobs: [job],
        },
      }),
    )
    expect(container.textContent).toContain('newer log')
    expect(container.textContent).not.toContain('old diagnostic')
    expect(document.querySelector('.colab-badge')?.textContent).toContain('0 活跃 · 1 待取回')
  })

  it('keeps the verified default after recovering from a failed profile switch and reopening the tab', async () => {
    await show()
    request.mockResolvedValueOnce({
      ok: false,
      error: 'unavailable',
      snapshot: { ...current, ready: false, profile: 'team' },
    })
    await type(field('计费工作区'), 'team')
    let reply!: (result: ModalResponse) => void
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = resolve
        }),
    )
    await click(button('设为默认并验证'))
    await act(async () => changed())
    expect(request).toHaveBeenLastCalledWith({ action: 'snapshot', profile: 'mine' })
    await act(async () => reply({ ok: true, snapshot: current }))
    await render(<></>)
    await show()
    expect(request).toHaveBeenLastCalledWith({ action: 'refresh', profile: 'mine' })
  })

  it('distinguishes the stop request from a confirmed release and never retries run', async () => {
    request.mockResolvedValue({ ok: true, snapshot: { ...current, jobs: [job] } })
    await show()
    let done!: (value: ModalResponse) => void
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = resolve
        }),
    )
    await click(button('停止并释放 GPU'))
    expect(container.textContent).toContain('等待云端释放回执')
    expect(container.textContent).not.toContain('GPU 已释放')
    await act(async () =>
      done({
        ok: true,
        snapshot: { ...current, jobs: [{ ...job, status: 'stopped', released: true }] },
      }),
    )
    expect(container.textContent).toContain('GPU 已释放')
    expect(container.textContent).not.toContain('等待云端释放回执')
    expect(request.mock.calls.map(([input]) => input.action)).toEqual([
      'refresh',
      'snapshot',
      'stop',
    ])
  })

  it('retries fetch independently and removes a cleaned volume after verification', async () => {
    const done: ModalJob = { ...job, status: 'succeeded', released: true, error: '下载失败' }
    request.mockResolvedValue({ ok: true, snapshot: { ...current, jobs: [done] } })
    await show()
    expect(button('清理卷').disabled).toBe(true)
    request.mockResolvedValue({
      ok: true,
      snapshot: {
        ...current,
        jobs: [{ ...done, error: undefined, cleaned: true, fetched: true, files: ['result.txt'] }],
      },
    })
    await click(button('重试取回'))
    expect(request).toHaveBeenLastCalledWith({
      action: 'fetch',
      accountRevision: current.accountRevision,
      profile: 'mine',
      id: job.id,
    })
    expect(container.textContent).toContain('校验通过')
    expect(container.textContent).toContain('result.txt')
    expect(button('清理卷')).toBeUndefined()
    expect(request.mock.calls.some(([input]) => input.action === 'run')).toBe(false)
  })

  it.each(['failed', 'stopped'] as const)(
    'offers confirmed cleanup for a released %s job and locks referenced caches',
    async (status) => {
      const previous = { ...job, status, released: true, cacheReady: true, keepCache: true }
      request.mockResolvedValue({
        ok: true,
        snapshot: {
          ...current,
          jobs: [previous, { ...job, id: 'studio-' + 'b'.repeat(24), cache: previous.id }],
        },
      })
      await show()
      expect(button('清理卷').disabled).toBe(true)
      request.mockResolvedValue({ ok: true, snapshot: { ...current, jobs: [previous] } })
      await act(async () => changed())
      await click(button('复用缓存重跑'))
      expect(field('挂载持久化卷').value).toBe(previous.id)
      await click(button('取消'))
      await act(async () => useOpenProjectsStore.setState({ openWorkspaceRefs: [] }))
      expect(button('复用至新任务').disabled).toBe(true)
      dialog.showMessageBox
        .mockResolvedValueOnce({ response: 1 })
        .mockResolvedValueOnce({ response: 0 })
      await click(button('清理卷'))
      expect(request.mock.calls.some(([input]) => input.action === 'clean')).toBe(false)
      await click(button('清理卷'))
      expect(request).toHaveBeenLastCalledWith({
        action: 'clean',
        accountRevision: current.accountRevision,
        profile: 'mine',
        id: job.id,
      })
    },
  )
})
