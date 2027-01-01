import { captureClosedTabEntry } from '../tab-recovery/recently-closed-model'
import { closeTabWithDraftPolicy } from '../../utils/close-tab'
// @vitest-environment jsdom
import React, { act } from 'react'
import { webcrypto } from 'node:crypto'
import { activatePromotion } from './promotion-navigation'
import { createProjectConversation } from '../agent-conversations/project-conversations'
import { useBoundTab } from '../agent-conversations/bound-tab-context'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useCclinkStore } from '../../stores/cclink-store'
import { boundMessage, editableRemoteText } from '../agent-conversations/bound-tab-context'
import { storageKey } from '../remote-session/project-session-port'
import { useWritingAgent } from './writing-agent'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import {
  newNode,
  outlineMarkdown,
  parseOutline,
  manuscriptPath,
  type WritingIndex,
  type WritingInput,
  type WritingPacket,
  type WritingTarget,
} from '@shared/promotion-writing'
import { useAgentStore, useTabStore, useUIStore, useWorkspaceStore } from '../../stores'
import { buildAgentConversationWorkspaceSnapshot } from '../agent-conversations/conversation-workspace-state'
import { SubmissionSidebar } from './SubmissionSidebar'
import { WritingSidebar } from './WritingSidebar'
import { WritingPage } from './WritingPage'
import { useWritingContext, writingMessage } from './writing-context'
import { handoffEvent, openManuscript, topicProgress, selectWritingAsset } from './writing-store'
import { setWorkspaceStateRef } from '../../utils/workspace-state'

const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
const tabs = useTabStore.getState
const agent = useAgentStore.getState
let ref = localWorkspaceRef('/project')
let index: WritingIndex
const first = { folder: '主题一', platformId: 'zhihu', topicId: '1' } as const
const second = { folder: '主题一', platformId: 'juejin', topicId: '1' } as const
const third = { folder: '主题二', platformId: 'zhihu', topicId: '2' } as const
let packets: Map<string, WritingPacket>
const writing = vi.fn()
const assets = vi.fn()
const find = (css: string) => container.querySelector<HTMLElement>(css)!
const click = async (css: string) => act(async () => find(css).click())
const press = async (text: string, scope = '.pw') =>
  act(async () => {
    const button = [...container.querySelectorAll<HTMLButtonElement>(scope + ' button')].find((b) =>
      b.textContent?.includes(text),
    )
    expect(button, '按钮 ' + text).toBeDefined()
    button!.click()
  })
const fill = async (css: string, value: string) =>
  act(async () => {
    const el = find(css)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
function Shell() {
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const tabId = useTabStore((s) => s.activeTabId)
  const stage = useUIStore((s) => s.activePanel)
  if (workspace.kind !== 'local') return null
  return (
    <>
      {stage === 'promotion-writing' ? (
        <WritingSidebar key={workspace.path} workspaceRef={workspace} />
      ) : (
        <SubmissionSidebar workspaceRef={workspace} />
      )}
      {tabId && <WritingPage tabId={tabId} />}
    </>
  )
}
function packet(target: WritingTarget) {
  return packets.get(manuscriptPath(target))!
}
beforeEach(async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ref = localWorkspaceRef('/project')
  setWorkspaceStateRef(ref)
  index = {
    version: 1,
    topics: [
      { id: '1', title: '功能测试', scheduled: true, featureFolder: '功能 A' },
      { id: '2', title: '演示视频', scheduled: true, featureFolder: '功能 B' },
      { id: '3', title: '预告', scheduled: true },
    ],
    drafts: [first, second, third],
  }
  packets = new Map(
    index.drafts.map((draft, i) => [
      manuscriptPath(draft),
      {
        outline: {
          content: outlineMarkdown({
            title: draft.folder,
            audience: '',
            angle: '',
            nodes: [newNode()],
          }),
          hash: 'b'.repeat(64),
        },
        body: { content: '', hash: 'a'.repeat(64) },
        files: ['大纲.md', '正文.md'],
        conversationId: 'writing-' + String(i).repeat(64),
      },
    ]),
  )
  writing.mockReset().mockImplementation(async ({ command }: WritingInput) => {
    const result = { success: true, index }
    if (command.action === 'scan') return result
    if (command.action === 'createTopic') {
      index = {
        ...index,
        topics: [...index.topics, { id: 'temp', title: command.title, scheduled: false }],
      }
      return { ...result, index, topicId: 'temp' }
    }
    if (command.action === 'create') {
      const target = { folder: '临时稿', platformId: command.platformId }
      index = { ...index, drafts: [...index.drafts, { ...target, topicId: command.topicId }] }
      packets.set(manuscriptPath(target), {
        ...packet(first),
        conversationId: 'writing-' + 'e'.repeat(64),
      })
      return { ...result, index, target, packet: packet(target) }
    }
    const { target } = command
    let data = packet(target)
    if (command.action === 'insert') {
      const inserted = data.files.includes(command.name) ? '副本-' + command.name : command.name
      data = { ...data, files: [...data.files, inserted] }
      packets.set(manuscriptPath(target), data)
      return { ...result, target, packet: data, inserted }
    }
    if (command.action === 'save') {
      data = { ...data, [command.mode]: { content: command.content, hash: 'c'.repeat(64) } }
      packets.set(manuscriptPath(target), data)
    }
    if (command.action === 'finalize') {
      index = {
        ...index,
        drafts: index.drafts.map((d) =>
          manuscriptPath(d) === manuscriptPath(target) ? { ...d, final: command.expected } : d,
        ),
      }
    }
    return { success: true, index, target, packet: data }
  })
  assets.mockReset().mockImplementation(async ({ command }) => {
    const folder = command.folder || '功能 A'
    return {
      success: true,
      warnings: [],
      library: {
        folders: [{ name: '功能 A' }, { name: '功能 B' }],
        selected: {
          folder,
          assets: [
            {
              name: folder + '.mp4',
              kind: 'video',
              path: folder,
              revision: 'rev',
              outdated: false,
            },
          ],
        },
      },
    }
  })
  vi.stubGlobal('cclinkStudio', {
    fs: { promotionWriting: writing, promotionAssets: assets },
    articlePublishing: {
      inspectManuscript: async ({ path, platform }: { path: string; platform: string }) => ({
        success: true,
        data: {
          ref: {
            path,
            platform,
            markdownPath: path + '/正文.md',
            key: 'submission-' + 'a'.repeat(64),
          },
          files: [],
        },
      }),
    },
    dialog: { showMessageBox: vi.fn().mockResolvedValue({ response: 1 }) },
  })
  useWorkspaceStore.setState({
    activeWorkspaceRef: ref,
    settingsSnapshot: {
      workspacePath: ref.path,
      settings: { version: 1 as const, name: '项目', type: 'general' as const },
      revision: null,
      status: 'saved' as const,
    },
    committing: false,
  })
  useUIStore.setState({
    ...useUIStore.getInitialState(),
    activePanel: 'promotion-writing',
  })
  useTabStore.setState(useTabStore.getInitialState())
  useAgentStore.setState(useAgentStore.getInitialState())
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(<Shell />))
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})
it('keeps planned platforms without a manuscript in the topic progress', () => {
  const done = { ...first, final: { outline: 'a'.repeat(64), body: 'b'.repeat(64) } }
  expect(topicProgress([done], ['知乎', '掘金'])).toEqual({ status: '写作中', done: 1, total: 2 })
  expect(topicProgress([done, second], ['掘金'])).toEqual({ status: '写作中', done: 0, total: 1 })
  expect(topicProgress([done, second], ['知乎'])).toEqual({ status: '已定稿', done: 1, total: 1 })
  expect(topicProgress([done], ['知乎'])).toEqual({ status: '已定稿', done: 1, total: 1 })
})
it('filters schedule, opens the grid, creates a temporary topic and initializes one outline Tab', async () => {
  await click('[aria-label="选择主题"]')
  await press('待写稿', '.pw-picker')
  expect(find('.pw-picker').textContent).toContain('预告')
  expect(find('.pw-picker').textContent).not.toContain('功能测试')
  await press('全部', '.pw-picker')
  await fill('[aria-label="搜索主题"]', '功能 B')
  await click('.pw-picker .pw-topic')
  expect(tabs().getActiveTab()?.writing?.topicId).toBe('2')
  expect(find('.pw-box').textContent).toContain('功能 B.mp4')
  await press('全部主题')
  expect(container.querySelectorAll('.pw-grid button')).toHaveLength(3)
  await click('.pw-grid button')
  expect(tabs().getActiveTab()?.writing?.topicId).toBe('1')
  await press('临时主题')
  await fill('[aria-label="临时主题标题"]', '即时写稿')
  await press('创建主题')
  expect(find('.pw-current').textContent).toContain('即时写稿')
  await press('新增平台')
  await press('小红书', '.pw-picker')
  expect(tabs().getActiveTab()?.writing).toMatchObject({
    mode: 'outline',
    platformId: 'xiaohongshu',
  })
})
it('prefers an open manuscript to the overview and re-enters its original chat and draft', async () => {
  vi.stubGlobal('crypto', webcrypto)
  const ordinary = createProjectConversation(ref)
  await act(async () => activatePromotion(ref, 'drafts'))
  await vi.waitFor(() => expect(agent().activeConversationId).toMatch(/^drafts-/))
  const overview = tabs().activeTabId
  await act(async () => openManuscript(ref, first, '功能测试'))
  const manuscript = tabs().activeTabId
  const chat = packet(first).conversationId
  expect(agent().activeConversationId).toBe(chat)
  await act(async () => {
    agent().setInput('原稿件草稿', chat)
    tabs().activateTab(overview)
  })
  await vi.waitFor(() => expect(agent().activeConversationId).toMatch(/^drafts-/))
  await act(async () => activatePromotion(ref, 'drafts'))
  expect(tabs().activeTabId).toBe(manuscript)
  expect(agent().activeConversationId).toBe(chat)
  act(() => {
    agent().switchConversation(ordinary)
    useUIStore.setState({ agentPanelMode: 'hidden' })
  })
  expect(useBoundTab.getState()?.phase).toBe('left')
  await act(async () => activatePromotion(ref, 'drafts'))
  expect(agent().activeConversationId).toBe(chat)
  expect(agent().input).toBe('原稿件草稿')
  expect(useUIStore.getState().agentPanelMode).toBe('right')
  expect(tabs().tabs).toHaveLength(2)
})

it('binds one conversation and independent mode per folder, reverses sidebar selection and survives hydration', async () => {
  await click('button.pw-draft')
  const a = tabs().getActiveTab()!
  const id = agent().activeConversationId
  expect(id).toBe(packet(first).conversationId)
  expect(writingMessage('润色', id, ref)).toMatch(/功能测试.*问答体.*大纲模式/)
  await press('正文模式')
  await fill('.pw-body', '正文草稿')
  await act(async () => agent().setInput('半句话 A', id))
  await act(async () => openManuscript(ref, second, '功能测试'))
  expect(agent().activeConversationId).toBe(packet(second).conversationId)
  expect(agent().input).toBe('')
  expect(tabs().getActiveTab()?.writing?.mode).toBe('outline')
  expect(writingMessage('润色', id, ref)).toBe('润色')
  await act(async () => agent().setInput('半句话 B'))
  await act(async () => openManuscript(ref, third, '演示视频'))
  expect(find('.pw-box').textContent).toContain('功能 B.mp4')
  await act(async () => tabs().activateTab(a.id))
  expect(find('.pw-current').textContent).toContain('功能测试')
  expect(find('.pw-box').textContent).toContain('功能 A.mp4')
  expect(assets.mock.calls.every(([input]) => input.command.action === 'scan')).toBe(true)
  expect(writingMessage('润色', id, ref)).toMatch(/正文模式.*正文.md/)
  await act(async () => openManuscript(ref, first, '功能测试'))
  expect(tabs().tabs.filter((t) => t.writing)).toHaveLength(3)
  expect(agent().input).toBe('半句话 A')
  expect((find('.pw-body') as HTMLTextAreaElement).value).toBe('正文草稿')
  const saved = JSON.parse(JSON.stringify({ tabs: tabs().tabs, activeTabId: a.id }))
  const history = JSON.parse(
    JSON.stringify(buildAgentConversationWorkspaceSnapshot(agent(), ref.path)),
  )
  const other = localWorkspaceRef('/other')
  const switchProject = (project: typeof ref) => {
    setWorkspaceStateRef(project)
    useWorkspaceStore.setState((s) => ({
      activeWorkspaceRef: project,
      settingsSnapshot: {
        workspacePath: project.path,
        settings: { version: 1 as const, name: '项目', type: 'general' as const },
        revision: null,
        status: 'saved' as const,
      },
      generation: s.generation + 1,
    }))
  }
  await act(async () => {
    switchProject(other)
    useAgentStore.setState(useAgentStore.getInitialState())
    tabs().hydrateFromWorkspaceState(saved, { workspaceRef: other })
  })
  expect(tabs().tabs.some((t) => t.writing)).toBe(false)
  expect(useWritingContext.getState()).toBeNull()
  expect(writingMessage('草稿', id, other)).toBe('草稿')
  await act(async () => {
    switchProject(ref)
    agent().hydrateFromWorkspaceState(history, { workspaceRef: ref })
    tabs().hydrateFromWorkspaceState(
      { ...saved, tabs: [...saved.tabs, { ...a, id: 'dup' }] },
      { workspaceRef: ref },
    )
  })
  expect(tabs().tabs.filter((t) => t.writing)).toHaveLength(3)
  expect(tabs().getActiveTab()?.dirty).toBe(true)
  expect((find('.pw-body') as HTMLTextAreaElement).value).toBe('正文草稿')
  expect(agent().input).toBe('半句话 A')
  expect(agent().conversations[packet(second).conversationId].input).toBe('半句话 B')
})
it('edits, orders, inserts at the selected node/caret, saves both files and hands off only on explicit finalization', async () => {
  await click('button.pw-draft')
  await fill('[aria-label="主标题"]', '标题')
  await press('添加大纲节点')
  await fill('[aria-label="小标题 2"]', '第二章')
  await fill('[aria-label="要点 2"]', '正文内容')
  await press('插入', '.pw-box')
  await click('.pw-node:last-of-type [title="上移"]')
  await click('.pw-node:first-of-type [title="下移"]')
  expect((find('[aria-label="小标题 2"]') as HTMLInputElement).value).toBe('第二章')
  await click('.pw-node:first-of-type [title="删除节点"]')
  expect(container.querySelectorAll('.pw-node')).toHaveLength(1)
  await press('生成正文框架')
  const body = find('.pw-body') as HTMLTextAreaElement
  expect(body.value).toContain('## 第二章')
  expect(body.value).toContain('功能 A.mp4')
  await fill('.pw-body', '新的正文')
  await press('插入', '.pw-box')
  expect(body.value).toContain('功能 A.mp4')
  expect(find('footer').textContent).toContain('功能 A.mp4')
  await press('保存', '.pw-page')
  expect(tabs().getActiveTab()?.dirty).toBe(false)
  expect(parseOutline(packet(first).outline.content)?.nodes[0]).toEqual({
    heading: '第二章',
    points: '正文内容',
    assets: ['功能 A.mp4'],
  })
  expect(packet(first).body.content).toContain('新的正文')
  expect(find('.pw-page').textContent).not.toMatch(/账号|登录|执行计划|发布步骤|投稿日志/)
  const sent = vi.fn()
  window.addEventListener(handoffEvent, sent, { once: true })
  await press('定稿并送入')
  expect(useUIStore.getState().activePanel).toBe('promotion-publish')
  expect(sent.mock.calls[0][0].detail).toEqual({
    platformId: 'zhihu',
    folderPath: manuscriptPath(first),
    workspacePath: ref.path,
  })
  expect((find('.submission-ready select') as HTMLSelectElement).value).toBe(manuscriptPath(first))
  expect(find('.submission-files strong').title).toBe(ref.path + '/' + manuscriptPath(first))
  expect(find('.submission-platforms [aria-pressed=true]').getAttribute('aria-label')).toBe('知乎')
})
it('keeps dirty Markdown on conflict, protects existing body during sync, and ignores late open responses', async () => {
  await click('button.pw-draft')
  await press('正文模式')
  await fill('.pw-body', '保留草稿')
  await press('大纲模式')
  await press('同步正文框架')
  await press('取消', '.pw-sync')
  packet(first).body = { hash: 'd'.repeat(64), content: '外部版本' }
  await press('刷新', '.pw-page')
  await press('保存', '.pw-page')
  expect(find('.pw-conflict').textContent).toContain('外部修改')
  expect(tabs().getActiveTab()?.writing?.body?.content).toBe('保留草稿')
  expect(writing.mock.calls.some(([i]) => i.command.action === 'save')).toBe(false)
  let resolve!: () => void
  writing.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = () => done({ success: true, index, packet: packet(second) })
      }),
  )
  await act(async () => openManuscript(ref, second, '功能测试'))
  await act(async () => openManuscript(ref, third, '演示视频'))
  await act(async () => resolve())
  expect(agent().activeConversationId).toBe(packet(third).conversationId)
  expect(find('.pw-current').textContent).toContain('演示视频')
})

it('keeps a dirty tab on cancelled close and never restores discarded text from recent history', async () => {
  await click('button.pw-draft')
  await press('正文模式')
  await fill('.pw-body', '待保存')
  const tab = tabs().getActiveTab()!
  const snapshot = captureClosedTabEntry(tab, 0, undefined)?.snapshot
  expect(snapshot?.writing).toMatchObject({ mode: 'body', folder: first.folder })
  expect(snapshot?.writing?.body).toBeUndefined()
  await act(async () => {
    expect(await closeTabWithDraftPolicy(tab.id)).toBe(false)
  })
  expect(tabs().getActiveTab()?.writing?.body?.content).toBe('待保存')
  expect(window.cclinkStudio.dialog.showMessageBox).toHaveBeenCalledOnce()
})

it('requires new consent when the saved body changes during outline confirmation', async () => {
  packet(first).body.content = '手写文章'
  await click('button.pw-draft')
  await press('同步正文框架')
  expect(find('.pw-sync').textContent).toContain('替换正文框架')
  packet(first).body = { content: '刚写好的正文', hash: 'c'.repeat(64) }
  await press('刷新', '.pw-page')
  expect(find('.pw-sync').textContent).not.toContain('替换正文框架')
  await press('正文模式', '.pw-modes')
  expect((find('.pw-body') as HTMLTextAreaElement).value).toBe('刚写好的正文')
  expect(tabs().getActiveTab()?.dirty).toBe(false)
})

it('prefills the source feature and blocks insertion into a different topic', async () => {
  await act(async () =>
    selectWritingAsset(ref, '功能 A', {
      name: '功能 A.mp4',
      path: '功能 A',
      kind: 'video',
      revision: 'rev',
      size: 1,
      outdated: false,
    }),
  )
  await press('临时主题')
  const picker = find('[aria-label="关联功能"]') as HTMLSelectElement
  expect(picker.value).toBe('功能 A')
  act(() => {
    picker.value = '功能 B'
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(picker.value).toBe('功能 B')
  expect(writing.mock.calls.every(([input]) => input.command.action === 'scan')).toBe(true)
  await act(async () => openManuscript(ref, third, '演示视频'))
  expect(find('.pw-box').textContent).toContain('请选择关联「功能 A」的主题')
  expect((find('.pw-box .pw-draft button:last-child') as HTMLButtonElement).disabled).toBe(true)
  await act(async () => openManuscript(ref, first, '功能测试'))
  expect((find('.pw-box .pw-draft button:last-child') as HTMLButtonElement).disabled).toBe(false)
})

it('keeps the newer source when an older insertion completes', async () => {
  const select = (folder: string) =>
    selectWritingAsset(ref, folder, {
      name: folder + '.mp4',
      path: folder,
      kind: 'video',
      revision: 'rev',
      size: 1,
      outdated: false,
    })
  await act(async () => select('功能 A'))
  await act(async () => openManuscript(ref, first, '功能测试'))
  let finish!: () => void
  const original = writing.getMockImplementation()!
  writing.mockImplementationOnce(
    (input) =>
      new Promise((resolve) => {
        finish = () => resolve(original(input))
      }),
  )
  await press('插入', '.pw-box')
  expect(finish).toBeTypeOf('function')
  await act(async () => select('功能 B'))
  await act(async () => finish())
  expect(find('.pw-box').textContent).toContain('来自素材库 · 功能 B.mp4')
})

it('rebinds the remote manuscript after a failed workspace switch', async () => {
  const remote = remoteWorkspaceRef({ endpointId: 'host', workspaceId: 'w', path: '/remote' })
  const draft = { ...first, mode: 'body' as const }
  const old = useCclinkStore.getState()
  useCclinkStore.setState({
    session: {
      loggedIn: true,
      user: {
        id: 'writer',
        phone: '',
        nickname: 'writer',
        avatarUrl: '',
        loginMethod: 'phone',
        lastLoginAt: 1,
      },
    },
    realtime: { state: 'online' },
  })
  const key = storageKey(remote, manuscriptPath(draft))
  localStorage.setItem(key, 'session')
  let finish!: () => void
  const loadSessions = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  const selectSession = vi.fn(old.selectSession)
  function Remote({ verified = true }) {
    useWritingAgent(remote, 'remote', draft, '主题', verified ? 'writing-id' : undefined)
    return null
  }
  try {
    useCclinkStore.setState({
      sessions: [],
      loadSessions,
      selectSession,
      loadMessages: vi.fn(async () => {}),
    })
    await act(async () => {
      useWorkspaceStore.setState({ activeWorkspaceRef: remote })
      useTabStore.setState({ activeTabId: 'remote' })
      root.render(<Remote verified={false} />)
    })
    expect(loadSessions).not.toHaveBeenCalled()
    await act(async () => {
      root.render(<Remote />)
    })
    expect(loadSessions).toHaveBeenCalledOnce()
    await act(async () => {
      useWorkspaceStore.setState({ committing: true })
    })
    await act(async () => {
      useCclinkStore.setState({
        sessions: [
          {
            id: 'session',
            name: '稿件',
            serverId: 'host',
            workspaceId: 'w',
            workspacePath: remote.path,
            status: 'idle',
            createdAt: 1,
            updatedAt: 1,
            messageCount: 0,
            contextUsage: 0,
          },
        ],
      })
      finish()
    })
    expect(selectSession).not.toHaveBeenCalled()
    await act(async () => {
      useWorkspaceStore.setState({ committing: false })
    })
    expect(useWritingContext.getState()?.conversationId).toBe('session')
    const wire = boundMessage('正文原话', 'session', remote)
    expect(wire).toContain('〔写稿上下文')
    expect(editableRemoteText(wire, manuscriptPath(draft))).toBe('正文原话')
    expect(editableRemoteText(wire, 'assets')).toBe(wire)
    expect(localStorage.getItem(key)).toBe('session')
  } finally {
    await act(async () => {
      root.render(null)
    })
    useCclinkStore.setState(old, true)
    localStorage.removeItem(key)
  }
})
