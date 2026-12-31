// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentSendMessageInputSchema } from '@shared/ipc/agent-schema'
import { parseMessageParts, withMessageParts } from '@shared/message-parts'
import { workspaceRefKey, remoteWorkspaceRef } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { splitInlineReferences } from '../agent-conversations/payload'
import { checkReference } from '../agent-conversations/reference-source'
import { remoteSelectionTarget } from '../agent-composer/remote-selection'
import type { Tab } from '../../types'
import { resolveConversationSelection, readTextSelection } from './conversation-selection'
import {
  registerEditorContextSurface,
  SEND_SELECTION_COMMAND_ID,
  type EditorContextSurface,
} from './editor-context-surface'
import { registerRemoteSelection } from './remote-editor-selection'
import { sourceSelectionRange } from '../../components/workbench/source-text-surface'
import { registerTerminalContextSurface } from './terminal-context-surface'
import { contextActionCommands, contextActionContributions } from './context-action-catalog'
import { resolveContextMenu } from './resolve-context-menu'

const workspace = { kind: 'local', path: '/p' } as const
const home = { id: 'page', type: 'workspace-home', title: '项目首页', icon: '' } as const
const send = contextActionCommands.find((c) => c.id === SEND_SELECTION_COMMAND_ID)!
function select(selector: string) {
  const el = document.querySelector(selector)!
  window.getSelection()!.selectAllChildren(el)
  return el
}
function chat() {
  const state = useAgentStore.getState()
  return state.conversations[state.activeConversationId]
}
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', vi.fn())
  useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
  useAgentStore.getState().createConversation({
    runtime: createConversationRuntimeForWorkspace(workspace),
    activate: true,
  })
  useTabStore.setState({ tabs: [home], activeTabId: home.id })
  document.body.innerHTML =
    '<main data-workbench-content-tab="page"><p>首页原文</p><i>其他元素</i><div contenteditable>编辑区</div></main><section class="conversation-copy-surface"><p class="agent-message assistant"> 助手选区 </p><b>用户消息</b></section><div data-terminal-session-id="pty"><textarea></textarea></div>'
})
afterEach(() => {
  window.getSelection()?.removeAllRanges()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})
it('uses focused editor coordinates, then ignores its stale selection on other surfaces', () => {
  let focused = true
  const range = { selectedText: '精确', startLine: 4, endLine: 5 }
  const unregister = registerEditorContextSurface(
    'doc',
    {
      isFocused: () => focused,
      getSelectionTarget: () => ({ kind: 'editor', range }),
    } as EditorContextSurface,
    { embedded: true, element: () => document.querySelector('main') },
  )
  try {
    select('.assistant')
    expect(resolveConversationSelection(document.body)).toMatchObject({ kind: 'editor', range })
    focused = false
    expect(resolveConversationSelection(document.body)).toMatchObject({
      kind: 'conversation-selection',
      assistant: true,
    })
    select('main p')
    expect(resolveConversationSelection(document.body)).toMatchObject({
      kind: 'page-selection',
      title: '项目首页',
    })
    expect(readTextSelection(document.querySelector('i')!)).toBeNull()
    window.getSelection()!.removeAllRanges()
    expect(resolveConversationSelection(document.body)).toBeNull()
  } finally {
    unregister()
  }
})
it('uses only the focused PTY and passes an empty PTY selection through', async () => {
  const tab = {
    type: 'terminal',
    id: 'term',
    terminal: { sessionId: 'pty', status: 'running', runtime: { workspaceRef: workspace } },
  } as Tab
  useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
  let text = '选中输出'
  const unregister = registerTerminalContextSurface('pty', {
    getSelectionText: () => text,
    copy: vi.fn(),
    paste: vi.fn(),
    clear: vi.fn(),
    openFind: vi.fn(),
    closeFind: vi.fn(),
  })
  try {
    select('b')
    const input = document.querySelector('textarea')!
    const target = resolveConversationSelection(input)
    expect(target?.kind).toBe('terminal')
    await send.action({ source: 'shortcut', target: target! })
    const payload = splitInlineReferences(chat().input)
    agentSendMessageInputSchema.parse(payload)
    expect(payload.resources[0].ref).toMatchObject({ selectedText: text, sourceId: 'pty' })
    expect(resolveConversationSelection(document.body)?.kind).toBe('conversation-selection')
    text = '  '
    expect(resolveConversationSelection(input)).toBeUndefined()
  } finally {
    unregister()
  }
})
it.each([
  '<input>',
  '<textarea></textarea>',
  '<div contenteditable="plaintext-only">a</div>',
  '<div data-agent-landmark="composer">a</div>',
  '<div role="dialog">a</div>',
  '<div class="chf">项目目录</div>',
])('ignores stale selections in %s', (html) => {
  select('b')
  document.body.insertAdjacentHTML('beforeend', html)
  expect(resolveConversationSelection(document.body.lastElementChild)).toBeUndefined()
})
it.each([
  ['main p', '项目首页 · 选区'],
  ['.assistant', '助手回复选区'],
  ['b', '对话选区'],
])('routes %s through the catalog, codec and strict IPC', async (selector, label) => {
  const node = select(selector)
  const target = readTextSelection(node)!
  const context = { source: 'context-menu' as const, target }
  const menu = resolveContextMenu({
    commands: contextActionCommands,
    contributions: contextActionContributions,
    context,
  })
  expect(menu.items.map((item) => item.commandId)).toEqual(
    expect.arrayContaining([SEND_SELECTION_COMMAND_ID, 'conversation.copySelection']),
  )
  expect(menu.items.some((item) => item.commandId === 'tts.readSelection')).toBe(
    selector !== 'main p',
  )
  window.getSelection()!.removeAllRanges()
  await send.action(context)
  const parts = parseMessageParts(chat().input)
  expect(withMessageParts(parts)).toBe(chat().input)
  expect(parts.refs).toHaveLength(1)
  expect(parts.refs[0]).toMatchObject({
    label,
    ref: {
      type: 'file-range',
      selectedText: node.textContent,
      sourceSnapshot: node.textContent,
      workspaceKey: '/p',
    },
  })
  expect(await checkReference(parts.refs[0])).toBeUndefined()
  const payload = splitInlineReferences(chat().input)
  agentSendMessageInputSchema.parse(payload)
  expect(payload.message).not.toContain(node.textContent)
  expect(chat().mountedResources).toEqual([])
})
it('rejects a stale page, cross-project selection, editable ranges and blank text', async () => {
  const target = readTextSelection(select('main p'))!
  useTabStore.setState({ activeTabId: 'other' })
  await expect(send.action({ source: 'context-menu', target })).rejects.toThrow('页面已切换')
  const message = readTextSelection(select('b'))!
  useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/other' } })
  await expect(send.action({ source: 'context-menu', target: message })).rejects.toThrow('工作空间')
  expect(chat().input).toBe('')
  select('[contenteditable]')
  expect(readTextSelection()).toBeNull()
  document.querySelector('b')!.textContent = '  '
  select('b')
  expect(readTextSelection()).toBeNull()
})
it.each(['codexhost', 'cclink'] as const)(
  'inserts pathless snapshots into the %s draft and enforces limits',
  async (transport) => {
    const ref = {
      ...remoteWorkspaceRef({ endpointId: 'device', workspaceId: 'p', path: '/p' }),
      transport,
    }
    useWorkspaceStore.setState({ activeWorkspaceRef: ref })
    useCclinkStore.setState(useCclinkStore.getInitialState(), true)
    useCodexHostSessionStore.setState({
      workspaces: { [workspaceRefKey(ref)!]: { selectedSessionId: null } },
      drafts: {},
    })
    const target = readTextSelection(select('main p'))!
    await send.action({ source: 'context-menu', target })
    const before = remoteSelectionTarget(ref).value
    expect(parseMessageParts(before).refs[0].ref.sourceSnapshot).toBe('首页原文')
    await expect(
      send.action({
        source: 'context-menu',
        target: { ...target, text: 'a'.repeat(transport === 'cclink' ? 8200 : 33000) },
      }),
    ).rejects.toThrow(/8 KiB|32KB/)
    expect(remoteSelectionTarget(ref).value).toBe(before)
    expect(chat().input).toBe('')
  },
)

it('keeps the remote file and line range for keys and a fallback context menu', () => {
  const ref = remoteWorkspaceRef({ endpointId: 'device', workspaceId: 'p', path: '/p' })
  const tab = {
    ...home,
    type: 'remote-file',
    workspaceRef: ref,
    remoteFile: { path: '/p/a.txt' },
  } as Tab
  useWorkspaceStore.setState({ activeWorkspaceRef: ref })
  useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
  const node = select('main p') as HTMLElement
  const unregister = registerRemoteSelection(tab.id, node, () =>
    sourceSelectionRange('a\n首页原文', 2, 6),
  )
  try {
    for (const source of ['shortcut', 'context-menu'] as const) {
      expect(resolveConversationSelection(node, source)).toMatchObject({
        kind: 'editor',
        filePath: '/p/a.txt',
        range: { startLine: 2, endLine: 2, selectedText: '首页原文' },
      })
    }
  } finally {
    unregister()
  }
})
it('keeps equal text from distinct page and reply sources separate', async () => {
  const page = readTextSelection(select('main p'))!
  const reply = readTextSelection(select('.assistant'))!
  for (const target of [page, reply, reply])
    await send.action({ source: 'context-menu', target: { ...target, text: '相同文字' } })
  expect(parseMessageParts(chat().input).refs.map((item) => item.label)).toEqual([
    '项目首页 · 选区',
    '助手回复选区',
  ])
})
