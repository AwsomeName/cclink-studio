// @vitest-environment jsdom
import { SKIP_QUESTION_REPLY } from '../../features/agent-conversations/question-skip'
import { composerHandleOf } from '../../features/agent-composer/composer-handle'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MAX_CODEXHOST_MESSAGE_LENGTH } from '@shared/codexhost-session'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { deliverPromptSuggestion } from '../../features/agent-composer/use-prompt-suggestion'
import { useTabStore } from '../../stores/tab-store'
import { useCommandStore } from '../../stores/command-store'
import { useTerminalStore } from '../../stores/terminal-store'
import { createConversationTerminalCommands } from '../../features/terminal/conversation-terminal-command'
import { CodexHostAgentPanel } from '../../features/codexhost-workspace/CodexHostAgentPanel'
import type { Tab } from '../../types'
import { useSettingsStore } from '../../stores/settings-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCclinkStore } from '../../stores/cclink-store'
import * as attachments from '../../features/agent-conversations/image-attachments'
import { cancelImageImport } from '../../features/agent-conversations/image-import-jobs'
import { insertReferenceAt, parseMessageParts, withMessageParts } from '@shared/message-parts'
import { useRuntimeModelStore } from '../../features/agent-composer/runtime-model-store'
import {
  stagePendingHostHarness,
  useCodexHostSessionStore,
} from '../../features/codexhost-workspace/codexhost-session-store'
import { composerCommandTarget } from '../../features/shortcuts/use-shortcut-router'
import { remoteAgentComposerKey } from '../../features/cclink-remote/remote-message-queue-state'
import { RemoteAgentController } from '../../features/cclink-remote/remote-agent-controller'
import { useRemoteWorkspaceStatus } from '../../features/workspace-open/use-remote-workspace-status'
import { useToastStore } from '../common/Toast'
import { AgentPanel } from './AgentPanel'

// Exercise both real routes, including provider projection, shortcuts' DOM targets and toolbar.
vi.mock('../../features/codexhost-workspace/codexhost-session-store', async (original) => ({
  ...(await original<
    typeof import('../../features/codexhost-workspace/codexhost-session-store')
  >()),
  startCodexHostSessionSync: vi.fn(),
}))
const ref: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'test-host',
  workspaceId: '/test',
  path: '/test',
}
const key = workspaceRefKey(ref)!
const ok = (value: unknown) => ({ success: true, value })
const summary = (id: string) => ({
  id,
  machineId: ref.endpointId,
  workspacePath: ref.path,
  harness: 'codex',
  title: id,
  origin: 'studio',
  createdAt: 1,
  updatedAt: 1,
})
function WorkspaceStatus() {
  useRemoteWorkspaceStatus()
  return null
}
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let chatEnabled = true
const setChatEnabled = vi.fn(async () => ok(null))
const createSession = vi.fn(async () => ok(summary('created')))
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('requestAnimationFrame', () => 0)
  chatEnabled = true
  setChatEnabled.mockClear()
  createSession.mockClear()
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      window: { focusRenderer: async () => {} },
      remote: {
        getStatus: async (ref: RemoteWorkspaceRef) => ({
          ref,
          state: 'online',
          compatibility: 'compatible',
          capabilities: {
            file: { read: true },
            agent: { session: true, stream: true, imageInput: true },
          },
        }),
      },
      codexHostWorkspace: {
        listSessions: async () =>
          ok({
            link: 'online',
            machineName: 'Test',
            chatEnabled,
            sessions: [],
            harnesses: [],
          }),
        readSession: async ({ sessionId }: { sessionId: string }) =>
          ok({ session: summary(sessionId), turns: [], interactions: [], epoch: 'test' }),
        setChatEnabled,
        createSession,
      },
    },
  })
  useCclinkStore.setState({ connectRealtime: async () => true, realtime: { state: 'online' } })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
  useCclinkStore.setState(useCclinkStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  Reflect.deleteProperty(window, 'cclinkStudio')
  vi.unstubAllGlobals()
})
async function show(workspace: RemoteWorkspaceRef) {
  await act(async () => {
    useWorkspaceStore.getState().commitActiveWorkspace(workspace)
    root.render(
      <>
        <WorkspaceStatus />
        <AgentPanel variant="center" />
      </>,
    )
  })
}
async function pasteImage() {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  const file = new File(['abc'], 'image.png', { type: 'image/png' })
  Object.defineProperty(event, 'clipboardData', { value: { files: [file] } })
  await act(async () => {
    host.querySelector('.agent-input')!.dispatchEvent(event)
  })
  expect(event.defaultPrevented).toBe(true)
}

it.each(['cclink', 'codexhost'] as const)(
  'uses the shared suggestion lifecycle and draft in %s',
  async (transport) => {
    const workspace = { ...ref, transport }
    const conversationId = 'a'
    const settings = useSettingsStore.getState().settings
    const toggle = (promptSuggestions: boolean) =>
      act(async () => useSettingsStore.setState({ settings: { ...settings, promptSuggestions } }))
    const turn = async (id: string, completed: boolean) => {
      await act(async () => {
        if (transport === 'codexhost') {
          useCodexHostSessionStore.setState({
            views: {
              a: {
                session: { ...summary('a'), origin: 'studio' },
                link: 'online',
                epoch: 'test',
                interactions: [],
                activeTurnId: completed ? undefined : id,
                turns: [{ id, state: completed ? 'completed' : 'running', items: [] }],
              },
            },
          })
        } else {
          useCclinkStore.setState({
            activeSessionsRef: workspace,
            selectedSessionId: 'a',
            sessions: [
              {
                id: 'a',
                name: 'a',
                serverId: workspace.endpointId,
                workspaceId: workspace.workspaceId,
                workspacePath: workspace.path,
                status: completed ? 'idle' : 'active',
                createdAt: 1,
                updatedAt: 1,
                contextUsage: 0,
                messageCount: 1,
              },
            ],
            messages: {
              [remoteAgentComposerKey(workspace, 'a')]: [
                { type: 'user', id, timestamp: 1, content: '检查布局' },
              ],
            },
          })
        }
      })
    }
    const hint = (runId: string, workspaceKey = workspaceRefKey(workspace)!) =>
      act(async () =>
        deliverPromptSuggestion({
          type: 'prompt_suggestion',
          conversationId,
          workspaceKey,
          runId,
          suggestion: '再检查窄屏',
        }),
      )
    const ghost = () => host.querySelector('.agent-prompt-suggestion')
    await show(workspace)
    if (transport === 'codexhost')
      await act(async () => useCodexHostSessionStore.getState().select(ref, conversationId))
    try {
      await turn('restored', true)
      await hint('restored')
      expect(ghost()).toBeNull()
      await turn('first', false)
      await hint('first', 'other')
      await turn('first', true)
      expect(ghost()).toBeNull()
      await hint('first')
      expect(ghost()?.textContent).toContain('再检查窄屏')
      await toggle(false)
      await toggle(true)
      await hint('first')
      expect(ghost()).toBeNull()
      await turn('second', false)
      await hint('second')
      expect(ghost()).toBeNull()
      await turn('second', true)
      expect(ghost()?.textContent).toContain('再检查窄屏')
      const input = composerHandleOf(host.querySelector('.agent-input'))!
      expect(input.value).toBe('')
      await act(async () => {
        input.element.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
        )
      })
      expect(input.value).toBe('再检查窄屏')
      expect(ghost()).toBeNull()
      expect(host.querySelector('.agent-messages')?.textContent).not.toContain('再检查窄屏')
      const mac = /Mac/.test(navigator.platform)
      const press = (key: string, primary = false, shiftKey = false) =>
        act(async () => {
          input.element.dispatchEvent(
            new KeyboardEvent('keydown', {
              key,
              metaKey: mac && primary,
              ctrlKey: !mac && primary,
              shiftKey,
              bubbles: true,
              cancelable: true,
            }),
          )
        })
      await press('Escape')
      await press('z', true)
      expect(input.value).toBe('')
      expect(ghost()?.textContent).toContain('再检查窄屏')
      await press('Z', true, true)
      expect(input.value).toBe('再检查窄屏')
      expect(ghost()).toBeNull()
    } finally {
      await act(async () => useSettingsStore.setState({ settings }))
    }
  },
)

it.each(['cclink', 'codexhost'] as const)(
  'adds and removes a pasted image in the actual %s draft through the shared composer',
  async (transport) => {
    const workspace = { ...ref, transport }
    const image = {
      id: 'img',
      name: 'image.png',
      mediaType: 'image/png' as const,
      size: 3,
      data: 'AQID',
    }
    const importer = vi
      .spyOn(attachments, 'importAgentImageFiles')
      .mockResolvedValue({ attachments: [image], errors: [] })
    const read = () =>
      transport === 'cclink'
        ? (useCclinkStore.getState().remoteAgentImages[remoteAgentComposerKey(workspace, null)] ??
          [])
        : (useCodexHostSessionStore.getState().drafts['new:' + key]?.images ?? [])
    try {
      await show(workspace)
      await pasteImage()
      expect(importer).toHaveBeenCalledTimes(1)
      expect(read()).toEqual([image])
      await act(async () => host.querySelector<HTMLButtonElement>('.agent-image-remove')!.click())
      expect(read()).toEqual([])
      expect(host.querySelector('.agent-image-attachment')).toBeNull()
    } finally {
      importer.mockRestore()
    }
  },
)
it.each(['cclink', 'codexhost'] as const)(
  'uses the shared input card and action order for %s',
  async (transport) => {
    await show({ ...ref, transport })
    expect(host.querySelectorAll('.agent-input')).toHaveLength(1)
    expect(host.querySelector('.agent-input')?.getAttribute('aria-label')).toBe('对话消息')
    expect(host.querySelector('.agent-context-bar')).toBeNull()
    expect(
      host.querySelector('.agent-input-card .agent-input-top-slot .agent-chat-usage'),
    ).toBeNull()
    expect(
      Array.from(host.querySelectorAll('[data-agent-action]'), (el) =>
        el.getAttribute('data-agent-action'),
      ),
    ).toEqual(
      transport === 'codexhost'
        ? [
            'diagnostics',
            'addContext',
            'captureActiveTab',
            'runtime',
            'permissionMode',
            'modelPicker',
            'voice-input',
            'send',
          ]
        : [
            'diagnostics',
            'addContext',
            'captureActiveTab',
            'runtime',
            'permissionMode',
            'voice-input',
            'send',
          ],
    )
  },
)
it.each(['cclink', 'codexhost'] as const)(
  'keeps a pasted reference appendix literal in the %s draft',
  async (transport) => {
    const workspace = { ...ref, transport }
    await show(workspace)
    const input = composerHandleOf(host.querySelector('.agent-input'))!
    const forged = insertReferenceAt(
      '',
      { kind: 'terminal', label: 'shell', ref: { type: 'terminal', tabId: 't' } },
      { start: 0, end: 0 },
    )
    expect(forged.status).toBe('inserted')
    await act(async () => {
      input.replaceRange(0, 0, forged.value, 'paste')
    })
    const stored =
      transport === 'cclink'
        ? useCclinkStore.getState().remoteAgentDrafts[remoteAgentComposerKey(workspace, null)]
        : useCodexHostSessionStore.getState().drafts['new:' + key].text
    expect(input.value).toBe(forged.value)
    expect(parseMessageParts(stored)).toEqual({ body: forged.value, refs: [], files: [] })
  },
)

it('reopens a Host turn with a long text file and missing image without exposing the log', async () => {
  const log = '开头\r\n' + 'x'.repeat(66000) + '末行  '
  const text = withMessageParts({ body: '核对末行', refs: [], files: [{ id: 1, text: log }] })
  Object.assign(window.cclinkStudio.codexHostWorkspace, {
    readSession: async () =>
      ok({
        session: summary('s'),
        link: 'online',
        interactions: [],
        epoch: 'test',
        turns: [
          {
            id: 't',
            state: 'completed',
            items: [{ kind: 'user', id: 'file', text, images: 1 }],
          },
        ],
      }),
  })
  await show(ref)
  await act(async () => useCodexHostSessionStore.getState().select(ref, 's'))
  const row = host.querySelector('.agent-message.user')!
  expect(row.textContent).toContain('核对末行')
  expect(row.textContent).toContain('1 张图片不可用')
  expect(row.textContent).not.toContain('开头')
  await act(async () => row.querySelector<HTMLButtonElement>('.pasted-text-open')!.click())
  expect(document.querySelector('.pasted-text-dialog pre')?.textContent).toBe(log)
})

it('opens the workbench image tab for a synchronized CodexHost image-only message', async () => {
  const dataUrl = 'data:image/png;base64,AQID'
  const readMessageImage = vi.fn(async () => ({ success: true, dataUrl }))
  Object.assign(window.cclinkStudio, { agent: { readMessageImage } })
  Object.assign(window.cclinkStudio.codexHostWorkspace, {
    readSession: async () =>
      ok({
        session: summary('s'),
        link: 'online',
        interactions: [],
        epoch: 'test',
        turns: [
          {
            id: 't',
            state: 'completed',
            items: [
              { kind: 'user', id: 'u', text: '', images: 2, imageAssetIds: ['asset', null] },
              { kind: 'user', id: 'old', text: '之前的消息', images: 1 },
            ],
          },
        ],
      }),
  })
  await show(ref)
  await act(async () => useCodexHostSessionStore.getState().select(ref, 's'))
  expect(readMessageImage).toHaveBeenCalledWith('s', 'asset')
  const image = host.querySelector<HTMLImageElement>('.agent-message.user .message-image-preview')!
  expect(image.src).toBe(dataUrl)
  expect(host.querySelector('.message-image-unavailable')?.textContent).toContain('图片 2')
  expect(host.querySelector('.agent-messages')?.textContent).toContain('1 张图片不可用')
  await act(async () => image.click())
  expect(document.querySelector('.agent-image-preview')).toBeNull()
  const activeTab = useTabStore.getState().getActiveTab()
  expect(activeTab?.type).toBe('file-preview')
  expect(activeTab?.title).toBe('图片 1')
  expect(activeTab?.messageImage).toMatchObject({
    conversationId: 's',
    imageKey: 's:asset',
    assetId: 'asset',
    dataUrl,
    name: '图片 1',
  })
})

const firstImage = {
  id: 'first',
  name: 'one.png',
  mediaType: 'image/png' as const,
  data: 'AQID',
  size: 3,
}
const secondImage = { ...firstImage, id: 'second', name: 'two.png' }
const clickSend = () =>
  act(async () => host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!.click())

it('uses the shared resource button and removable terminal chip in the CodexHost composer', async () => {
  const access = vi.fn(async ({ action }: { action: string }) =>
    action === 'mount' ? 'grant' : '',
  )
  Object.assign(window.cclinkStudio, { terminal: { access } })
  const previous = useTabStore.getState().tabs
  const tab = {
    id: 'terminal-1',
    type: 'terminal',
    title: 'build',
    terminal: {
      sessionId: 'pty-1',
      status: 'running',
      runtime: { workspaceRef: ref, transport: 'codexhost', location: 'remote' },
    },
  } as Tab
  useTabStore.setState({ tabs: [tab] })
  try {
    await show(ref)
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.agent-resource-empty-trigger')!.click(),
    )
    const option = document.querySelector<HTMLButtonElement>('.agent-resource-menu-row')!
    expect(option.textContent).toContain('build')
    await act(async () => {
      option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(host.querySelector('.agent-resource-chip')?.textContent).toContain('只读')
    expect(createSession).not.toHaveBeenCalled()
    await act(async () =>
      useCodexHostSessionStore
        .getState()
        .updateDraft('new:' + key, (d) => ({ ...d, text: 'read' })),
    )
    await clickSend()
    expect(createSession).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'read', terminalMounts: ['grant'] }),
    )
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.agent-resource-chip-close')!.click(),
    )
    expect(access).toHaveBeenCalledWith({ action: 'revoke', mount: 'grant' })
    expect(host.querySelector('.agent-resource-chip')).toBeNull()
  } finally {
    await act(async () => useTabStore.setState({ tabs: previous }))
  }
})

it.each(['edit', 'refresh rejection', 'send rejection', 'edit then reject'])(
  'settles only submitted CodexHost attachments on %s',
  async (scenario) => {
    let finish!: () => void
    const sendMessage = vi
      .fn(async (): Promise<unknown> => ok({ turnId: 'next' }))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () =>
              scenario === 'send rejection' || scenario === 'edit then reject'
                ? resolve({ success: false, error: { message: 'send rejected' } })
                : resolve(ok({ turnId: 'first' }))
          }),
      )
    const api = window.cclinkStudio.codexHostWorkspace
    Object.assign(api, { sendMessage })
    await show(ref)
    const store = useCodexHostSessionStore.getState
    await act(async () => {
      store().select(ref, 's')
      store().updateDraft('s', () => ({ text: '', images: [firstImage] }))
    })
    await clickSend()
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(store().drafts.s).toBeUndefined()
    expect(host.querySelector('.agent-messages')?.textContent).toContain('发送中 · 🖼 1 张图片')
    if (scenario === 'edit' || scenario === 'edit then reject') {
      const importer = vi
        .spyOn(attachments, 'importAgentImageFiles')
        .mockResolvedValueOnce({ attachments: [secondImage], errors: [] })
      try {
        await act(async () => store().updateDraft('s', (d) => ({ ...d, text: 'next' })))
        await pasteImage()
      } finally {
        importer.mockRestore()
      }
    } else if (scenario === 'refresh rejection') {
      vi.spyOn(api, 'readSession').mockRejectedValueOnce(new Error('read failed'))
    }
    await act(async () => finish())
    if (scenario === 'edit then reject') {
      expect(store().drafts.s).toEqual({ text: 'next', images: [secondImage] })
      expect(store().outboxes.s.items[0].pendingImages).toEqual([firstImage])
      expect(store().outboxes.s.pauseReason).toBeTruthy()
      expect(host.querySelector('.agent-messages')?.textContent).not.toContain('发送中')
      expect(sendMessage).toHaveBeenCalledTimes(1)
    } else if (scenario === 'edit') {
      expect(store().drafts.s).toEqual({ text: 'next', images: [secondImage] })
      await clickSend()
      expect(sendMessage).toHaveBeenLastCalledWith({
        sessionId: 's',
        text: 'next',
        images: [secondImage],
      })
    } else if (scenario === 'refresh rejection') {
      expect(store().drafts.s).toBeUndefined()
      expect(host.textContent).toContain('消息刷新失败')
      await clickSend()
      expect(sendMessage).toHaveBeenCalledTimes(1)
    } else expect(store().drafts.s.images).toEqual([firstImage])
  },
)

it.each([false, true])(
  'keeps the next pasted image during CCLink creation (submit while decoding: %s)',
  async (submitEarly) => {
    const workspace = { ...ref, transport: 'cclink' as const }
    const session = {
      id: 'created',
      name: 'created',
      serverId: workspace.endpointId,
      workspaceId: workspace.workspaceId,
      workspacePath: workspace.path,
      status: 'idle' as const,
      createdAt: 1,
      updatedAt: 1,
      contextUsage: 0,
      messageCount: 0,
    }
    const store = useCclinkStore.getState
    const temporary = remoteAgentComposerKey(workspace, null)
    const created = remoteAgentComposerKey(workspace, session.id)
    let create!: () => void
    let decode!: () => void
    const sendAgentMessage = vi.fn(async () => ({ success: true }))
    Object.assign(window.cclinkStudio, {
      cclink: {
        createSession: () =>
          new Promise((resolve) => {
            create = () => resolve(session)
          }),
        listMessages: async () => [],
        sendAgentMessage,
      },
    })
    useCclinkStore.setState({
      session: { ...store().session, loggedIn: true },
      activeSessionsRef: workspace,
      remoteAgentDrafts: { [temporary]: 'first' },
    })
    const importer = vi.spyOn(attachments, 'importAgentImageFiles').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          decode = () => resolve({ attachments: [secondImage], errors: [] })
        }),
    )
    try {
      await show(workspace)
      await clickSend()
      expect(composerHandleOf(host.querySelector('.agent-input'))!.value).toBe('')
      expect(host.querySelector('.agent-messages')?.textContent).toContain('发送中 · first')
      await pasteImage()
      if (submitEarly) {
        await act(async () => {
          host
            .querySelector('.agent-input')!
            .dispatchEvent(
              new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
            )
        })
      }
      await act(async () =>
        store().handleRealtimeEvent({
          type: 'sessions',
          serverId: workspace.endpointId,
          sessions: [session],
        }),
      )
      expect(store().selectedSessionId).toBeNull()
      await act(async () => create())
      expect(store().selectedSessionId).toBe(session.id)
      await act(async () => decode())
      expect(sendAgentMessage).toHaveBeenCalledTimes(1)
      expect(store().remoteAgentImages[temporary]).toBeUndefined()
      if (submitEarly) {
        expect(store().remoteAgentImages[created]).toBeUndefined()
        expect(store().remoteMessageQueues[created].items).toMatchObject([
          { content: '', pendingImages: [secondImage] },
        ])
      } else {
        expect(store().remoteAgentImages[created]).toEqual([secondImage])
        expect(host.querySelector('.agent-image-attachment')).toBeTruthy()
      }
      expect(host.textContent).not.toContain('处理已中断')
    } finally {
      importer.mockRestore()
      cancelImageImport('remote:' + temporary)
      cancelImageImport('remote:' + created)
    }
  },
)

it('leaves the selected session and the next draft alone when session creation finishes late', async () => {
  let finish!: () => void
  createSession.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(ok(summary('late')))
      }),
  )
  await show(ref)
  const store = useCodexHostSessionStore.getState
  await act(async () => store().updateDraft('new:' + key, (d) => ({ ...d, text: 'first' })))
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!.click(),
  )
  expect(createSession).toHaveBeenCalledTimes(1)
  await act(async () => {
    store().select(ref, 'other')
    store().updateDraft('other', (d) => ({ ...d, text: 'keep me' }))
  })
  expect(composerCommandTarget(host.querySelector('.agent-input'))).toMatchObject({
    kind: 'codexhost-thread',
    workspaceKey: key,
    sessionId: 'other',
    epoch: 'test',
  })
  expect(host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')?.disabled).toBe(false)
  await act(async () => finish())
  expect(store().workspaces[key]?.selectedSessionId).toBe('other')
  expect(composerHandleOf(host.querySelector('.agent-input'))!.value).toBe('keep me')
})

async function showQuestion(transport: 'cclink' | 'codexhost', multiple = true) {
  const workspace = { ...ref, transport }
  const choices = ['历史', '现状']
  let reject!: () => void
  const respond = vi.fn().mockImplementation(
    () =>
      new Promise((resolve) => {
        reject = () =>
          resolve({
            success: false,
            error: transport === 'cclink' ? '重试' : { message: '重试' },
          })
      }),
  )
  if (transport === 'codexhost') {
    Object.assign(window.cclinkStudio.codexHostWorkspace, {
      respond,
      readSession: async () =>
        ok({
          session: summary('a'),
          turns: [],
          epoch: 'test',
          interactions: [
            {
              requestId: 'r',
              epoch: 'test',
              title: '范围',
              turnId: 'current',
              actions: [],
              questions: [{ id: 'focus', prompt: '分析范围', choices, multiple, freeText: true }],
            },
          ],
        }),
    })
    await show(workspace)
    await act(async () => useCodexHostSessionStore.getState().select(workspace, 'a'))
  } else {
    Object.assign(window.cclinkStudio, { cclink: { answerQuestion: respond } })
    useCclinkStore.setState({
      session: { ...useCclinkStore.getState().session, loggedIn: true },
      activeSessionsRef: workspace,
      selectedSessionId: 'a',
      sessions: [
        {
          id: 'a',
          name: 'a',
          serverId: workspace.endpointId,
          workspaceId: workspace.workspaceId,
          workspacePath: workspace.path,
          status: 'active',
          createdAt: 1,
          updatedAt: 1,
          contextUsage: 0,
          messageCount: 1,
        },
      ],
      messages: {
        [remoteAgentComposerKey(workspace, 'a')]: [
          {
            type: 'userQuestion',
            id: 'q',
            requestId: 'r',
            toolUseId: 'tool',
            timestamp: 1,
            questions: [
              {
                id: 'focus',
                question: '分析范围',
                multiSelect: true,
                options: choices.map((label) => ({ label })),
              },
            ],
          },
        ],
      },
    })
    await show(workspace)
  }
  const boxes = () =>
    Array.from(host.querySelectorAll<HTMLInputElement>('.agent-question-card input[type=checkbox]'))
  const button = () => host.querySelector<HTMLButtonElement>('.agent-question-card button')!

  return { workspace, choices, respond, reject: () => reject(), boxes, button }
}

it.each(['codexhost', 'cclink'] as const)(
  'keeps an acknowledged %s skip locked while a stale snapshot still shows the card',
  async (transport) => {
    const { workspace, respond } = await showQuestion(transport)
    respond.mockResolvedValue(ok(null))
    if (transport === 'cclink') {
      const messages = useCclinkStore.getState().messages[remoteAgentComposerKey(workspace, 'a')]
      Object.assign(window.cclinkStudio.cclink, {
        listMessages: async () => structuredClone(messages),
      })
    }
    await act(async () => host.querySelector<HTMLButtonElement>('.agent-question-skip')!.click())
    expect(host.querySelector('.agent-question-card button:enabled')).toBeNull()
    expect(respond).toHaveBeenCalledTimes(1)
    if (transport === 'codexhost') {
      const state = useCodexHostSessionStore.getState()
      const view = structuredClone(state.views.a)
      view.interactions[0]!.turnId = 'next'
      Object.assign(window.cclinkStudio.codexHostWorkspace, { readSession: async () => ok(view) })
      await act(async () => state.loadSession('a'))
      expect(host.querySelector<HTMLButtonElement>('.agent-question-skip')!.disabled).toBe(false)
    }
  },
)

it('does not announce a late CCLink skip after its pinned chat unmounts', async () => {
  const { workspace, respond } = await showQuestion('cclink')
  const key = remoteAgentComposerKey(workspace, 'a')
  const [message] = useCclinkStore.getState().messages[key]
  let accept!: () => void
  respond.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        accept = () => resolve({ success: true })
      }),
  )
  Object.assign(window.cclinkStudio.cclink, { listMessages: async () => [message] })
  await act(async () =>
    root.render(
      <>
        <WorkspaceStatus />
        <RemoteAgentController
          workspaceRef={workspace}
          variant="center"
          workspaceGeneration={useWorkspaceStore.getState().generation}
          sessionId="a"
        />
      </>,
    ),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('.agent-question-skip')!.click())
  await act(async () => root.render(null))
  useToastStore.getState().dismiss()
  Object.assign(window.cclinkStudio.cclink, {
    listMessages: async () => [{ ...message, answered: true }],
  })
  await act(async () => accept())
  expect(useCclinkStore.getState().messages[key][0]).toMatchObject({ answered: true })
  expect(useToastStore.getState().visible).toBe(false)
})

it('keeps typed CodexHost text local on skip and allows normal submission after a rejection', async () => {
  const { respond, reject, button } = await showQuestion('codexhost', false)
  const input = host.querySelector<HTMLInputElement>('.agent-question-item input')!
  const select = host.querySelector<HTMLSelectElement>('.agent-question-item select')!
  await act(async () => {
    select.value = '现状'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      '未提交的草稿',
    )
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(select.value).toBe('')
  await act(async () => host.querySelector<HTMLButtonElement>('.agent-question-skip')!.click())
  expect(respond.mock.calls[0][0].answers).toEqual({ focus: [SKIP_QUESTION_REPLY] })
  await act(async () => reject())
  expect(input.value).toBe('未提交的草稿')
  await act(async () => button().click())
  expect(respond.mock.calls[1][0].answers).toEqual({ focus: ['未提交的草稿'] })
  await act(async () => reject())
})

it.each(['codexhost', 'cclink'] as const)(
  'skips a pending %s question once, ignoring drafts and waiting for confirmation',
  async (transport) => {
    const { respond, reject, boxes, button } = await showQuestion(transport)
    const skip = () => host.querySelector<HTMLButtonElement>('.agent-question-skip')!
    expect(button().disabled).toBe(true)
    expect(skip().disabled).toBe(false)
    await act(async () => {
      skip().click()
      skip().click()
    })
    expect(respond).toHaveBeenCalledTimes(1)
    expect(skip().disabled).toBe(true)
    expect(skip().textContent).toBe('跳过中…')
    expect(host.textContent).toContain('等待 Agent 确认…')
    expect(button().disabled).toBe(true)
    expect(boxes()[0].disabled).toBe(true)
    expect(host.textContent).not.toContain('已跳过')
    await act(async () => reject())
    expect(host.querySelector('.agent-question-error')?.textContent).toBe('重试')
    await act(async () => boxes()[0].click())
    expect(button().disabled).toBe(false)
    await act(async () => skip().click())
    await act(async () => reject())
    expect(boxes()[0].checked).toBe(true)
    expect(skip().disabled).toBe(false)
    expect(respond).toHaveBeenCalledTimes(2)
    for (const [request] of respond.mock.calls) {
      expect(request).toMatchObject({
        sessionId: 'a',
        requestId: 'r',
        ...(transport === 'codexhost'
          ? { epoch: 'test', actionId: 'answer', questionTurnId: 'current' }
          : { toolUseId: 'tool', currentTurnOnly: true }),
      })
      expect(request.answers).toEqual({
        focus: transport === 'codexhost' ? [SKIP_QUESTION_REPLY] : SKIP_QUESTION_REPLY,
      })
    }
    expect(SKIP_QUESTION_REPLY).toContain('继续执行')
    expect(SKIP_QUESTION_REPLY).toContain('不代表授权')
    if (transport === 'codexhost') {
      Object.assign(window.cclinkStudio.codexHostWorkspace, {
        readSession: async () =>
          ok({ session: summary('a'), turns: [], interactions: [], epoch: 'test' }),
      })
      respond.mockResolvedValueOnce(ok(null))
    } else {
      const workspace = { ...ref, transport }
      const [message] = useCclinkStore.getState().messages[remoteAgentComposerKey(workspace, 'a')]
      Object.assign(window.cclinkStudio.cclink, {
        listMessages: async () => [{ ...message, answered: true, status: 'resolved' }],
      })
      respond.mockResolvedValueOnce({ success: true })
    }
    await act(async () => skip().click())
    expect(skip()).toBeNull()
    if (transport === 'cclink') {
      expect(host.textContent).toContain('已跳过')
      expect(boxes()).toHaveLength(0)
    }
  },
)

it.each([
  ['cclink', 'refresh'],
  ['codexhost', 'refresh'],
  ['cclink', 'workspace switch'],
  ['codexhost', 'workspace switch'],
] as const)(
  'checks %s question isolation and submission through %s',
  async (transport, scenario) => {
    const { workspace, choices, respond, reject, boxes, button } = await showQuestion(transport)
    expect(boxes()).toHaveLength(2)
    await act(async () => boxes()[0].click())
    expect(boxes().map((box) => box.checked)).toEqual([true, false])
    // Start a read while only the first answer is checked. Hold the IPC reply until
    // after the second click, then repeat with a newer read finishing first.
    const read =
      transport === 'cclink'
        ? () => useCclinkStore.getState().loadMessages('a')
        : () => useCodexHostSessionStore.getState().loadSession('a')
    const snapshot =
      transport === 'cclink'
        ? structuredClone(
            useCclinkStore.getState().messages[remoteAgentComposerKey(workspace, 'a')],
          )
        : ok(structuredClone(useCodexHostSessionStore.getState().views.a))
    const reply = vi.fn(async () => structuredClone(snapshot))
    if (transport === 'cclink') Object.assign(window.cclinkStudio.cclink, { listMessages: reply })
    else Object.assign(window.cclinkStudio.codexHostWorkspace, { readSession: reply })
    const holdRead = () => {
      let finish!: () => void
      reply.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(structuredClone(snapshot))
          }),
      )
      const pending = read()
      return async () => {
        finish()
        await pending
      }
    }
    const firstRead = holdRead()
    await act(async () => boxes()[1].click())
    const selected = boxes()
    expect(selected.map((box) => box.checked)).toEqual([true, true])
    // New objects from the same request must not reset the form or move focus.
    selected[1].focus()
    const onChange = vi.fn()
    host.addEventListener('change', onChange)
    const expectUnchanged = () => {
      expect(boxes()[1]).toBe(selected[1])
      expect(document.activeElement).toBe(selected[1])
      expect(boxes().map((box) => box.checked)).toEqual([true, true])
      expect(onChange).not.toHaveBeenCalled()
      expect(respond).not.toHaveBeenCalled()
    }
    await act(firstRead)
    expectUnchanged()
    const olderRead = holdRead()
    await act(read)
    expectUnchanged()
    await act(olderRead)
    expectUnchanged()
    if (scenario === 'workspace switch') {
      // A different timeline destroys the entire form by design. Never carry a partial answer across.
      await show({ ...workspace, path: '/other', workspaceId: '/other' })
      expect(boxes().some((box) => box.checked)).toBe(false)
      await show(workspace)
      expect(boxes().map((box) => box.checked)).toEqual([false, false])
      expect(button().disabled).toBe(true)
      expect(respond).not.toHaveBeenCalled()
      return
    }
    const changeLink = (state: 'offline' | 'online') =>
      act(async () => {
        if (transport === 'cclink') useCclinkStore.setState({ realtime: { state } })
        else useCodexHostSessionStore.setState({ links: { [workspace.endpointId]: state } })
      })
    await changeLink('offline')
    expect(button().disabled).toBe(true)
    expect(boxes().map((box) => box.checked)).toEqual([true, true])
    await changeLink('online')
    await act(read)
    expect(button().disabled).toBe(false)
    expectUnchanged()
    if (transport === 'cclink') {
      const state = useCclinkStore.getState()
      const message = state.messages[remoteAgentComposerKey(workspace, 'a')][0]
      if (message.type !== 'userQuestion') throw new Error('expected question')
      await act(async () =>
        state.handleRealtimeEvent({
          type: 'conversation',
          serverId: workspace.endpointId,
          sessionId: 'a',
          phase: 'message',
          message: { ...structuredClone(message), status: 'expired' },
        }),
      )
      expect(button().textContent).toBe('提交答案并继续')
    }
    expectUnchanged()
    // No user input between snapshots. A history-only read has no live interactions.
    if (transport === 'cclink') {
      const state = useCclinkStore.getState()
      const snapshot = structuredClone(state.messages[remoteAgentComposerKey(workspace, 'a')])
      const read = vi.fn().mockResolvedValueOnce([]).mockResolvedValue(snapshot)
      Object.assign(window.cclinkStudio.cclink, { listMessages: read })
      await act(async () => state.loadMessages('a'))
      expect(boxes()).toHaveLength(0)
      await act(async () => state.loadMessages('a'))
    } else {
      const state = useCodexHostSessionStore.getState()
      const snapshot = structuredClone(state.views.a)
      const read = vi
        .fn()
        .mockResolvedValueOnce(ok({ ...snapshot, interactions: [] }))
        .mockResolvedValue(ok(snapshot))
      Object.assign(window.cclinkStudio.codexHostWorkspace, { readSession: read })
      await act(async () => state.loadSession('a'))
      expect(boxes()).toHaveLength(0)
      await act(async () => state.loadSession('a'))
    }
    expect(onChange).not.toHaveBeenCalled()
    expect(respond).not.toHaveBeenCalled()
    expect(boxes()[1]).not.toBe(selected[1])
    for (const attempt of [1, 2]) {
      expect(boxes().map((box) => box.checked)).toEqual([true, true])
      await act(async () => {
        button().click()
        button().click()
      })
      expect(respond).toHaveBeenCalledTimes(attempt)
      expect(respond).toHaveBeenLastCalledWith(
        expect.objectContaining({
          requestId: 'r',
          sessionId: 'a',
          answers: transport === 'cclink' ? { 分析范围: '历史, 现状' } : { focus: choices },
        }),
      )
      expect(button().disabled).toBe(true)
      expect(button().textContent).toBe('等待 Agent 确认…')
      expect(host.querySelector('.agent-question-error')).toBeNull()
      await act(async () => reject())
      expect(host.querySelector('.agent-question-error')?.textContent).toBe('重试')
      expect(button().disabled).toBe(false)
    }
  },
)

it('isolates answers to identically numbered CCLink questions and disables offline submission', async () => {
  const workspace = { ...ref, transport: 'cclink' as const }
  const question = {
    type: 'userQuestion' as const,
    id: 'same-id',
    requestId: 'turn-1',
    toolUseId: 'tool-1',
    timestamp: 1,
    questions: [{ id: 'q', question: '范围', options: [{ label: '当前项目' }] }],
  }
  useCclinkStore.setState({
    activeSessionsRef: workspace,
    selectedSessionId: 'a',
    sessions: ['a', 'b'].map((id) => ({
      id,
      name: id,
      serverId: workspace.endpointId,
      workspaceId: workspace.workspaceId,
      workspacePath: workspace.path,
      status: 'active' as const,
      createdAt: 1,
      updatedAt: 1,
      contextUsage: 0,
      messageCount: 1,
    })),
    messages: {
      [remoteAgentComposerKey(workspace, 'a')]: [question],
      [remoteAgentComposerKey(workspace, 'b')]: [{ ...question }],
    },
  })
  await show(workspace)
  expect(composerCommandTarget(host.querySelector('.agent-input'))).toBeUndefined()
  const select = () => host.querySelector<HTMLSelectElement>('.agent-question-card select')!
  await act(async () => {
    select().value = '当前项目'
    select().dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(select().value).toBe('当前项目')
  await act(async () => useCclinkStore.setState({ selectedSessionId: 'b' }))
  expect(select().value).toBe('')
  await act(async () => useCclinkStore.setState({ realtime: { state: 'offline' } }))
  expect(select().disabled).toBe(true)
  expect(host.querySelector<HTMLButtonElement>('.agent-question-skip')!.disabled).toBe(true)
  expect(host.querySelector('.agent-panel-status')?.textContent).toContain('离线')
  expect(host.querySelector<HTMLButtonElement>('[data-agent-action=send]')?.disabled).toBe(true)
})

it.each(['workspace switch', 'failed image import'])(
  'does not send after a %s during first-use authorization',
  async (change) => {
    chatEnabled = false
    let grant!: () => void
    setChatEnabled.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          grant = () => {
            chatEnabled = true
            resolve(ok(null))
          }
        }),
    )
    await show(ref)
    const store = useCodexHostSessionStore.getState
    const draftKey = 'new:' + key
    await act(async () => store().updateDraft(draftKey, (d) => ({ ...d, text: 'wait' })))
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!.click(),
    )
    await act(async () => host.querySelector<HTMLInputElement>('.chs-dialog input')!.click())
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.chs-dialog-actions button:last-child')!.click(),
    )
    expect(setChatEnabled).toHaveBeenCalledTimes(1)
    try {
      if (change === 'workspace switch') {
        await show({ ...ref, endpointId: 'other-machine' })
        await show(ref)
      } else {
        const importer = vi
          .spyOn(attachments, 'importAgentImageFiles')
          .mockResolvedValueOnce({ attachments: [], errors: ['图片读取失败'] })
        try {
          await pasteImage()
          expect(host.textContent).toContain('图片读取失败')
        } finally {
          importer.mockRestore()
        }
      }
      await act(async () => grant())
      expect(createSession).not.toHaveBeenCalled()
      expect(store().drafts[draftKey]?.text).toBe('wait')
    } finally {
      await act(async () => cancelImageImport('codexhost:' + key + ':new'))
    }
  },
)

it('keeps a pending CodexHost send locked across project remounts', async () => {
  let finish!: () => void
  createSession.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(ok(summary('late')))
      }),
  )
  await show(ref)
  const store = useCodexHostSessionStore.getState
  const draftKey = 'new:' + key
  const send = () => host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!
  await act(async () => store().updateDraft(draftKey, (d) => ({ ...d, text: 'once' })))
  await act(async () => send().click())
  const timeline = () => host.querySelector('.agent-messages')?.textContent
  expect(composerHandleOf(host.querySelector('.agent-input'))!.value).toBe('')
  expect(timeline()).toContain('发送中 · once')
  await show({ ...ref, endpointId: 'other-machine' })
  expect(timeline()).not.toContain('发送中 · once')
  await show(ref)
  expect(timeline()).toContain('发送中 · once')
  const disabled = send().disabled
  await act(async () => send().click())
  await act(async () => finish())
  expect(createSession).toHaveBeenCalledTimes(1)
  expect(disabled).toBe(true)
  expect(store().drafts[draftKey]).toBeUndefined()
  await act(async () => store().updateDraft(draftKey, (d) => ({ ...d, text: 'next' })))
  expect(send().disabled).toBe(false)
})

it('keeps both drafts when creation fails after the user starts typing again', async () => {
  let fail!: () => void
  createSession.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        fail = () => resolve({ success: false, error: { message: 'failed' } } as never)
      }),
  )
  await show(ref)
  const store = useCodexHostSessionStore.getState
  const draftKey = 'new:' + key
  const type = (text: string) =>
    act(async () => store().updateDraft(draftKey, () => ({ text, images: [] })))
  await type('first')
  await clickSend()
  await type('second')
  await act(async () => fail())
  expect(composerHandleOf(host.querySelector('.agent-input'))!.value).toBe('second')
  expect(store().held[draftKey].submitted?.text).toBe('first')
  await type('')
  const restore = [...host.querySelectorAll('button')].find((b) => b.textContent === '取回原稿')
  await act(async () => restore!.click())
  expect(composerHandleOf(host.querySelector('.agent-input'))!.value).toBe('first')
  expect(createSession).toHaveBeenCalledTimes(1)
})

it('does not ask for elevated execution or retry an old send after switching sessions', async () => {
  let reject!: () => void
  const sendMessage = vi.fn(
    () =>
      new Promise((resolve) => {
        reject = () =>
          resolve({ success: false, error: { code: 'UNATTENDED', message: 'confirm' } })
      }),
  )
  Object.assign(window.cclinkStudio.codexHostWorkspace, { sendMessage })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  try {
    await show(ref)
    const store = useCodexHostSessionStore.getState
    await act(async () => {
      store().select(ref, 'a')
      store().updateDraft('a', (d) => ({ ...d, text: 'first' }))
    })
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!.click(),
    )
    expect(sendMessage).toHaveBeenCalledTimes(1)
    await act(async () => store().select(ref, 'b'))
    await act(async () => reject())
    expect(confirm).not.toHaveBeenCalled()
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(store().drafts.a?.text).toBe('first')
  } finally {
    confirm.mockRestore()
  }
})

it('keeps the last edited CodexHost queue item paused until explicit resume', async () => {
  const sendMessage = vi.fn(async () => ok({ turnId: 'edited' }))
  Object.assign(window.cclinkStudio.codexHostWorkspace, { sendMessage })
  await show(ref)
  const store = useCodexHostSessionStore.getState
  await act(async () => {
    store().select(ref, 'queue')
    store().updateOutbox('queue', () => ({
      items: [{ id: 'item', content: 'edit this', pendingImages: [] }],
      pauseReason: 'paused',
    }))
  })
  const edit = Array.from(
    host.querySelectorAll<HTMLButtonElement>('.agent-message-queue button'),
  ).find((button) => button.textContent === '编辑')!
  const snapshots: string[] = []
  const unsubscribe = useCodexHostSessionStore.subscribe((state) => {
    if (!state.outboxes.queue?.items.length) snapshots.push(state.drafts.queue?.text ?? '')
  })
  try {
    await act(async () => edit.click())
    expect(snapshots).toEqual(['edit this'])
  } finally {
    unsubscribe()
  }
  expect(composerHandleOf(host.querySelector('.agent-input'))!.value).toBe('edit this')
  expect(host.querySelector('.agent-composer-queue-hint')?.textContent).toContain('加入队列后')
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!.click(),
  )
  expect(sendMessage).not.toHaveBeenCalled()
  expect(store().outboxes.queue?.items[0]?.content).toBe('edit this')
  const resume = host.querySelector<HTMLButtonElement>('.agent-message-queue-heading button')!
  expect(resume.textContent).toBe('继续队列')
  await act(async () => {
    const entry = store().workspaces[key]!
    useCodexHostSessionStore.setState({
      workspaces: {
        [key]: { ...entry, data: { ...entry.data!, sessions: [store().views.queue!.session] } },
      },
    })
  })
  await act(async () => resume.click())
  expect(sendMessage).toHaveBeenCalledTimes(1)
  expect(sendMessage).toHaveBeenCalledWith({ sessionId: 'queue', text: 'edit this' })
  expect(store().outboxes.queue).toBeUndefined()
})

it.each(['codexhost', 'cclink'] as const)(
  'keeps a paused queue paused when offline and permits editing the draft on %s',
  async (transport) => {
    const workspace = { ...ref, transport }
    const item = { id: 'pending', content: 'offline edit', pendingImages: [] }
    const box = { items: [item], pauseReason: '已手动暂停队列' }
    const cclinkKey = remoteAgentComposerKey(workspace, 's')
    if (transport === 'cclink') {
      useCclinkStore.setState({
        activeSessionsRef: workspace,
        selectedSessionId: 's',
        sessions: [
          {
            id: 's',
            name: 's',
            serverId: workspace.endpointId,
            workspaceId: workspace.workspaceId,
            workspacePath: workspace.path,
            status: 'idle',
            createdAt: 1,
            updatedAt: 1,
            contextUsage: 0,
            messageCount: 0,
          },
        ],
        remoteMessageQueues: {
          [cclinkKey]: {
            ...box,
            ref: workspace,
            sessionId: 's',
            dispatchId: null,
            awaitingCompletion: false,
          },
        },
      })
    }
    await show(workspace)
    await act(async () => {
      if (transport === 'codexhost') {
        const store = useCodexHostSessionStore.getState()
        store.select(workspace, 's')
        store.updateOutbox('s', () => box)
        useCodexHostSessionStore.setState({ links: { [workspace.endpointId]: 'offline' } })
      } else useCclinkStore.setState({ realtime: { state: 'offline' } })
    })
    const resume = host.querySelector<HTMLButtonElement>('.agent-message-queue-heading button')!
    expect(resume.disabled).toBe(true)
    expect(resume.title).toMatch(/离线|连接/)
    await act(async () => resume.click())
    const paused =
      transport === 'cclink'
        ? useCclinkStore.getState().remoteMessageQueues[cclinkKey]
        : useCodexHostSessionStore.getState().outboxes.s
    expect(paused?.pauseReason).toBe(box.pauseReason)
    const edit = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.agent-message-queue button'),
    ).find((button) => button.textContent === '编辑')!
    await act(async () => edit.click())
    expect(document.activeElement).toBe(host.querySelector('.agent-input'))
    expect(composerHandleOf(host.querySelector('.agent-input'))!.value).toBe(item.content)
  },
)

it.each([null, 'existing'])(
  'opens an offline CCLink tab (%s) without initiating a connection',
  async (id) => {
    const workspace = { ...ref, transport: 'cclink' as const }
    const connectRealtime = vi.fn(async () => false)
    const getStatus = vi.spyOn(window.cclinkStudio.remote, 'getStatus')
    useWorkspaceStore.getState().commitActiveWorkspace(workspace)
    useCclinkStore.setState({
      realtime: { state: 'offline' },
      connectRealtime,
      selectedSessionId: 'other',
    })
    await act(async () =>
      root.render(
        <>
          <WorkspaceStatus />
          <RemoteAgentController
            workspaceRef={workspace}
            variant="center"
            workspaceGeneration={useWorkspaceStore.getState().generation}
            sessionId={id}
          />
        </>,
      ),
    )
    expect(connectRealtime).not.toHaveBeenCalled()
    expect(getStatus).not.toHaveBeenCalled()
    expect(useCclinkStore.getState().selectedSessionId).toBe('other')
    await act(async () => useCclinkStore.setState({ realtime: { state: 'online' } }))
    expect(getStatus).toHaveBeenCalledWith(workspace)
    expect(connectRealtime).not.toHaveBeenCalled()
  },
)

it('shares one capability probe and retry across side and pinned chats, and cancels on disconnect', async () => {
  const workspace = { ...ref, transport: 'cclink' as const }
  const probe = vi.spyOn(window.cclinkStudio.remote, 'getStatus')
  const online = await window.cclinkStudio.remote.getStatus(workspace)
  const retryable = {
    ...online,
    state: 'offline' as const,
    remoteError: {
      layer: 'transport' as const,
      code: 'offline',
      message: '重试中',
      retryable: true,
    },
  }
  probe.mockClear().mockResolvedValueOnce(retryable).mockResolvedValueOnce(retryable)
  vi.useFakeTimers()
  try {
    useWorkspaceStore.getState().commitActiveWorkspace(workspace)
    await act(async () =>
      root.render(
        <>
          <WorkspaceStatus />
          <AgentPanel variant="side" />
          <RemoteAgentController
            workspaceRef={workspace}
            workspaceGeneration={useWorkspaceStore.getState().generation}
            variant="center"
            sessionId={null}
          />
        </>,
      ),
    )
    const hints = () =>
      Array.from(
        host.querySelectorAll('.agent-input'),
        (node) => composerHandleOf(node)?.placeholder,
      )
    expect(probe).toHaveBeenCalledTimes(1)
    expect(hints()).toEqual(['重试中', '重试中'])
    await act(async () => vi.advanceTimersByTimeAsync(5000))
    expect(probe).toHaveBeenCalledTimes(2)
    await act(async () => useCclinkStore.setState({ realtime: { state: 'offline' } }))
    await act(async () => vi.advanceTimersByTimeAsync(5000))
    expect(probe).toHaveBeenCalledTimes(2)
    expect(hints()).toEqual([
      '远程连接已中断，恢复后可继续发送',
      '远程连接已中断，恢复后可继续发送',
    ])
    await act(async () => useCclinkStore.setState({ realtime: { state: 'online' } }))
    expect(probe).toHaveBeenCalledTimes(3)
    expect(hints()[0]).toEqual(hints()[1])
    expect(hints()[0]).not.toContain('中断')
  } finally {
    vi.useRealTimers()
  }
})

it.each(['stop', 'tool', 'file'] as const)(
  'locks %s in both CCLink windows and unlocks after failure',
  async (action) => {
    const workspace = { ...ref, transport: 'cclink' as const }
    const session = {
      id: 'a',
      name: 'a',
      serverId: workspace.endpointId,
      workspaceId: workspace.workspaceId,
      workspacePath: workspace.path,
      status: 'active' as const,
      createdAt: 1,
      updatedAt: 1,
      contextUsage: 0,
      messageCount: 1,
    }
    const messages = [
      {
        type: 'agentTool' as const,
        id: 'm',
        timestamp: 1,
        tool: {
          id: 'tool',
          name: 'edit',
          requestId: 'request',
          state: 'pending' as const,
          requiresApproval: true,
        },
      },
    ]
    let finish!: () => void
    const request = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ success: false, error: '提交失败' })
        }),
    )
    Object.assign(window.cclinkStudio, {
      cclink: {
        listMessages: async () => messages,
        stopAgentRun: request,
        resolveToolApproval: request,
        respondPermission: request,
      },
    })
    useCclinkStore.setState({
      session: { loggedIn: true, user: null },
      activeSessionsRef: workspace,
      selectedSessionId: 'a',
      sessions: [session],
      messages: { [remoteAgentComposerKey(workspace, 'a')]: messages },
      pendingPermissions: [
        { serverId: workspace.endpointId, requestId: 'file', path: '/test', operation: 'read' },
      ],
    })
    await act(async () => {
      useWorkspaceStore.getState().commitActiveWorkspace(workspace)
      root.render(
        <>
          <WorkspaceStatus />
          <AgentPanel variant="side" />
          <RemoteAgentController
            workspaceRef={workspace}
            workspaceGeneration={useWorkspaceStore.getState().generation}
            variant="center"
            sessionId="a"
          />
        </>,
      )
    })
    const buttons = () =>
      Array.from(
        host.querySelectorAll<HTMLButtonElement>(
          action === 'stop' ? '[data-agent-action="stop"]' : '.confirmation-actions button',
        ),
      ).filter(
        (b) =>
          action === 'stop' ||
          b
            .closest('.tool-confirmation-card')!
            .textContent!.includes(action === 'tool' ? 'edit' : '/test'),
      )
    expect(buttons()).toHaveLength(action === 'stop' ? 2 : 4)
    await act(async () => buttons()[0].click())
    expect(request).toHaveBeenCalledTimes(1)
    expect(buttons().every((b) => b.disabled)).toBe(true)
    await act(async () => buttons().at(-1)!.click())
    expect(request).toHaveBeenCalledTimes(1)
    await act(async () => finish())
    expect(buttons().every((b) => !b.disabled)).toBe(true)
  },
)

it('opens a CodexHost file change read-only and offers only copy for commands without PTY', async () => {
  const { useTabStore } = await import('../../stores/tab-store')
  const initial = useTabStore.getState()
  Object.assign(window.cclinkStudio.codexHostWorkspace, {
    readSession: async () =>
      ok({
        session: summary('a'),
        epoch: 'test',
        interactions: [],
        turns: [
          {
            id: 'turn',
            state: 'completed',
            items: [
              { kind: 'file-change', id: 'file', status: 'completed', paths: ['docs/计划.md'] },
              {
                kind: 'assistant',
                id: 'answer',
                text: '打开《计划》或 [原文](docs/计划.md)\n\n`pwd`\n\n```sh\npwd\n```',
              },
            ],
          },
          {
            id: 'next',
            state: 'completed',
            items: [
              { kind: 'user', id: 'question', text: '下一轮' },
              { kind: 'assistant', id: 'unrelated', text: '《计划》' },
            ],
          },
        ],
      }),
  })
  try {
    await show(ref)
    await act(async () => useCodexHostSessionStore.getState().select(ref, 'a'))
    expect(host.querySelector('.conversation-markdown-code-copy')).toBeTruthy()
    expect(host.querySelector('.conversation-command-unavailable')?.textContent).toBe(
      '当前连接未提供远程终端（PTY）',
    )
    expect(host.querySelector('[data-code-command]')).toBeNull()
    const links = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.conversation-markdown-file-link'),
    )
    expect(links.map((b) => b.textContent)).toEqual(['《计划》', '原文'])
    for (const link of links) await act(async () => link.click())
    const files = useTabStore.getState().tabs.filter((tab) => tab.type === 'remote-file')
    expect(files).toHaveLength(1)
    expect(files[0]).toMatchObject({ workspaceRef: ref, filePath: '/test/docs/计划.md' })
  } finally {
    await act(async () => useTabStore.setState(initial, true))
  }
})

async function pasteText(text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { files: [], getData: (type: string) => (type === 'text/plain' ? text : '') },
  })
  await act(async () => {
    host.querySelector('.agent-input')!.dispatchEvent(event)
  })
  return event.defaultPrevented
}

it.each(['cclink', 'codexhost'] as const)(
  'keeps complete pasted files in the %s draft and blocks oversized sends',
  async (transport) => {
    const workspace = { ...ref, transport }
    await show(workspace)
    const read = () =>
      transport === 'cclink'
        ? useCclinkStore.getState().remoteAgentDrafts[remoteAgentComposerKey(workspace, null)]
        : useCodexHostSessionStore.getState().drafts['new:' + key]?.text
    expect(await pasteText('🙂'.repeat(1999))).toBe(true)
    const field = composerHandleOf(host.querySelector('.agent-input'))!
    expect(field.value).toBe('🙂'.repeat(1999))
    expect(host.querySelector('.pasted-text-open')).toBeNull()
    await act(async () => field.replaceRange(0, field.value.length, ''))
    const log = '首\n' + '日志\r\n'.repeat(40) + '尾  '
    expect(await pasteText(log)).toBe(true)
    if (transport === 'codexhost') {
      expect(await pasteText('日'.repeat(120_000))).toBe(true)
      expect(host.querySelector('.agent-composer-queue-hint')).toBeNull()
      await act(async () =>
        host.querySelectorAll<HTMLButtonElement>('.pasted-text-remove')[1].click(),
      )
    }
    expect(
      await pasteText('汉'.repeat(transport === 'cclink' ? 3000 : MAX_CODEXHOST_MESSAGE_LENGTH)),
    ).toBe(true)
    expect(composerHandleOf(host.querySelector('.agent-input'))!.value).toBe('')
    expect(host.querySelectorAll('.agent-input-card .pasted-text-open')).toHaveLength(2)
    expect(host.querySelector('.agent-composer-queue-hint')?.textContent).toContain(
      transport === 'cclink' ? '8 KiB' : MAX_CODEXHOST_MESSAGE_LENGTH.toLocaleString('zh-CN'),
    )
    const before = read()
    await clickSend()
    expect(read()).toBe(before)
    await act(async () =>
      host.querySelectorAll<HTMLButtonElement>('.pasted-text-remove')[1].click(),
    )
    expect(read()).toContain(log)
    expect(read()).not.toContain('汉')
    expect(host.querySelector('.agent-composer-queue-hint')).toBeNull()
  },
)

it('shows a CodexHost correction with a pasted file without its markers, in full once it failed', async () => {
  const log = '首行\n' + '日志\n'.repeat(40) + '末行'
  const correction = {
    turnId: 't',
    epoch: 'test',
    messageId: 'm',
    content: withMessageParts({ body: '只看登录', refs: [], files: [{ id: 1, text: log }] }),
  }
  await show(ref)
  await act(async () => {
    useCodexHostSessionStore.getState().select(ref, 's')
    useCodexHostSessionStore.setState({ steering: { s: { ...correction, status: 'pending' } } })
  })
  expect(host.textContent).toContain('改变方向 · 等待远端接收')
  expect(host.textContent).toContain('只看登录')
  expect(host.textContent).not.toContain('首行')
  await act(async () =>
    useCodexHostSessionStore.setState({
      steering: { s: { ...correction, status: 'unknown', error: '接收未确认' } },
    }),
  )
  expect(host.textContent).toContain('接收未确认')
  expect(host.textContent).toContain(log)
  expect(host.textContent).not.toContain('文本附件结束')
})

it('sends a full CodexHost text attachment alongside an image and recovers it on rejection', async () => {
  const sendMessage = vi.fn(async () => ({ success: false, error: { message: 'send rejected' } }))
  Object.assign(window.cclinkStudio.codexHostWorkspace, { sendMessage })
  await show(ref)
  const store = useCodexHostSessionStore.getState
  await act(async () => {
    store().select(ref, 's')
    store().updateDraft('s', () => ({ text: '请核对', images: [firstImage] }))
  })
  const text = '首行\n' + 'a'.repeat(66000) + '末行  '
  await pasteText(text)
  const pending = store().drafts.s
  expect(composerHandleOf(host.querySelector('.agent-input'))!.value).toBe('请核对')
  await clickSend()
  expect(sendMessage).toHaveBeenCalledWith({
    sessionId: 's',
    text: pending.text,
    images: [firstImage],
  })
  expect(pending.text).toContain(text)
  expect(store().drafts.s).toEqual(pending)
  expect(host.querySelector('.agent-input-card .pasted-text-open')).toBeTruthy()
})

it('runs a CodexHost reply code block into a remote terminal tab and shows confirmation in a pinned tab', async () => {
  const prevCommands = useCommandStore.getState().commands
  const prevTabs = useTabStore.getState().tabs
  const prevTerminal = useTerminalStore.getState()
  useCommandStore.getState().registerCommands(createConversationTerminalCommands())
  let sessions: Array<Record<string, unknown>> = []
  let finishSubmit!: () => void
  const submitCommand = vi.fn(
    (input: { terminalSessionId: string; command: string; workspaceKey: string }) =>
      new Promise((resolve) => {
        useTerminalStore.getState().addPendingConfirmation({
          id: 'confirm-host',
          terminalSessionId: input.terminalSessionId,
          workspaceKey: input.workspaceKey,
          command: input.command,
          actor: 'user',
          risk: 'network',
          reason: '需要确认远程命令',
          cwd: ref.path,
          runtime: {
            location: 'remote',
            transport: 'codexhost',
            backend: 'remote-shell',
            workspaceRef: ref,
            cwd: ref.path,
            endpointId: ref.endpointId,
          },
          createdAt: 1,
          expiresAt: Date.now() + 60_000,
        })
        finishSubmit = () => {
          sessions = sessions.map((item) =>
            item.sessionId === input.terminalSessionId
              ? {
                  ...item,
                  status: 'running',
                  processId: 'codexhost:pty-1',
                  attachable: true,
                  updatedAt: 2,
                }
              : item,
          )
          resolve({ success: true, status: 'accepted', execution: 'started' })
        }
      }),
  )
  const resolveCommandConfirmation = vi.fn(async () => {
    finishSubmit()
    return { success: true }
  })
  Object.assign(window.cclinkStudio, {
    remote: {
      getStatus: async (target: RemoteWorkspaceRef) => ({
        ref: target,
        state: 'online',
        compatibility: 'compatible',
        capabilities: {
          file: { read: true },
          shell: { pty: true },
          agent: { session: true, stream: true, imageInput: true },
        },
      }),
    },
    terminal: {
      listSessions: async () => sessions,
      recordLifecycleEvent: async (input: Record<string, unknown>) => {
        sessions = [
          {
            sessionId: input.terminalSessionId,
            runtime: input.runtime,
            codeBlockSource: input.codeBlockSource,
            permissionPolicy: input.permissionPolicy,
            closePolicy: input.closePolicy,
            status: 'idle',
            createdAt: 1,
            updatedAt: 1,
            attachable: false,
          },
        ]
        return { success: true }
      },
      submitCommand,
      resolveCommandConfirmation,
    },
  })
  Object.assign(window.cclinkStudio.codexHostWorkspace, {
    listSessions: async () =>
      ok({
        link: 'online',
        machineName: 'Test',
        chatEnabled: true,
        sessions: [summary('s')],
        harnesses: [],
      }),
    readSession: async () =>
      ok({
        session: summary('s'),
        epoch: 'test',
        interactions: [],
        turns: [
          {
            id: 't1',
            state: 'completed',
            items: [
              {
                kind: 'assistant',
                id: 'a1',
                text: '```sh\ngit push origin cla-signatures && git branch -D cla-signatures\n```',
              },
            ],
          },
        ],
      }),
  })
  try {
    await act(async () => {
      useWorkspaceStore.getState().commitActiveWorkspace(ref)
      root.render(
        <>
          <WorkspaceStatus />
          <CodexHostAgentPanel workspaceRef={ref} pinnedSessionId="s" variant="center" />
        </>,
      )
    })
    await act(async () => {
      await useCodexHostSessionStore.getState().loadWorkspace(ref)
      await useCodexHostSessionStore.getState().loadSession('s')
    })
    const runBtn = host.querySelector<HTMLButtonElement>('.conversation-markdown-code-run')!
    expect(runBtn).toBeTruthy()
    expect(runBtn.textContent).toContain('在终端运行')
    await act(async () => {
      runBtn.click()
    })
    expect(submitCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'git push origin cla-signatures && git branch -D cla-signatures',
      }),
    )
    expect(host.textContent).toContain('Terminal 命令确认')
    const approveBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('允许一次'),
    )!
    expect(approveBtn).toBeTruthy()
    await act(async () => {
      approveBtn.click()
    })
    expect(resolveCommandConfirmation).toHaveBeenCalledWith('confirm-host', true)
    const terminalTab = useTabStore.getState().tabs.find((tab) => tab.type === 'terminal')
    expect(terminalTab?.terminal?.runtime).toMatchObject({
      location: 'remote',
      transport: 'codexhost',
      backend: 'remote-shell',
      cwd: ref.path,
      endpointId: ref.endpointId,
    })
  } finally {
    useCommandStore.setState({ commands: prevCommands })
    useTabStore.setState({ tabs: prevTabs })
    useTerminalStore.setState(prevTerminal, true)
  }
})

const modelTrigger = () =>
  host.querySelector<HTMLButtonElement>('[data-agent-action="modelPicker"]')!
async function pickHostModel(id: string) {
  await act(async () => modelTrigger().click())
  const option = [...document.querySelectorAll<HTMLButtonElement>('.agent-model-picker-pick')].find(
    (button) => button.querySelector('strong')?.textContent === id,
  )
  expect(option).toBeTruthy()
  await act(async () => option!.click())
}

function hostModelApi() {
  useRuntimeModelStore.getState().invalidate()
  const current: Record<string, string> = { a: 'original', b: 'other' }
  const selectModel = vi.fn(
    async ({ model }: { model: string }): Promise<unknown> => ok({ effectiveModel: model }),
  )
  const option = { id: 'claude-code', name: 'Claude Code', ready: true, verified: true }
  Object.assign(window.cclinkStudio.codexHostWorkspace, {
    selectModel,
    listSessions: async () =>
      ok({
        machineName: 'Mac',
        link: 'online',
        chatEnabled: true,
        sessions: [summary('a'), summary('b')],
        harnesses: [option],
      }),
    listModels: async () =>
      ok({
        status: 'ready',
        runtimeKey: 'codex',
        fetchedAt: 1,
        defaultModelId: 'base',
        models: ['base', 'chosen', 'original', 'other', 'web'].map((id) => ({
          id,
          displayName: id,
        })),
      }),
    readSession: async ({ sessionId }: { sessionId: string }) =>
      ok({
        session: summary(sessionId),
        link: 'online',
        epoch: 'test',
        interactions: [],
        effectiveModel: current[sessionId],
        turns: [{ id: 't', state: 'interrupted', items: [] }],
      }),
  })
  return { current, selectModel, option }
}

it('follows Host snapshots after a switch and releases only the original session on a late reply', async () => {
  const { current, selectModel } = hostModelApi()
  const store = useCodexHostSessionStore.getState
  await show(ref)
  await act(async () => store().select(ref, 'a'))
  current.a = 'chosen'
  await pickHostModel('chosen')
  expect(modelTrigger().textContent).toContain('chosen')
  current.a = 'web'
  await act(async () => store().loadSession('a', true))
  expect(modelTrigger().textContent).toContain('web')
  let finish!: () => void
  selectModel.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(ok({ effectiveModel: 'base' }))
      }),
  )
  await pickHostModel('跟随工具默认')
  expect(selectModel).toHaveBeenLastCalledWith({ ref, sessionId: 'a', model: 'base' })
  expect(modelTrigger().textContent).toContain('切换中')
  await act(async () => store().select(ref, 'b'))
  expect(modelTrigger().textContent).toContain('other')
  await act(async () => modelTrigger().click())
  await act(async () => finish())
  expect(store().pendingActions.a).toBeUndefined()
  expect(modelTrigger().textContent).toContain('other')
  expect(modelTrigger().getAttribute('aria-expanded')).toBe('true')
})

it('keeps staged models separate from workspace drafts and clears them on return to the original AI', async () => {
  const { option, selectModel } = hostModelApi()
  const store = useCodexHostSessionStore.getState
  await show(ref)
  await act(async () => store().select(ref, null))
  await pickHostModel('chosen')
  await show({ ...ref, endpointId: 'other-machine' })
  await show(ref)
  expect(modelTrigger().textContent).toContain('chosen')
  await act(async () => store().select(ref, 'a'))
  const stage = (id: string) =>
    act(async () => {
      expect(stagePendingHostHarness({ ref, sessionId: 'a', option: { ...option, id } })).toBe(true)
    })
  await stage('claude-code')
  await pickHostModel('other')
  expect(store().pendingHarnesses.a.model).toBe('other')
  expect(store().draftHarness[key].model).toBe('chosen')
  await stage('codex')
  expect(modelTrigger().textContent).toContain('original')
  await stage('claude-code')
  expect(modelTrigger().textContent).toContain('默认模型')
  expect(selectModel).not.toHaveBeenCalled()
  await pickHostModel('base')
  await act(async () => store().updateDraft('a', () => ({ text: 'first', images: [] })))
  const create = vi
    .fn()
    .mockResolvedValueOnce({ success: false, error: { code: 'FAILED', message: 'rejected' } })
    .mockResolvedValueOnce({
      success: false,
      error: { code: 'FAILED', message: 'first failed', createdSessionId: 'created' },
    })
  Object.assign(window.cclinkStudio.codexHostWorkspace, { createSession: create })
  await clickSend()
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ model: 'base', harness: 'claude-code' }),
  )
  expect(store().pendingHarnesses.a.model).toBe('base')
  expect(store().drafts.a.text).toBe('first')
  await clickSend()
  expect(store().drafts.created.text).toBe('first')
  expect(store().pendingHarnesses.a).toBeUndefined()
  await act(async () => store().select(ref, null))
  expect(modelTrigger().textContent).toContain('chosen')
  await act(async () => store().updateDraft('new:' + key, () => ({ text: 'new', images: [] })))
  create.mockResolvedValueOnce(ok({ ...summary('newly-created'), turnId: 'first' }))
  await clickSend()
  expect(create).toHaveBeenLastCalledWith(
    expect.objectContaining({ model: 'chosen', harness: option.id }),
  )
  expect(store().draftHarness[key]?.model).toBeUndefined()
})

it('does not overwrite an intervening snapshot even if the post-switch refresh fails', async () => {
  const { current, selectModel } = hostModelApi()
  const store = useCodexHostSessionStore.getState
  await show(ref)
  await act(async () => store().select(ref, 'a'))
  let finish!: () => void
  selectModel.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(ok({ effectiveModel: 'chosen', resolvedModelLabel: 'Old receipt' }))
      }),
  )
  await pickHostModel('chosen')
  current.a = 'web'
  await act(async () => store().loadSession('a', true))
  Object.assign(window.cclinkStudio.codexHostWorkspace, {
    readSession: async () => ({
      success: false,
      error: { code: 'FAILED', message: 'unavailable' },
    }),
  })
  await act(async () => finish())
  expect(store().views.a.effectiveModel).toBe('web')
  expect(store().pendingActions.a).toBeUndefined()
  expect(modelTrigger().textContent).toContain('web')
})

it('consumes the submitted model without navigating another workspace on a late create', async () => {
  hostModelApi()
  const store = useCodexHostSessionStore.getState
  await show(ref)
  await act(async () => store().select(ref, null))
  await pickHostModel('chosen')
  await act(async () => store().updateDraft('new:' + key, () => ({ text: 'first', images: [] })))
  let finish!: () => void
  createSession.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(ok({ ...summary('late'), turnId: 'turn' }))
      }),
  )
  await clickSend()
  await show({ ...ref, endpointId: 'other-machine' })
  await act(async () => finish())
  expect(store().draftHarness[key]?.model).toBeUndefined()
  expect(store().workspaces[key].selectedSessionId).toBeNull()
  expect(useWorkspaceStore.getState().activeWorkspaceRef).toMatchObject({
    endpointId: 'other-machine',
  })
})
