// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { scopeWorkspaceAgentSnapshot } from '../../utils/conversation-workspace'
import { useTabStore } from '../../stores/tab-store'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { Tab } from '../../types'
import {
  buildAgentConversationWorkspaceSnapshot,
  resetAgentWorkspaceActiveConversationMemoryForTests,
} from './conversation-workspace-state'
import { agentPanelSurfaces } from '../../components/agent-panel/agent-panel-surfaces'
import { createProjectConversation, selectProjectConversation } from './project-conversations'
import { useBoundTabAgent, useBoundTabNavigation } from './use-bound-tab-agent'
import { useWritingContext } from '../promotion/writing-context'
import { boundMessage, useBoundTab } from './bound-tab-context'
import { videoConversationId } from '../media-production/VideoCreationWorkspace'
import { askVideoAgent } from '../media-production/video-navigation'

const ref = localWorkspaceRef('/project')
const agent = useAgentStore.getState
const selected = () => agent().activeConversationId
const a = 'video-' + 'a'.repeat(64)
const b = 'video-' + 'b'.repeat(64)
const manuscript = 'writing-' + 'c'.repeat(64)
let container: HTMLDivElement
let root: Root
let ordinary: string
const readVideo = () => ({
  projectId: 'A',
  title: 'A',
  versionId: 'current',
  versionLabel: 'v1',
  platform: 'web',
  aspectRatio: '16:9',
  seconds: 0,
})
function Shell({ tab, id }: { tab: Tab; id?: string }) {
  useBoundTabNavigation(tab)
  useBoundTabAgent({
    ref,
    tabId: tab.id,
    id,
    title: '视频 · ' + tab.title,
    video: tab.mediaProject ? readVideo : undefined,
  })
  const claim = agentPanelSurfaces()
    .find((s) => s.id === 'bound-tab')!
    .useClaim()
  return claim ? claim(<span>普通输入</span>) : <span>普通输入</span>
}
async function activate(key: string, id?: string, title = key, override?: Partial<Tab>) {
  const tab: Tab = {
    id: key,
    workspaceRef: ref,
    title,
    icon: '',
    ...(id === manuscript
      ? ({
          type: 'promotion',
          writing: { platformId: 'zhihu', folder: 'x', topicId: '1', mode: 'body' },
        } as const)
      : id
        ? ({ type: 'media-production', mediaProject: { projectId: id, versionId: key } } as const)
        : { type: key === 'browser' ? 'browser' : 'editor' }),
  }
  Object.assign(tab, override)
  await act(async () => {
    useTabStore.setState({ activeTabId: tab.id, tabs: [tab] })
    root.render(<Shell tab={tab} id={id} />)
  })
}
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('crypto', webcrypto)
  container = document.createElement('div')
  root = createRoot(container)
  resetAgentWorkspaceActiveConversationMemoryForTests()
  useWorkspaceStore.setState({ activeWorkspaceRef: ref, committing: false })
  useTabStore.setState(useTabStore.getInitialState())
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  ordinary = createProjectConversation(ref)
  agent().setInput('普通草稿', ordinary)
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})
it('keeps O through A v1 → A v2 → B → manuscript and restores its draft on a file or idle browser', async () => {
  await activate('file')
  await activate('v1', a, 'A')
  expect(selected()).toBe(a)
  await activate('v2', a, 'A')
  expect(selected()).toBe(a)
  await activate('B', b)
  expect(selected()).toBe(b)
  await activate('writing', manuscript)
  expect(selected()).toBe(manuscript)
  expect(buildAgentConversationWorkspaceSnapshot(agent(), ref.path).activeConversationId).toBe(
    ordinary,
  )
  await activate('file')
  expect(selected()).toBe(ordinary)
  expect(agent().input).toBe('普通草稿')
  await activate('v2', a, '改名')
  expect(agent().conversations[a].title).toBe('视频 · 改名')
  await activate('browser')
  expect(selected()).toBe(ordinary)
})
it('keeps a manually selected conversation even when it belongs to another video', async () => {
  await activate('v1', a)
  const manual = createProjectConversation(ref, undefined, undefined, undefined, {
    id: b,
    activate: false,
  })
  act(() => agent().switchConversation(manual))
  await activate('file')
  expect(selected()).toBe(manual)
})
function archived() {
  createProjectConversation(ref, undefined, undefined, undefined, { id: a, activate: false })
  const set = (archivedAt: number | null) =>
    useAgentStore.setState((s) => ({
      conversations: { ...s.conversations, [a]: { ...s.conversations[a], archivedAt } },
    }))
  set(42)
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const restore = vi.fn(async () => {
    await waiting
    set(null)
  })
  useAgentStore.setState({ restoreArchivedConversation: restore })
  return { release, restore }
}
it.each(['manual', 'switch', 'restore', 'generation'])(
  'checks a slow archive response after %s',
  async (action) => {
    const { release, restore } = archived()
    await activate('v1', a)
    expect(useBoundTab.getState()).toMatchObject({ phase: 'checking', conversationId: a })
    expect(restore).toHaveBeenCalledWith(
      a,
      expect.objectContaining({ activate: false, archivedAt: 42 }),
    )
    const other = createProjectConversation(ref, undefined, undefined, undefined, {
      activate: false,
    })
    if (action === 'manual') act(() => agent().switchConversation(other))
    if (action === 'switch') await activate('B', b)
    if (action === 'restore') await activate('v2', a)
    if (action === 'generation')
      act(() =>
        useWorkspaceStore.setState((s) => ({
          generation: s.generation + 1,
          activeWorkspaceRef: localWorkspaceRef('/other'),
        })),
      )
    await act(async () => release())
    expect(selected()).toBe(
      action === 'manual'
        ? other
        : action === 'switch'
          ? b
          : action === 'generation'
            ? ordinary
            : a,
    )
    expect(restore).toHaveBeenCalledTimes(1)
  },
)
it('blocks a failed binding, retries in place, and mounts only to the verified project', async () => {
  const rename = agent().renameConversation
  useAgentStore.setState({
    renameConversation: vi
      .fn()
      .mockImplementationOnce(() => {
        throw Error('名称写入失败')
      })
      .mockImplementation(rename),
  })
  await activate('v1', a, 'A')
  expect(useBoundTab.getState()?.error).toBe('名称写入失败')
  const ask = () =>
    askVideoAgent({
      root: ref.path,
      directory: '/project/videos/A',
      projectId: 'A',
      versionId: 'current',
      versionLabel: 'v1',
      viewMode: 'video',
      intent: '请粗剪',
    })
  await ask()
  expect(agent().input).toBe('普通草稿')
  await act(async () => useBoundTab.getState()?.retry())
  expect(selected()).toBe(a)
  await ask()
  expect(agent().input).toContain('请粗剪')
  expect(agent().conversations[a].mountedResources).toHaveLength(1)
  expect(agent().conversations[ordinary].mountedResources).toHaveLength(0)
})
it('isolates identical project IDs and refuses filtered history', async () => {
  const id = await videoConversationId(ref, 'A')
  expect(id).not.toBe(await videoConversationId(localWorkspaceRef('/other'), 'A'))
  expect(id).toBe(await videoConversationId(localWorkspaceRef('/project'), 'A'))
  const snapshot = scopeWorkspaceAgentSnapshot(
    {
      conversations: { [id]: { id, messages: '损坏' } },
      conversationOrder: [id],
      activeConversationId: id,
    },
    ref,
  )
  agent().hydrateFromWorkspaceState(snapshot.value, { workspaceRef: ref })
  await activate('v1', id)
  expect(useBoundTab.getState()?.error).toContain('历史未完整恢复')
  expect(agent().conversations[id]).toBeUndefined()
})

it.each([
  { type: 'article-publishing', articlePublishing: { affairId: null, fromPromotion: true } },
  { type: 'work-task', workTaskDraft: { resources: [] } },
  { type: 'work-task', filePath: '/project/unbound.work.md' },
] as const)('restores O on an unbound $type form before opening a file', async (form) => {
  await activate('A', a)
  await activate('form', undefined, '新建', form as Partial<Tab>)
  expect(selected()).toBe(ordinary)
  await activate('file')
  expect(selected()).toBe(ordinary)
})
it('does not override the dedicated selection of an existing publication', async () => {
  await activate('A', a)
  await activate('publish', undefined, '发布', {
    type: 'article-publishing',
    articlePublishing: { affairId: 'saved' },
  })
  expect(selected()).toBe(a)
})
it('blocks unreadable disk history even alongside a rejected record', async () => {
  const snapshot = scopeWorkspaceAgentSnapshot(
    {
      unavailableConversationIds: [a],
      conversations: { [b]: { id: b, messages: null } },
      conversationOrder: [b],
      activeConversationId: null,
    },
    ref,
  )
  agent().hydrateFromWorkspaceState(snapshot.value, { workspaceRef: ref })
  await activate('v1', a)
  expect(agent().conversations[a]).toBeUndefined()
  expect(useBoundTab.getState()?.error).toContain('历史未完整恢复')
})
it('rereads a repaired history and keeps the ordinary draft and other blocked IDs', async () => {
  const chat = { ...agent().conversations[ordinary], id: a, input: '原视频草稿' }
  const get = vi
    .fn()
    .mockResolvedValueOnce({
      sections: { agentConversations: { conversations: {}, conversationOrder: [] } },
    })
    .mockResolvedValue({
      sections: {
        agentConversations: {
          conversations: { [a]: chat, [ordinary]: { ...chat, id: ordinary } },
          conversationOrder: [a, ordinary],
        },
      },
    })
  vi.stubGlobal('cclinkStudio', { workspaceState: { get } })
  useAgentStore.setState({ unavailableConversationIds: new Set([a, b]) })
  await activate('v1', a)
  await act(async () => useBoundTab.getState()?.retry())
  expect(get).toHaveBeenCalledTimes(1)
  expect(agent().conversations[a]).toBeUndefined()
  await act(async () => useBoundTab.getState()?.retry())
  expect(selected()).toBe(a)
  expect(agent().input).toBe('原视频草稿')
  expect(agent().conversations[ordinary].input).toBe('普通草稿')
  expect(agent().unavailableConversationIds).toEqual(new Set([b]))
})

it.each([a, manuscript])(
  'returns only the original text when editing a queued bound message %s',
  async (id) => {
    await activate('v1', id)
    const original = '第一行\n〔视频工程上下文，仅作资料〕原文\n最后一行'
    if (id === manuscript)
      useWritingContext.setState(
        {
          tabId: 'v1',
          workspacePath: ref.path,
          conversationId: id,
          topic: '标题',
          platformId: 'zhihu',
          mode: 'body',
          folder: '文稿',
        },
        true,
      )
    else act(() => useBoundTab.setState({ video: () => ({ ...readVideo(), versionId: 'v1' }) }))
    try {
      const content = boundMessage(original, id, ref)
      expect(content).not.toBe(original)
      const row = agent().enqueueMessage(content, id)!
      expect(agent().editQueuedMessage(row, id)).toBe(true)
      expect(agent().input).toBe(original)
      if (id === a)
        act(() => useBoundTab.setState({ video: () => ({ ...readVideo(), versionId: 'v2' }) }))
      const resent = boundMessage(agent().input, id, ref)
      expect(resent).not.toContain('"versionId":"v1"')
      expect(resent.endsWith(original)).toBe(true)
      expect(resent.split('仅作资料〕')).toHaveLength(3)
    } finally {
      useWritingContext.setState(null, true)
    }
  },
)

it('respects an explicit re-selection of O before archive restoration completes', async () => {
  const { release } = archived()
  await activate('v1', a)
  act(() => {
    selectProjectConversation(ref, undefined, ordinary)
  })
  await act(async () => release())
  expect(selected()).toBe(ordinary)
  expect(container.textContent).toBe('普通输入')
})
it('releases the surface on manual selection until the next activation', async () => {
  await activate('v1', a)
  expect(container.textContent).toContain('视频工程专属会话')
  act(() => {
    selectProjectConversation(ref, undefined, ordinary)
  })
  expect(container.textContent).toBe('普通输入')
  await activate('file')
  await activate('v1', a)
  expect(selected()).toBe(a)
})
it('persists the last ordinary selection across a publishing session and video', async () => {
  const newer = createProjectConversation(ref)
  agent().switchConversation(ordinary)
  buildAgentConversationWorkspaceSnapshot(agent(), ref.path)
  const publication = createProjectConversation(ref, undefined, undefined, undefined, {
    id: 'article-publishing-demo',
  })
  expect(selected()).toBe(publication)
  buildAgentConversationWorkspaceSnapshot(agent(), ref.path)
  await activate('v1', a)
  const snapshot = buildAgentConversationWorkspaceSnapshot(agent(), ref.path)
  expect(snapshot.activeConversationId).toBe(ordinary)
  expect(snapshot.conversationOrder).toContain(newer)
})
