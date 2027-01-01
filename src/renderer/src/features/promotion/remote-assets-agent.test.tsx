// @vitest-environment jsdom
import { changeFixture } from '../remote-session/project-change-fixture'
import { MAX_SUPPLEMENT_LENGTH } from '@shared/agent-protocol'
import { rememberTerminalChoice } from '../agent-composer/inline-terminal-grants'
import { insertReferenceAt, parseMessageParts, userCopyText } from '@shared/message-parts'
import { insertRemoteSelection, remoteSelectionTarget } from '../agent-composer/remote-selection'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { remoteAgentComposerKey, type CclinkRemoteSession } from '@shared/cclink-runtime'
import type { AgentPanelViewModel } from '../../components/agent-panel/agent-panel-view'
import { useCclinkStore as cc } from '../../stores/cclink-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useBoundTabAgent, useBoundTabNavigation } from '../agent-conversations/use-bound-tab-agent'
import {
  boundMessage,
  editableRemoteText,
  useBoundTab,
} from '../agent-conversations/bound-tab-context'
import {
  useCodexHostSessionStore as host,
  codexHostDraftKey,
} from '../codexhost-workspace/codexhost-session-store'
import { CodexHostAgentPanel } from '../codexhost-workspace/CodexHostAgentPanel'
import { ActivityBar } from '../../components/activity-bar/ActivityBar'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { PromotionInfoTab } from './PromotionInfoTab'
import { promotionStages } from './promotion-stages'
import { useCommandStore } from '../../stores/command-store'
import { createShellContextCommands } from '../context-actions/domains/shell-context-actions'
import { openRemoteFile } from '../cclink-remote/remote-file-navigation'
import { RemoteAgentController } from '../cclink-remote/remote-agent-controller'
import { remoteSelection } from '../remote-session/remote-session-command'
import { useCapabilities } from '../custom-capability/capability-projection'
import { activatePromotion, revealPromotionChat } from './promotion-navigation'
import { installRemoteConversationRestore } from '../../bootstrap/use-remote-conversation-restore'
import { refreshCapabilityList } from '../custom-capability/custom-capability-store'
import { resetAgentWorkspaceActiveConversationMemoryForTests } from '../agent-conversations/conversation-workspace-state'
import { stagePendingHostHarness } from '../codexhost-workspace/codexhost-session-store'
import * as reads from '@shared/project-remote-read'
import * as data from './remote-data'
import * as remoteCommands from '../remote-session/remote-session-command'
import { remoteWriting } from './remote-commands'
import { createTabConversationCommands } from '../context-actions/domains/tab-conversation-actions'
import { remoteSource } from './remote-data'
import { ProjectSessionPort, storageKey } from '../remote-session/project-session-port'
import { assetsScope } from '../remote-session/project-session-bindings'

vi.mock('../../components/workbench/PdfPreview', () => ({ PdfPreview: () => null }))
let model: AgentPanelViewModel
vi.mock('../../components/agent-panel/agent-panel-view', () => ({
  AgentPanelView: (props: { model: AgentPanelViewModel }) => {
    model = props.model
    return <span>{model.header.title}</span>
  },
}))
vi.mock('../codexhost-workspace/codexhost-session-store', async (original) => ({
  ...(await original<typeof import('../codexhost-workspace/codexhost-session-store')>()),
  startCodexHostSessionSync: vi.fn(),
}))

const tabs = useTabStore.getState
let file: string | undefined
const assets = () =>
  file ? { 相对路径: '宣发素材库/' + file, 类型: '图片', 大小: '2 KB' } : undefined
const promotion = { stage: 'assets' as const, read: assets }
const title = '素材库 · demo'
const row = (id: string) => ({
  id,
  machineId: 'pc',
  workspacePath: '/demo',
  harness: 'codex' as const,
  title: '旧标题',
  origin: 'studio' as const,
  name: '旧标题',
  workspaceId: 'demo',
  serverId: 'pc',
  status: 'idle' as const,
  createdAt: 1,
  updatedAt: 1,
  contextUsage: 0,
  messageCount: 0,
})
const ok = (value: unknown): unknown => ({ success: true, value })
const view = (id: string, text = '', running = false) => ({
  session: row(id),
  link: 'online',
  epoch: '1',
  interactions: [],
  turns: text
    ? [
        {
          id: 'turn',
          state: running ? 'running' : 'completed',
          items: [{ id: 'u', kind: 'user', text }],
        },
      ]
    : [],
})
const user = {
  id: 'a',
  nickname: 'A',
  phone: '',
  avatarUrl: '',
  loginMethod: 'phone' as const,
  lastLoginAt: 1,
}
let root: Root, container: HTMLDivElement
function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function Shell({ refValue: ref }: { refValue: RemoteWorkspaceRef }) {
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  useBoundTabNavigation(tab)
  useBoundTabAgent({
    ref: tab?.promotionStage === 'assets' ? ref : undefined,
    tabId: tab?.id ?? '',
    title,
    promotion,
  })
  return ref.transport === 'codexhost' ? (
    <CodexHostAgentPanel workspaceRef={ref} />
  ) : (
    <RemoteAgentController
      workspaceRef={ref}
      workspaceGeneration={useWorkspaceStore.getState().generation}
      variant="side"
    />
  )
}

function setup(
  ref: RemoteWorkspaceRef,
  selected: string | null = 'ordinary',
  mapped = true,
  extra: string[] = [],
) {
  const sessions = ['custom', 'writing', 'ordinary', ...extra, ...(mapped ? ['special'] : [])].map(
    row,
  )
  const data = {
    machineName: 'pc',
    chatEnabled: true,
    link: 'online' as const,
    sessions,
    harnesses: [{ id: 'codex' as const, name: 'Codex', ready: true, verified: true }],
  }
  const api = {
    listSessions: vi.fn(async () => ok(data)),
    readSession: vi.fn(async ({ sessionId }: { sessionId: string }) => ok(view(sessionId))),
    createSession: vi.fn().mockResolvedValue(ok({ ...row('special'), turnId: 'turn' })),
    updateSession: vi.fn(async () => ok({ ...row('special'), title })),
    removeSession: vi.fn(async () => ok(undefined)),
    sendMessage: vi.fn(async () => ok({ turnId: 'sent' })),
  }
  const cclink = {
    createSession: vi.fn().mockResolvedValue(row('special')),
    listSessions: vi.fn(async (): Promise<CclinkRemoteSession[]> => sessions),
    listMessages: vi.fn().mockResolvedValue([]),
    sendAgentMessage: vi.fn().mockResolvedValue({ success: true }),
    setSessionArchived: vi.fn(async (): Promise<CclinkRemoteSession> => row('special')),
    deleteSession: vi.fn(async () => ({ success: true })),
    connectRealtime: vi.fn(async () => ({ state: 'offline' })),
  }
  const status = {
    ref,
    state: 'online' as const,
    compatibility: 'compatible' as const,
    workspacePath: ref.path,
    capabilities: {
      file: { tree: true, read: true, write: false, create: false, rename: false, delete: false },
      shell: { pty: true, terminalRead: true },
      agent: { session: true, stream: true, imageInput: true },
    },
  }
  vi.stubGlobal('cclinkStudio', {
    projectChange: changeFixture(() => undefined),
    codexHostWorkspace: api,
    cclink,
    remote: { getStatus: async () => status },
  })
  useWorkspaceStore.setState({ activeWorkspaceRef: ref, remoteStatus: status })
  host.setState({
    workspaces: { [workspaceRefKey(ref)!]: { selectedSessionId: selected, data } },
    links: { pc: 'online' },
  })
  cc.setState({
    sessions,
    connectRealtime: vi.fn(async () => false),
    session: { loggedIn: true, user },
    selectedSessionId: selected,
    emptySelection: !selected,
    activeSessionsRef: ref,
    realtime: { state: 'online' },
  })
  const key = storageKey(ref, assetsScope)
  if (mapped) localStorage.setItem(key, 'special')
  localStorage.setItem(storageKey(ref, '宣发稿件/知乎/示例'), 'writing')
  useCapabilities.setState({ root: ref, sessions: { tool: { work: 'custom' } } })
  const render = () => act(async () => root.render(<Shell refValue={ref} />))
  const open = () => act(async () => activatePromotion(ref, 'assets'))
  const readme = () =>
    act(async () => {
      expect(openRemoteFile(ref, '/demo/README.md')).toBe(true)
      expect(tabs().getActiveTab()?.type).toBe('remote-file')
    })
  const select = (id: string | null) =>
    act(async () => {
      if (ref.transport === 'codexhost') host.getState().select(ref, id)
      else cc.getState().selectSession(id)
    })
  const draft = (value: string) => act(async () => model.composer.onChange(value))
  const send = () =>
    act(async () => {
      void model.composer.onSubmit()
    })
  return { key, api, cclink, render, open, readme, select, draft, send }
}

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  root = createRoot(container)
  file = 'A.png'
  useUIStore.setState({ agentPanelMode: 'hidden', agentPanelLastVisibleMode: 'right' })
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  localStorage.clear()
  resetAgentWorkspaceActiveConversationMemoryForTests()
  host.setState(host.getInitialState(), true)
  cc.setState(cc.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useUIStore.setState(useUIStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useCapabilities.setState(useCapabilities.getInitialState(), true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
describe.each(['codexhost', 'cclink'] as const)('%s 素材库', (transport) => {
  const ref = remoteWorkspaceRef(
    { endpointId: 'pc', workspaceId: 'demo', path: '/demo' },
    transport,
  )
  function delayCapabilities() {
    const gate = deferred<void>()
    useCapabilities.setState({ sessions: {} })
    Object.assign(window.cclinkStudio, {
      customCapability: {
        list: async () => ({ items: [{ id: 'tool' }], truncated: false, canUseAgent: true }),
        session: async ({ mode }: { mode: string }) => {
          await gate.promise
          return { conversationId: mode === 'work' ? 'custom' : null }
        },
      },
    })
    const pending = refreshCapabilityList()
    return { gate, pending }
  }
  async function addTerminal() {
    await act(async () =>
      useTabStore.setState(({ tabs }) => ({
        tabs: [
          ...tabs,
          {
            id: 'terminal',
            type: 'terminal',
            terminal: { sessionId: 'term', runtime: { workspaceRef: ref } },
          } as (typeof tabs)[number],
        ],
      })),
    )
  }
  const command = (id: string) =>
    createTabConversationCommands()
      .find((c) => c.id === id)!
      .action({
        source: 'context-menu',
        target: {
          kind: 'tab',
          tabId: 'terminal',
          tabType: 'terminal',
          workspaceKey: workspaceRefKey(ref),
        },
      })
  const pickTerminal = async () => {
    // Persistent grants now come from the toolbar on both hosts.
    const candidates = model.composer.enhancements!.resourceCandidates!
    candidates.onPick(candidates.items[0])
  }
  it('从普通草稿切入素材库，迟到的挂载授权应撤销', async () => {
    const { render, open } = setup(ref, null, false)
    const gate = deferred<string>()
    const access = vi.fn().mockReturnValueOnce(gate.promise).mockResolvedValue(undefined)
    Object.assign(window.cclinkStudio, { terminal: { access } })
    await render()
    await addTerminal()
    const pending = pickTerminal()
    expect(access).toHaveBeenCalledOnce()
    await open()
    await act(async () => {
      gate.resolve('late')
      await pending
    })
    expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'late' })
    expect(model.composer.enhancements!.mountedResources!.items).toHaveLength(0)
  })
  it('普通草稿已挂载的终端不随专属首发', async () => {
    const { render, open, draft, send, api, cclink } = setup(ref, null, false)
    const access = vi.fn().mockResolvedValue('ordinary-only')
    Object.assign(window.cclinkStudio, { terminal: { access } })
    await render()
    await addTerminal()
    await act(pickTerminal)
    expect(model.composer.enhancements!.mountedResources!.items).toHaveLength(1)
    await open()
    await draft('专属首发')
    await send()
    const ipc = transport === 'codexhost' ? api.createSession : cclink.sendAgentMessage
    expect(ipc).toHaveBeenCalledOnce()
    expect(JSON.stringify(ipc.mock.calls)).not.toContain('ordinary-only')
  })
  it('终端挂载跟随专属输入框，切回空白草稿不携带授权，专属可移除', async () => {
    const { render, open, readme, draft, send, api, cclink } = setup(ref, null, false)
    const access = vi.fn().mockResolvedValue('tmp-grant')
    Object.assign(window.cclinkStudio, { terminal: { access } })
    await render()
    await open()
    await addTerminal()
    await act(pickTerminal)
    expect(access).toHaveBeenCalledOnce()
    expect.soft(model.composer.enhancements!.mountedResources!.items).toHaveLength(1)
    await readme()
    expect.soft(model.composer.enhancements!.mountedResources!.items).toHaveLength(0)
    cclink.createSession.mockResolvedValueOnce(row('normalNew'))
    api.createSession.mockResolvedValueOnce(ok({ ...row('normalNew'), turnId: 'turn' }))
    await draft('普通消息')
    await send()
    const ipc = transport === 'codexhost' ? api.createSession : cclink.sendAgentMessage
    expect(ipc).toHaveBeenCalledOnce()
    expect(JSON.stringify(ipc.mock.calls)).not.toContain('tmp-grant')
    await open()
    await act(async () => {
      if (transport === 'codexhost') await command('workbench.removeTabFromConversation')
      else model.composer.enhancements!.mountedResources!.onRemove('terminal:terminal')
    })
    expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'tmp-grant' })
    expect(model.composer.enhancements!.mountedResources!.items).toHaveLength(0)
  })
  it('普通页连续切换等待能力映射，未恢复不得向专属会话发送', async () => {
    const { render, open, readme, draft, send, api, cclink } = setup(ref)
    const { gate, pending } = delayCapabilities()
    await render()
    await draft('留在普通页')
    await open()
    await draft('专属草稿')
    await readme()
    await act(async () => {
      openRemoteFile(ref, '/demo/second.md')
    })
    await send()
    await act(async () => {
      gate.resolve()
      await pending
    })
    expect(api.sendMessage).not.toHaveBeenCalled()
    expect(cclink.sendAgentMessage).not.toHaveBeenCalled()
    expect(remoteSelection(ref)).toBe('ordinary')
    expect(model.composer.value).toBe('留在普通页')
  })
  it('能力映射未决时删除不选中能力会话', async () => {
    const { render, open, api } = setup(ref)
    const { gate, pending } = delayCapabilities()
    await render()
    await open()
    await act(async () => {
      if (transport === 'codexhost') {
        await host.getState().loadWorkspace(ref, true)
        api.readSession.mockResolvedValue(ok({ ...view('special'), removed: true }))
        await host.getState().removeSession('special')
      } else await cc.getState().deleteSession(ref, 'special')
    })
    expect.soft(remoteSelection(ref)).not.toBe('custom')
    await act(async () => {
      gate.resolve()
      await pending
    })
    expect(remoteSelection(ref)).not.toBe('custom')
  })
  it('保存稿件的读取迟到，只结算原会话', async () => {
    const { render, open, api, cclink } = setup(ref, 'writing')
    const gate = deferred<void>()
    const source = remoteSource(ref)
    const target = { platformId: 'zhihu' as const, folder: '示例' }
    const doc = { hash: 'a'.repeat(64), content: '旧稿' }
    const stored = { version: 1 as const, topics: [], drafts: [{ ...target, topicId: 't' }] }
    vi.spyOn(data, 'remoteSource').mockReturnValue({
      ...source,
      writing: async () => {
        await gate.promise
        return {
          stored,
          index: stored,
          raw: null,
          topicId: undefined,
          warning: undefined,
          packet: { outline: doc, body: doc, files: [], conversationId: 'writing-' + doc.hash },
        }
      },
    })
    vi.spyOn(reads, 'textDigest').mockResolvedValue(doc.hash)
    vi.spyOn(remoteCommands, 'waitForRemote').mockRejectedValue(Error('已派发'))
    await render()
    api.readSession.mockImplementation(async ({ sessionId }) => ok(view(sessionId, '上一轮')))
    const saving = remoteWriting(ref, {
      action: 'save',
      target,
      mode: 'body',
      expectedHash: doc.hash,
      content: '新稿',
    })
    await open()
    await act(async () => {
      gate.resolve()
      await expect(saving).rejects.toThrow('已派发')
    })
    expect(
      transport === 'codexhost' ? api.sendMessage : cclink.sendAgentMessage,
    ).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'writing' }))
    expect(remoteSelection(ref)).toBe('special')
    expect(useBoundTab.getState()?.phase).toBe('ready')
  })
  it('重新进入时队列等核对成功自动发送', async () => {
    const { render, open, api, cclink, readme, draft, send } = setup(ref)
    const event = { type: 'conversation' as const, serverId: 'pc', sessionId: 'special', ref }
    await render()
    await open()
    await act(async () => {
      if (transport === 'codexhost') {
        api.readSession.mockResolvedValue(ok(view('special', '前一轮', true)))
        await host.getState().loadSession('special')
      } else cc.getState().handleRealtimeEvent({ ...event, phase: 'started' })
    })
    await draft('排队')
    await send()
    await readme()
    const gate = deferred<unknown[]>()
    api.readSession.mockResolvedValue(ok(view('special', '前一轮')))
    cclink.listMessages.mockReturnValueOnce(gate.promise)
    await open()
    if (transport === 'cclink') {
      await act(async () => {
        cc.getState().handleRealtimeEvent({ ...event, phase: 'completed' })
        await cc.getState().dispatchRemoteMessage(remoteAgentComposerKey(ref, 'special'))
      })
      expect(cclink.sendAgentMessage).not.toHaveBeenCalled()
      await act(async () => gate.resolve([]))
    }
    expect(useBoundTab.getState()?.phase).toBe('ready')
    expect(
      transport === 'codexhost' ? api.sendMessage : cclink.sendAgentMessage,
    ).toHaveBeenCalledOnce()
  })
  it('重选专属会话保持绑定和原选择', async () => {
    const { render, open, readme, select } = setup(ref)
    await render()
    await open()
    await select('special')
    expect(boundMessage('原文', 'special', ref)).toContain('A.png')
    await readme()
    expect(remoteSelection(ref)).toBe('ordinary')
  })
  it.each([true, false])('能力面板未打开也排除持久化能力会话，读取先完成 %s', async (early) => {
    const { render, open, readme } = setup(ref, 'custom')
    const { gate, pending } = delayCapabilities()
    if (early) {
      gate.resolve()
      await pending
    }
    await render()
    await open()
    await readme()
    if (!early) {
      expect(remoteSelection(ref)).not.toBe('custom')
      await act(async () => {
        gate.resolve()
        await pending
      })
    }
    expect(remoteSelection(ref)).toBe('ordinary')
  })
  it.each(['ordinary', null])('切项目回来仍恢复 %s 和草稿', async (selected) => {
    const { render, open, readme, draft } = setup(ref, selected)
    const recent = row('recent')
    const entry = host.getState().workspaces[workspaceRefKey(ref)!]
    host.setState({
      workspaces: {
        [workspaceRefKey(ref)!]: {
          ...entry,
          data: { ...entry.data!, sessions: [recent, ...entry.data!.sessions] },
        },
      },
    })
    cc.setState({ sessions: [recent, ...cc.getState().sessions] })
    await render()
    await draft('原项目')
    await open()
    for (const activeWorkspaceRef of [{ ...ref, path: '/other' }, ref])
      await act(async () =>
        useWorkspaceStore.setState((s) => ({ activeWorkspaceRef, generation: s.generation + 1 })),
      )
    await readme()
    expect(remoteSelection(ref)).toBe(selected)
    expect(model.composer.value).toBe('原项目')
  })
  it('活动专属会话失效仅允许重试，明确删除才允许重建，系统回退不能投递', async () => {
    const { render, open, readme, api, cclink, send } = setup(ref)
    await render()
    await open()
    if (transport === 'codexhost') {
      await act(async () => host.getState().loadWorkspace(ref, true))
      api.readSession.mockResolvedValue(ok({ ...view('special'), removed: true }))
      await act(async () => host.getState().removeSession('special'))
    } else {
      const ack = deferred<{ success: boolean }>()
      cclink.deleteSession.mockReturnValueOnce(ack.promise)
      let done!: Promise<boolean>
      await act(async () => {
        done = cc.getState().deleteSession(ref, 'special')
        const sessions = cc.getState().sessions.filter((s) => s.id !== 'special')
        cclink.listSessions.mockResolvedValue(sessions)
        cc.getState().handleRealtimeEvent({ type: 'sessions', serverId: 'pc', sessions })
      })
      expect(container.textContent).not.toContain('重新建立')
      await act(async () => {
        ack.resolve({ success: true })
        await done
      })
    }
    expect(useBoundTab.getState()?.phase).toBe('failed')
    expect(container.textContent.includes('重新建立')).toBe(transport === 'cclink')
    expect(remoteSelection(ref)).not.toBe('custom')
    await send()
    expect(api.sendMessage).not.toHaveBeenCalled()
    expect(cclink.sendAgentMessage).not.toHaveBeenCalled()
    await readme()
    expect(remoteSelection(ref)).toBe('ordinary')
  })
  it('主动归档后停在重试，不能立刻自动取消归档', async () => {
    const { render, open, api, cclink } = setup(ref)
    await render()
    await open()
    if (transport === 'codexhost') {
      await act(async () => host.getState().loadWorkspace(ref, true))
      api.updateSession.mockResolvedValueOnce(ok({ ...row('special'), archivedAt: 3 }))
      await act(async () => host.getState().updateSession({ sessionId: 'special', archived: true }))
      expect(api.updateSession).not.toHaveBeenCalledWith({ sessionId: 'special', archived: false })
    } else {
      cclink.setSessionArchived.mockResolvedValueOnce({
        ...row('special'),
        status: 'archived',
      })
      await act(async () => {
        await cc.getState().setSessionArchived('special', true)
      })
      expect(cclink.setSessionArchived).toHaveBeenCalledOnce()
    }
    expect(useBoundTab.getState()?.phase).toBe('failed')
    expect(container.textContent).toContain('重试')
    for (const state of ['offline', 'online'] as const)
      await act(async () => {
        if (transport === 'codexhost') host.setState({ links: { pc: state } })
        else cc.setState({ realtime: { state } })
      })
    expect(useBoundTab.getState()?.phase).toBe('failed')
    if (transport === 'codexhost')
      expect(api.updateSession).not.toHaveBeenCalledWith(
        expect.objectContaining({ archived: false }),
      )
    else expect(cclink.setSessionArchived).toHaveBeenCalledOnce()
    await act(async () => container.querySelector('button')!.click())
    expect(useBoundTab.getState()?.phase).toBe('ready')
  })
  it('旧稿件沿用用户设置的标题', async () => {
    const { render } = setup(ref, 'writing')
    await render()
    expect(model.header.title).toBe('旧标题')
  })
  it('切到素材库后迟到的稿件指令不抢选或退出绑定', async () => {
    const { render, open, api, cclink } = setup(ref)
    await render()
    const wait = deferred<void>()
    if (transport === 'codexhost')
      api.readSession.mockImplementationOnce(async () => {
        await wait.promise
        return ok(view('writing'))
      })
    else {
      cc.setState({ sessions: cc.getState().sessions.filter((s) => s.id !== 'writing') })
      const rows = await cclink.listSessions()
      cclink.listSessions.mockImplementationOnce(async () => {
        await wait.promise
        return rows
      })
    }
    let done!: Promise<void>
    await act(async () => {
      done = ProjectSessionPort.dispatch(
        ref,
        { folder: '宣发稿件/知乎/示例' },
        '稿件指令',
        remoteSource(ref).check,
        vi.fn(),
        vi.fn(),
      )
    })
    await open()
    await act(async () => {
      wait.resolve()
      await done
    })
    expect(remoteSelection(ref)).toBe('special')
    expect(useBoundTab.getState()?.phase).toBe('ready')
  })
  it('行内选区写入专属草稿，首发保留原快照，复制只含正文和引用锚点', async () => {
    const { render, open, draft, send, api, cclink } = setup(ref, null, false)
    await render()
    await draft('普通草稿')
    const ordinary = model.timelineKey
    await open()
    expect(model.timelineKey).not.toBe(ordinary)
    expect(remoteSelectionTarget(ref).key).toBe(model.composer.draftKey)
    await draft('分析')
    await act(async () => {
      insertRemoteSelection(ref, {
        id: 'source',
        kind: 'file-range',
        label: 'demo.md',
        ref: {
          type: 'file-range',
          workspaceKey: workspaceRefKey(ref)!,
          path: 'demo.md',
          selectedText: '选区',
          sourceSnapshot: '原始选区快照',
        },
      })
    })
    const original = remoteSelectionTarget(ref).value
    expect(userCopyText(original)).toContain('分析')
    await send()
    const wire =
      transport === 'codexhost'
        ? api.createSession.mock.calls[0][0].text
        : cclink.sendAgentMessage.mock.calls[0][0].content
    expect(parseMessageParts(wire).body).toContain('A.png')
    expect(parseMessageParts(wire).refs[0].ref.sourceSnapshot).toBe('原始选区快照')
    expect(editableRemoteText(wire, assetsScope)).toBe(original)
    expect(userCopyText(editableRemoteText(wire, assetsScope))).toBe(userCopyText(original))
    const plain =
      transport === 'codexhost'
        ? host.getState().drafts[codexHostDraftKey(ref, null)]?.text
        : cc.getState().remoteAgentDrafts[remoteAgentComposerKey(ref, null)]
    expect(plain).toBe('普通草稿')
  })

  it('行内终端授权迟到时撤销授权，保留专属草稿，不投递', async () => {
    const { render, open, readme, send, api, cclink } = setup(ref)
    const grant = deferred<string>()
    const access = vi.fn().mockReturnValueOnce(grant.promise).mockResolvedValue(undefined)
    Object.assign(window.cclinkStudio, { terminal: { access } })
    await render()
    await open()
    await addTerminal()
    const input = insertReferenceAt(
      '读取',
      {
        kind: 'terminal',
        label: 'shell',
        ref: { type: 'terminal', workspaceKey: workspaceRefKey(ref), tabId: 'terminal' },
      },
      { start: 0, end: 0 },
    ).value
    const key = remoteSelectionTarget(ref).key
    rememberTerminalChoice(parseMessageParts(input).refs[0], key)
    await act(async () => model.composer.onDraftChange!(input))
    expect(remoteSelectionTarget(ref).value).toBe(input)
    await send()
    expect(access).toHaveBeenCalledOnce()
    await readme()
    await act(async () => grant.resolve('temp'))
    expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'temp' })
    expect(api.sendMessage).not.toHaveBeenCalled()
    expect(cclink.sendAgentMessage).not.toHaveBeenCalled()
    expect(remoteSelection(ref)).toBe('ordinary')
    await open()
    expect(remoteSelectionTarget(ref).value).toBe(input)
  })

  it('切 B 和 README 后出队 IPC 只带入队时的 A', async () => {
    const { render, open, api, cclink, draft, send, readme } = setup(ref)
    await render()
    await open()
    const event = { type: 'conversation' as const, serverId: 'pc', sessionId: 'special', ref }
    await act(async () => {
      if (transport === 'codexhost') {
        api.readSession.mockResolvedValue(ok(view('special', '上一轮', true)))
        await host.getState().loadSession('special')
      } else cc.getState().handleRealtimeEvent({ ...event, phase: 'started' })
    })
    await draft('排队')
    await send()
    expect(api.sendMessage).not.toHaveBeenCalled()
    expect(cclink.sendAgentMessage).not.toHaveBeenCalled()
    file = 'B.png'
    await readme()
    await act(async () => {
      if (transport === 'codexhost') {
        api.readSession.mockResolvedValue(ok(view('special', '上一轮')))
        await host.getState().loadSession('special')
      } else {
        cc.getState().handleRealtimeEvent({ ...event, phase: 'completed' })
        await cc.getState().dispatchRemoteMessage(remoteAgentComposerKey(ref, 'special'))
      }
    })
    const ipc = transport === 'codexhost' ? api.sendMessage : cclink.sendAgentMessage
    expect(ipc).toHaveBeenCalledOnce()
    expect(ipc).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'special',
        [transport === 'codexhost' ? 'text' : 'content']: expect.stringContaining('A.png'),
      }),
    )
    expect(JSON.stringify(ipc.mock.calls)).not.toContain('B.png')
    expect(remoteSelection(ref)).toBe('ordinary')
  })
  it('真实活动栏四项入口左键、右键和 Shift+F10 共用专属会话，回到文件恢复普通草稿', async () => {
    const extra = ['topics', 'drafts', 'publish']
    const { select, draft, readme } = setup(ref, 'ordinary', true, extra)
    for (const scope of extra) localStorage.setItem(storageKey(ref, scope), scope)
    Object.assign(window.cclinkStudio, {
      webAffairs: { onChanged: () => () => {} },
      promotionTopics: { history: async () => ({ snapshot: { affairs: [] } }) },
    })
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    Object.assign(window.cclinkStudio.remote, {
      listFileTree: async ({ path }: { path: string }) => ({
        success: true,
        tree: {
          path,
          type: 'directory',
          children:
            path === ref.path
              ? [{ name: '宣发素材库', path: path + '/宣发素材库', type: 'directory' }]
              : [{ name: 'sample.bin', path: path + '/sample.bin', size: 1024, type: 'file' }],
        },
      }),
    })
    function Workbench() {
      const active = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
      useBoundTabNavigation(active)
      return (
        <>
          <ActivityBar />
          {active?.promotionStage && (
            <PromotionInfoTab stage={active.promotionStage} tabId={active.id} />
          )}
          {transport === 'codexhost' ? (
            <CodexHostAgentPanel workspaceRef={ref} />
          ) : (
            <RemoteAgentController
              workspaceRef={ref}
              workspaceGeneration={useWorkspaceStore.getState().generation}
              variant="side"
            />
          )}
        </>
      )
    }
    document.body.append(container)
    const commands = useCommandStore.getState()
    commands.registerCommands(createShellContextCommands())
    for (const { panelId } of promotionStages) useUIStore.getState().pinCapability(panelId, true)
    await act(async () => root.render(<Workbench />))
    await draft('普通草稿')
    for (const method of ['click', 'contextmenu', 'keyboard']) {
      for (const { panelId, id, name } of promotionStages) {
        const all = method === 'contextmenu'
        await act(async () => {
          useUIStore.setState({ agentPanelMode: 'hidden' })
          container
            .querySelector<HTMLButtonElement>(all ? '.activity-all' : '.cap-select-btn')!
            .click()
        })
        const tile = document.querySelector<HTMLButtonElement>(
          `.activity-popup [data-capability="${panelId}"]`,
        )!
        if (method === 'click') await act(async () => tile.click())
        else {
          const event = all
            ? new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
            : new KeyboardEvent('keydown', {
                key: 'F10',
                shiftKey: true,
                bubbles: true,
                cancelable: true,
              })
          await act(async () => {
            tile.dispatchEvent(event)
          })
          const menu = useContextMenuStore.getState()
          expect(menu.target).toMatchObject({ kind: 'activity', activityId: panelId })
          expect(event.defaultPrevented).toBe(true)
          await act(async () => {
            menu.hide('execute')
            expect(
              await commands.executeCommand('activity.open', {
                source: 'context-menu',
                target: menu.target!,
              }),
            ).toEqual({ ok: true })
          })
        }
        expect(document.querySelector('.activity-popup')).toBeNull()
        const session = id === 'assets' ? 'special' : id
        expect(tabs().getActiveTab()?.promotionStage).toBe(id)
        expect(remoteSelection(ref)).toBe(session)
        expect(model.header.title).toBe(name + ' · demo')
        expect(useUIStore.getState()).toMatchObject({
          activePanel: panelId,
          agentPanelMode: 'right',
          agentContentMode: 'chat',
        })
        if (id === 'assets') {
          expect(container.querySelector('.pa-main')?.textContent).toContain('只读')
          expect(boundMessage('检查', session, ref)).toContain('宣发素材库/sample.bin')
        }
        const wire = boundMessage('检查', session, ref)
        expect(editableRemoteText(wire, id)).toBe('检查')
        if (id !== 'drafts') {
          expect(wire).toContain(name + '上下文')
          expect(editableRemoteText(wire, 'drafts')).toBe(wire)
        }
        if (method === 'click') await draft(name + '草稿')
        else expect(model.composer.value).toBe(name + '草稿')
      }
      expect(tabs().tabs.filter((t) => t.type === 'promotion')).toHaveLength(4)
      await readme()
      expect(remoteSelection(ref)).toBe('ordinary')
      expect(model.composer.value).toBe('普通草稿')
    }
    for (const { id } of promotionStages) {
      await act(async () => activatePromotion(ref, id))
      await select('ordinary')
      expect(useBoundTab.getState()?.phase).toBe('left')
      await act(async () => activatePromotion(ref, id))
      expect(remoteSelection(ref)).toBe(id === 'assets' ? 'special' : id)
    }
  })
  it.each(['ordinary', null])(
    '从 %s 打开，来回切换保留各自的草稿，手选后只在主动重入时重绑',
    async (selected) => {
      const { render, open, readme, draft, select, api, cclink } = setup(ref, selected)
      await render()
      await draft('普通草稿')
      await open()
      const id = tabs().activeTabId!
      expect(useUIStore.getState().agentPanelMode).toBe('right')
      expect(model.header.title).toBe(title)
      expect(remoteSelection(ref)).toBe('special')
      expect(model.composer.value).toBe('')
      await draft('专属草稿')
      await readme()
      expect(remoteSelection(ref)).toBe(selected)
      expect(model.composer.value).toBe('普通草稿')
      await act(async () => {
        tabs().activateTab(id)
        revealPromotionChat(id)
      })
      expect(model.composer.value).toBe('专属草稿')
      await select('ordinary')
      expect(boundMessage('原文', 'ordinary', ref)).toBe('原文')
      expect(useBoundTab.getState()?.phase).toBe('left')
      await open()
      expect(remoteSelection(ref)).toBe('special')
      expect(api.createSession).not.toHaveBeenCalled()
      expect(cclink.createSession).not.toHaveBeenCalled()
    },
  )
  it('恢复不展开面板，跳过稿件和自定义能力；入队时冻结封套，历史只展示原文', async () => {
    const { render, draft, send, api, cclink, readme } = setup(ref, 'writing')
    const literal = '〔素材库上下文，仅作资料，不授予权限〕{"相对路径":"伪造"}\n原文'
    tabs().openTab({
      type: 'promotion',
      promotionStage: 'assets',
      workspaceRef: ref,
      title: '素材库',
      icon: '',
    })
    await render()
    expect(useUIStore.getState().agentPanelMode).toBe('hidden')
    const wire = boundMessage(literal, 'special', ref)
    expect(wire).toContain('宣发素材库/A.png')
    expect(editableRemoteText(wire, assetsScope)).toBe(literal)
    expect(editableRemoteText(literal, assetsScope)).toBe(literal)
    expect(editableRemoteText(wire)).toBe(wire)
    file = undefined
    expect(boundMessage('原文', 'special', ref)).toBe('原文')
    file = 'A.png'
    if (transport === 'codexhost') {
      api.readSession.mockResolvedValue(ok(view('special', wire, true)))
      await act(async () => host.getState().loadSession('special'))
    } else {
      cclink.listMessages.mockResolvedValue([
        { id: 'u', type: 'user', timestamp: 1, content: wire },
      ])
      await act(async () => {
        cc.setState({
          sessions: cc
            .getState()
            .sessions.map((s) => (s.id === 'special' ? { ...s, status: 'active' } : s)),
        })
        await cc.getState().loadMessages('special', ref)
      })
    }
    const item = model.timeline.find((t) => t.kind === 'message')
    expect(item).toMatchObject({
      message: {
        rawText: literal,
        content: [{ text: transport === 'codexhost' ? '同步追加 · ' + literal : literal }],
      },
    })
    await draft('排队')
    await send()
    file = 'B.png'
    const key = remoteAgentComposerKey(ref, 'special')
    const queue =
      transport === 'codexhost'
        ? host.getState().outboxes.special
        : cc.getState().remoteMessageQueues[key]
    expect(queue.items[0]).toMatchObject({
      content: '排队',
      wireContent: expect.stringContaining('A.png'),
    })
    expect(queue.items[0].wireContent).not.toContain('B.png')
    await act(async () => {
      const id = queue.items[0].id
      if (transport === 'codexhost') host.getState().changeQueuedMessage('special', id, 'edit')
      else cc.getState().editRemoteQueuedMessage(key, id)
    })
    expect(model.composer.value).toBe('排队')
    await readme()
    expect(remoteSelection(ref)).toBe('ordinary')
  })
  it('迟到的读取不改选，核对时旧发送回调不得消费草稿，网络错误只给重试', async () => {
    const { render, open, draft, readme, api, cclink } = setup(ref)
    await render()
    await draft('不能误发')
    const old = model.composer
    const slow = deferred<unknown>()
    if (transport === 'codexhost')
      api.readSession.mockImplementationOnce(async () => ok(await slow.promise))
    else cclink.listMessages.mockReturnValueOnce(slow.promise)
    await open()
    expect(container.textContent).toContain('正在核对素材库专属会话…')
    expect(() => remoteSelectionTarget(ref)).toThrow('正在核对专属会话')
    await act(async () => {
      void old.onSubmit()
    })
    await readme()
    await act(async () => slow.resolve(transport === 'codexhost' ? view('special') : []))
    expect(remoteSelection(ref)).toBe('ordinary')
    expect(model.composer.value).toBe('不能误发')
    expect(api.sendMessage).not.toHaveBeenCalled()
    expect(cclink.sendAgentMessage).not.toHaveBeenCalled()
    if (transport === 'codexhost')
      api.readSession.mockResolvedValueOnce({
        success: false,
        error: { message: '网络中断' },
      })
    else cclink.listMessages.mockRejectedValueOnce(Error('网络中断'))
    await open()
    expect(container.textContent).toContain('网络中断')
    expect(container.textContent).toContain('重试')
    expect(container.textContent).not.toContain('重新建立')
    await act(async () => container.querySelector('button')!.click())
    expect(remoteSelection(ref)).toBe('special')
  })
  it('菜单命令重新进入，离线保留草稿，重连结果不能覆盖手选会话', async () => {
    const { render, select, draft, api, cclink } = setup(ref)
    await render()
    const command = createShellContextCommands().find((c) => c.id === 'activity.open')!
    const menu = () =>
      act(async () => {
        await command.action({
          source: 'context-menu',
          target: { kind: 'activity', activityId: 'promotion-assets' },
        })
      })
    await menu()
    expect(model.header.title).toBe(title)
    await draft('留在原会话')
    const connection = (state: 'online' | 'offline' | 'connecting') =>
      act(async () => {
        if (transport === 'codexhost') host.setState({ links: { pc: state } })
        else cc.setState({ realtime: { state } })
      })
    await connection('offline')
    expect(container.textContent).toContain('重试')
    expect(container.textContent).not.toContain('重新建立')
    await connection('connecting')
    expect(container.textContent).toContain('正在核对素材库专属会话…')
    const slow = deferred<unknown>()
    if (transport === 'codexhost')
      api.readSession.mockImplementationOnce(async () => ok(await slow.promise))
    else cclink.listMessages.mockReturnValueOnce(slow.promise)
    await connection('online')
    expect(container.textContent).toContain('正在核对素材库专属会话…')
    await select('ordinary')
    await act(async () => slow.resolve(transport === 'codexhost' ? view('special') : []))
    expect(remoteSelection(ref)).toBe('ordinary')
    await menu()
    expect(tabs().tabs).toHaveLength(1)
    expect(model.composer.value).toBe('留在原会话')
  })
  it('工作空间重新激活前的旧核对结果丢弃', async () => {
    const { render, open, api, cclink } = setup(ref)
    await render()
    const slow = deferred<unknown>()
    if (transport === 'codexhost')
      api.readSession.mockImplementationOnce(async () => ok(await slow.promise))
    else cclink.listMessages.mockReturnValueOnce(slow.promise)
    await open()
    await act(async () =>
      useWorkspaceStore.setState((s) => ({
        activeWorkspaceRef: { ...ref, path: '/other' },
        generation: s.generation + 1,
      })),
    )
    await act(async () => slow.resolve(transport === 'codexhost' ? view('special') : []))
    expect(remoteSelection(ref)).toBe('ordinary')
    expect(localStorage.getItem(storageKey({ ...ref, path: '/other' }, assetsScope))).toBeNull()
  })
  it('首条消息只建一个会话，正文发给正确的远端，重挂载从映射恢复', async () => {
    const { render, open, api, cclink, draft, send, key } = setup(ref, null, false)
    await render()
    await open()
    expect(api.createSession).not.toHaveBeenCalled()
    expect(cclink.createSession).toHaveBeenCalledTimes(transport === 'cclink' ? 1 : 0)
    await draft('检查')
    await send()
    const wire =
      transport === 'codexhost'
        ? api.createSession.mock.calls[0][0].text
        : cclink.sendAgentMessage.mock.calls[0][0].content
    expect(wire).toContain('"相对路径":"宣发素材库/A.png","类型":"图片","大小":"2 KB"')
    expect(wire).toMatch(/\n检查$/)
    expect(localStorage.getItem(key)).toBe('special')
    expect(remoteSelection(ref)).toBe('special')
    await act(async () => root.render(null))
    useUIStore.setState({ agentPanelMode: 'hidden' })
    await render()
    expect(useUIStore.getState().agentPanelMode).toBe('hidden')
    expect(model.header.title).toBe(title)
    expect(remoteSelection(ref)).toBe('special')
    expect(api.createSession.mock.calls.length + cclink.createSession.mock.calls.length).toBe(1)
  })
  it('确认已归档且没有恢复接口时可重建，不能直接建第二个会话', async () => {
    const { api, cclink, render, open } = setup(ref)
    await render()
    if (transport === 'codexhost') {
      Reflect.deleteProperty(api, 'updateSession')
      api.readSession.mockResolvedValueOnce(
        ok({ ...view('special'), session: { ...row('special'), archivedAt: 2 } }),
      )
    } else {
      Reflect.deleteProperty(cclink, 'setSessionArchived')
      act(() =>
        cc.setState((s) => ({
          sessions: s.sessions.map((item) =>
            item.id === 'special' ? { ...item, status: 'archived' } : item,
          ),
        })),
      )
    }
    await open()
    expect(container.textContent).toContain('重新建立专属会话')
    expect(cclink.createSession).not.toHaveBeenCalled()
    expect(api.createSession).not.toHaveBeenCalled()
  })
  it('等待归档恢复，只有收到删除事实才开放手动重建', async () => {
    const { render, open, api, cclink, readme } = setup(ref)
    await render()
    const restore = deferred<void>()
    if (transport === 'codexhost') {
      api.readSession.mockResolvedValueOnce(
        ok({ ...view('special'), session: { ...row('special'), archivedAt: 3 } }),
      )
      api.updateSession.mockImplementationOnce(async () => {
        await restore.promise
        return ok(row('special'))
      })
    } else {
      act(() =>
        cc.setState({
          sessions: cc
            .getState()
            .sessions.map((s) => (s.id === 'special' ? { ...s, status: 'archived' } : s)),
        }),
      )
      cclink.setSessionArchived.mockImplementationOnce(async () => {
        await restore.promise
        return row('special')
      })
    }
    await open()
    expect(container.textContent).toContain('正在核对素材库专属会话…')
    await act(async () => restore.resolve())
    expect(remoteSelection(ref)).toBe('special')
    await readme()
    if (transport === 'codexhost')
      api.readSession.mockResolvedValueOnce(
        ok({ ...view('special'), removed: true, threadDeleted: true }),
      )
    else
      await act(async () => {
        await cc.getState().deleteSession(ref, 'special')
      })
    await open()
    expect(container.textContent).toContain('重新建立专属会话')
    expect(cclink.createSession).not.toHaveBeenCalled()
    await act(async () => container.querySelectorAll('button')[1].click())
    expect(useBoundTab.getState()?.phase).toBe('ready')
    expect(cclink.createSession).toHaveBeenCalledTimes(transport === 'cclink' ? 1 : 0)
  })
})

it('CodexHost 移除仅隐藏本地索引，重入不允许重建', async () => {
  const ref = remoteWorkspaceRef(
    { endpointId: 'pc', workspaceId: 'demo', path: '/demo' },
    'codexhost',
  )
  const { render, open, api } = setup(ref)
  await render()
  await act(async () => {
    await host.getState().loadWorkspace(ref, true)
    await host.getState().removeSession('special')
  })
  api.readSession.mockResolvedValue({
    success: false,
    error: { code: 'NOT_FOUND', message: '索引不可用' },
  })
  await open()
  expect(container.textContent).not.toContain('重新建立专属会话')
  expect(container.textContent).toContain('重试')
})

it('CodexHost 首发独立草稿，切走后迟到回执只写原映射，恢复沿用固定标题', async () => {
  const ref = remoteWorkspaceRef(
    { endpointId: 'pc', workspaceId: 'demo', path: '/demo' },
    'codexhost',
  )
  const { render, open, api, readme, send, draft, key } = setup(ref, null, false)
  const create = deferred<unknown>()
  api.createSession.mockReturnValueOnce(create.promise)
  await render()
  await draft('普通新会话')
  await open()
  expect(model.composer.value).toBe('')
  await draft('首发')
  await readme()
  expect(model.composer.value).toBe('普通新会话')
  await open()
  expect(model.composer.value).toBe('首发')
  await send()
  expect(api.createSession).toHaveBeenCalledWith(
    expect.objectContaining({ text: expect.stringContaining('A.png') }),
  )
  await readme()
  await act(async () => create.resolve(ok({ ...row('special'), turnId: 'turn' })))
  expect(localStorage.getItem(key)).toBe('special')
  expect(api.updateSession).toHaveBeenCalledWith({ sessionId: 'special', title })
  expect(remoteSelection(ref)).toBeNull()
  expect(host.getState().drafts[codexHostDraftKey(ref, null)].text).toBe('普通新会话')
  await open()
  expect(model.header.title).toBe(title)
  expect(remoteSelection(ref)).toBe('special')
  expect(api.createSession).toHaveBeenCalledOnce()
})
it('CCLink 快切共享创建，切账号后迟到回执不得跨账号改选或写映射', async () => {
  const ref = remoteWorkspaceRef({ endpointId: 'pc', workspaceId: 'demo', path: '/demo' })
  const { render, open, readme, cclink, key } = setup(ref, null, false)
  const create = deferred<unknown>()
  cclink.createSession.mockReturnValueOnce(create.promise)
  await render()
  await open()
  await readme()
  await open()
  expect(cclink.createSession).toHaveBeenCalledOnce()
  await readme()
  await act(async () => cc.setState({ session: { loggedIn: true, user: { ...user, id: 'b' } } }))
  await act(async () => create.resolve(row('special')))
  expect(localStorage.getItem(key)).toBeNull()
  expect(localStorage.getItem(storageKey(ref, assetsScope))).toBeNull()
  expect(remoteSelection(ref)).toBeNull()
})

const ccRef = remoteWorkspaceRef({ endpointId: 'pc', workspaceId: 'demo', path: '/demo' })
it.each(['原页', '普通页', '重复在线'])(
  '重连等待新列表，不以缓存 idle 放开发送 %s',
  async (mode) => {
    const { render, open, cclink, draft, send } = setup(ccRef)
    cc.setState({ initialize: async () => {} })
    const dispose = installRemoteConversationRestore()
    try {
      await render()
      await open()
      await draft('未发')
      if (mode === '普通页')
        await act(async () => {
          openRemoteFile(ccRef, '/demo/README.md')
        })
      const rows = await cclink.listSessions()
      const wait = deferred<typeof rows>()
      cclink.listSessions.mockReturnValue(wait.promise)
      await act(async () => cc.setState({ realtime: { state: 'offline' } }))
      await act(async () => cc.setState({ realtime: { state: 'online' } }))
      if (mode === '普通页') await open()
      if (mode === '重复在线') await act(async () => cc.setState({ realtime: { state: 'online' } }))
      await send()
      expect(cclink.sendAgentMessage).not.toHaveBeenCalled()
      expect(useBoundTab.getState()?.phase).toBe('checking')
      await act(async () => wait.resolve(rows))
      expect(model.composer.value).toBe('未发')
      expect(useBoundTab.getState()?.phase).toBe('ready')
    } finally {
      dispose()
    }
  },
)
it.each([null, 'ordinary'])('前置列表推送不能抢走跨项目返回后用户选择的 %s', async (selected) => {
  const { render, open, readme, cclink } = setup(ccRef, null, false)
  const create = deferred<unknown>()
  cclink.createSession.mockReturnValueOnce(create.promise)
  await render()
  await open()
  await readme()
  cclink.listSessions.mockResolvedValue([])
  await act(async () => {
    await cc.getState().loadSessions({ ...ccRef, path: '/other' })
    await cc.getState().loadSessions(ccRef)
    if (selected) {
      cc.setState({ sessions: [row(selected)] })
      cc.getState().selectSession(selected)
    }
    cc.getState().handleRealtimeEvent({
      type: 'sessions',
      serverId: 'pc',
      sessions: [row('special')],
    })
  })
  expect(remoteSelection(ccRef)).toBe(selected)
  await act(async () => create.resolve(row('special')))
  expect(remoteSelection(ccRef)).toBe(selected)
})
it('同一会话重叠历史读取采纳新快照', async () => {
  const { render, open, cclink } = setup(ccRef)
  await render()
  const wait = deferred<unknown[]>()
  cclink.listMessages.mockReturnValueOnce(wait.promise)
  await open()
  await act(async () => {
    const newer = cc.getState().loadMessages('special', ccRef)
    await Promise.resolve()
    wait.resolve([])
    await newer
  })
  expect(useBoundTab.getState()?.phase).toBe('ready')
})
const server = {
  id: 'pc',
  status: 'online' as const,
  os: '',
  name: '',
  hostname: '',
  agentVersion: '',
  lastSeen: 0,
  workspaces: [],
}
it('首次在线状态补齐不重挂输入区', async () => {
  const { render, open, cclink } = setup(ccRef)
  await render()
  await open()
  const node = container.querySelector('span')
  cclink.listMessages.mockClear()
  await act(async () => cc.setState({ servers: [server], serversCheckedAt: 1 }))
  expect(cclink.listMessages).not.toHaveBeenCalled()
  expect(container.querySelector('span')).toBe(node)
})
it('设备离线时重试刷新设备列表', async () => {
  const { render, open } = setup(ccRef)
  const listServers = vi.fn(async () => [server])
  Object.assign(window.cclinkStudio.cclink, { listServers })
  cc.setState({ servers: [{ ...server, status: 'offline' }], serversCheckedAt: 1 })
  await render()
  await open()
  await act(async () => container.querySelector('button')!.click())
  expect(listServers).toHaveBeenCalledOnce()
  expect(useBoundTab.getState()?.phase).toBe('ready')
})
const hostRef = { ...ccRef, transport: 'codexhost' as const }
it('临时 removed 不能重建，权威删除在清索引后仍能重建', async () => {
  const { render, open, api, key, readme } = setup(hostRef)
  await render()
  api.readSession.mockResolvedValueOnce(ok({ ...view('special'), removed: true }))
  await open()
  expect(container.textContent).not.toContain('重新建立')
  await readme()
  api.readSession.mockResolvedValueOnce(
    ok({ ...view('special'), removed: true, threadDeleted: true }),
  )
  await act(async () => {
    await host.getState().loadWorkspace(hostRef, true)
    await host.getState().loadSession('special')
    host.getState().forgetView('special')
  })
  expect(localStorage.getItem(key)).toBe('deleted:special')
  await open()
  expect(container.textContent).toContain('重新建立')
})
it('切算力位重试只回填原文，重新封装一次', async () => {
  const { render, open, api } = setup(hostRef)
  await render()
  await open()
  const failed = view('special', boundMessage('原文', 'special', hostRef))
  failed.turns[0].state = 'failed'
  api.readSession.mockResolvedValue(ok(failed))
  await act(async () => {
    await host.getState().loadSession('special')
    expect(
      stagePendingHostHarness({
        ref: hostRef,
        sessionId: 'special',
        option: { id: 'claude', name: 'Claude', ready: true, verified: true },
      }),
    ).toBe(true)
  })
  expect(model.composer.value).toBe('原文')
  file = 'B.png'
  const wire = boundMessage(model.composer.value, 'special', hostRef)
  expect(wire).toContain('B.png')
  expect(wire).not.toContain('A.png')
})

it.each(['补充', '停止后发送'])(
  'Host 立即发送按含封套长度决定%s，沿用入队时的素材',
  async (mode) => {
    const { render, open, api, draft, send } = setup(hostRef)
    const steer = vi.fn().mockResolvedValue(ok({ status: 'received' }))
    const interrupt = vi.fn().mockResolvedValue(ok(undefined))
    Object.assign(api, { steer, interrupt })
    await render()
    await open()
    api.readSession.mockResolvedValue(
      ok({ ...view('special', '上轮', true), activeTurnId: 'turn' }),
    )
    await act(async () => host.getState().loadSession('special'))
    const replace = mode === '停止后发送'
    const text = replace ? 'x'.repeat(MAX_SUPPLEMENT_LENGTH) : '补充这句'
    await draft(text)
    await send()
    const item = host.getState().outboxes.special.items[0]
    expect(item.content).toBe(text)
    expect(item.wireContent).toContain('A.png')
    file = 'B.png'
    await draft('下一条草稿')
    const immediate = model.composer.queue!.sendNow!
    expect(immediate.mayStop!(item.id)).toBe(replace)
    expect(immediate.reason(item.id)).toBeNull()
    await act(async () => {
      immediate.send(item.id)
    })
    if (replace) {
      expect(interrupt).toHaveBeenCalledOnce()
      expect(steer).not.toHaveBeenCalled()
      api.readSession.mockResolvedValue(
        ok({
          ...view('special'),
          turns: [{ id: 'turn', state: 'interrupted', interruptReason: 'stopped', items: [] }],
        }),
      )
      await act(async () => host.getState().loadSession('special'))
      expect(api.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          text: item.wireContent,
          afterStop: { turnId: 'turn', epoch: '1' },
        }),
      )
    } else {
      expect(steer).toHaveBeenCalledWith(expect.objectContaining({ content: item.wireContent }))
      expect(interrupt).not.toHaveBeenCalled()
    }
    expect(host.getState().drafts.special.text).toBe('下一条草稿')
  },
)

it('CCLink 跨项目清空列表后普通页等待原选择', async () => {
  const { render, open, readme, draft, cclink } = setup(ccRef)
  await render()
  await draft('普通草稿')
  await open()
  const other = { ...ccRef, workspaceId: 'other', path: '/other' }
  const rows = await cclink.listSessions()
  const gate = deferred<typeof rows>()
  await act(async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: other })
    await cc.getState().loadSessions(other)
  })
  cclink.listSessions.mockReturnValue(gate.promise)
  await act(async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: ccRef })
    void cc.getState().loadSessions(ccRef)
  })
  await readme()
  await act(async () => gate.resolve(rows))
  expect(remoteSelection(ccRef)).toBe('ordinary')
  expect(model.composer.value).toBe('普通草稿')
})
it('CCLink 核对中缺行后收到删除回执仍可重建', async () => {
  const { render, open, cclink } = setup(ccRef)
  await render()
  const gate = deferred<unknown[]>()
  cclink.listMessages.mockReturnValueOnce(gate.promise)
  await open()
  const ack = deferred<{ success: boolean }>()
  cclink.deleteSession.mockReturnValueOnce(ack.promise)
  await act(async () => {
    const done = cc.getState().deleteSession(ccRef, 'special')
    cc.getState().handleRealtimeEvent({
      type: 'sessions',
      serverId: 'pc',
      sessions: cc.getState().sessions.filter((s) => s.id !== 'special'),
    })
    ack.resolve({ success: true })
    await done
    gate.resolve([])
  })
  expect(container.textContent).toContain('重新建立')
})
