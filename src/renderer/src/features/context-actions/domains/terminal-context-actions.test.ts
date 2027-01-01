import { resumeTerminal, canAutoResume } from './terminal-context-actions'
import { insertComposerReference } from '../../agent-composer/insert-composer-reference'
import { remoteReferenceError } from '../../agent-conversations/payload'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_CODEXHOST_MESSAGE_LENGTH } from '@shared/codexhost-session'
import type { TerminalStatus, TerminalTabRef } from '@shared/terminal'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { remoteAgentComposerKey } from '@shared/cclink-runtime'
import type { Tab } from '../../../types'
import { parseMessageParts, withMessageParts } from '@shared/message-parts'
import {
  codexHostDraftKey,
  useCodexHostSessionStore,
} from '../../codexhost-workspace/codexhost-session-store'
import { useCclinkStore } from '../../../stores/cclink-store'
import { useTabStore } from '../../../stores/tab-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { registerTerminalContextSurface, terminalContextTarget } from '../terminal-context-surface'
import { createTabConversationCommands } from './tab-conversation-actions'
import { createTerminalContextCommands } from './terminal-context-actions'

function appendRemoteTerminalSelectionDraft(value: string, selectedText: string) {
  const result = insertComposerReference(
    value,
    {
      label: 'Terminal',
      kind: 'terminal',
      ref: { type: 'terminal', workspaceKey: 'remote', selectedText },
    },
    { start: 0, end: 0 },
    (v) => remoteReferenceError(v, [], 'remote', 'cclink'),
  )
  if (result.status === 'rejected') throw Error(result.reason)
  return result.value
}
const runtime: TerminalTabRef['runtime'] = {
  location: 'local',
  transport: 'local',
  backend: 'local-shell',
  workspaceRef: { kind: 'local', path: '/workspace' },
  cwd: '/workspace',
}

function terminal(status: TerminalStatus): TerminalTabRef {
  return {
    runtime,
    permissionPolicy: {
      mode: 'ask-risky-command',
      requireConfirmationFor: ['write', 'destructive', 'privileged', 'unknown'],
    },
    status,
    closePolicy: 'terminate-process',
    sessionId: 'terminal-session-old',
    auditLogId: 'terminal-audit-old',
    processId: status === 'running' ? 1234 : undefined,
  }
}

function setTerminalTab(status: TerminalStatus, terminalRuntime = runtime): void {
  const currentTerminal = { ...terminal(status), runtime: terminalRuntime }
  const tab: Tab = {
    id: 'terminal-tab',
    type: 'terminal',
    title: 'Terminal · workspace',
    icon: '⌨️',
    terminal: currentTerminal,
    terminalRecord: {
      sessionId: currentTerminal.sessionId!,
      runtime: terminalRuntime,
      status,
      createdAt: 1,
      updatedAt: 2,
      outputBuffer: [{ id: 'old-output', kind: 'stdout', text: 'old\n', timestamp: 2 }],
    },
  }
  useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
}

function target(status: TerminalStatus, workspaceKey = '/workspace', selectionText = '') {
  return {
    kind: 'terminal' as const,
    workspaceKey,
    tabId: 'terminal-tab',
    sessionId: 'terminal-session-old',
    selectionText,
    status,
  }
}

let unregisterTerminalSurface = (): void => undefined

function restartCommand() {
  return createTerminalContextCommands().find((command) => command.id === 'terminal.restart')!
}

beforeEach(() => {
  vi.restoreAllMocks()
  useCclinkStore.setState(useCclinkStore.getInitialState(), true)
  useWorkspaceStore.setState(
    { ...useWorkspaceStore.getInitialState(), activeWorkspaceRef: runtime.workspaceRef },
    true,
  )
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0)
    return 1
  })
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(),
    cclinkStudio: {
      dialog: {
        showMessageBox: vi.fn().mockResolvedValue({ response: 1 }),
      },
      terminal: {
        terminatePty: vi.fn().mockResolvedValue({ success: true }),
        recordLifecycleEvent: vi.fn().mockResolvedValue({ success: true }),
      },
    },
  })
})

afterEach(() => {
  unregisterTerminalSurface()
  unregisterTerminalSurface = () => undefined
  vi.unstubAllGlobals()
})

describe('terminal restart command', () => {
  it.each(['exited', 'error'] as const)(
    'restarts a final %s session with a new identity and without terminating it again',
    async (status) => {
      setTerminalTab(status)

      await restartCommand().action({ source: 'toolbar', target: target(status) })

      const restartedTab = useTabStore.getState().tabs[0]
      expect(window.cclinkStudio.dialog.showMessageBox).not.toHaveBeenCalled()
      expect(window.cclinkStudio.terminal.terminatePty).not.toHaveBeenCalled()
      expect(restartedTab.terminal).toMatchObject({
        runtime,
        status: 'idle',
        resumedFromSessionId: 'terminal-session-old',
      })
      expect(restartedTab.terminal?.sessionId).not.toBe('terminal-session-old')
      expect(restartedTab.terminal?.auditLogId).not.toBe('terminal-audit-old')
      expect(restartedTab.terminalRecord).toBeUndefined()
      expect(window.cclinkStudio.terminal.recordLifecycleEvent).toHaveBeenCalledTimes(1)
      expect(window.cclinkStudio.terminal.recordLifecycleEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          terminalSessionId: restartedTab.terminal?.sessionId,
          kind: 'created',
          message: '由工具栏重新启动',
        }),
      )
    },
  )

  it('confirms and terminates a running session before creating the replacement', async () => {
    setTerminalTab('running')

    await restartCommand().action({ source: 'context-menu', target: target('running') })

    const restartedTab = useTabStore.getState().tabs[0]
    expect(window.cclinkStudio.dialog.showMessageBox).toHaveBeenCalledOnce()
    expect(window.cclinkStudio.terminal.terminatePty).toHaveBeenCalledWith('terminal-session-old')
    expect(restartedTab.terminal?.sessionId).not.toBe('terminal-session-old')
    expect(window.cclinkStudio.terminal.recordLifecycleEvent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        terminalSessionId: 'terminal-session-old',
        kind: 'terminated',
        message: '由上下文菜单重启',
      }),
    )
    expect(window.cclinkStudio.terminal.recordLifecycleEvent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        terminalSessionId: restartedTab.terminal?.sessionId,
        kind: 'created',
        message: '由上下文菜单重新启动',
      }),
    )
  })

  it('keeps the current session when termination fails', async () => {
    setTerminalTab('running')
    vi.mocked(window.cclinkStudio.terminal.terminatePty).mockResolvedValueOnce({
      success: false,
      error: 'close failed',
    })

    await expect(
      restartCommand().action({ source: 'context-menu', target: target('running') }),
    ).rejects.toThrow('close failed')

    expect(useTabStore.getState().tabs[0].terminal?.sessionId).toBe('terminal-session-old')
    expect(window.cclinkStudio.terminal.recordLifecycleEvent).not.toHaveBeenCalled()
  })

  it('disables restart while the terminal is still initializing', () => {
    expect(
      restartCommand().enabled?.({ source: 'context-menu', target: target('starting') }),
    ).toEqual({
      enabled: false,
      reason: 'Terminal 正在启动',
    })
  })
})

describe('terminal selection shortcut', () => {
  it('leaves Ctrl+L to the shell outside macOS', () => {
    vi.stubGlobal('navigator', { platform: 'Linux x86_64' })
    const send = createTerminalContextCommands().find(
      (c) => c.id === 'terminal.sendSelectionToAgent',
    )!
    expect(send.shortcutPolicy).toBeUndefined()
  })

  it('rejects empty, changed and oversized selections without attaching a partial snapshot', () => {
    setTerminalTab('running')
    let text = ''
    unregisterTerminalSurface = registerTerminalContextSurface('terminal-session-old', {
      getSelectionText: () => text,
      copy: vi.fn(),
      paste: vi.fn(),
      clear: vi.fn(),
      openFind: vi.fn(),
      closeFind: vi.fn(),
    })
    const send = createTerminalContextCommands().find(
      (c) => c.id === 'terminal.sendSelectionToAgent',
    )!
    const capture = () => ({
      source: 'shortcut' as const,
      target: terminalContextTarget(useTabStore.getState().getActiveTab()!),
    })
    expect(send.enabled?.(capture())).toMatchObject({ enabled: false })
    text = 'first'
    const initial = capture()
    text = 'second'
    expect(() => send.action(initial)).toThrow('选区已变化')
    text = 'x'.repeat(8001)
    expect(() => send.action(capture())).toThrow('最多 8000 个字符')
    expect(window.dispatchEvent).not.toHaveBeenCalled()
  })
})

describe('terminal selection to remote Agent', () => {
  const remoteRef = remoteWorkspaceRef({
    endpointId: 'agent-1',
    workspaceId: 'workspace-1',
    path: '/workspace',
  })
  const remoteRuntime: TerminalTabRef['runtime'] = {
    location: 'remote',
    transport: 'cclink',
    backend: 'remote-shell',
    workspaceRef: remoteRef,
    endpointId: remoteRef.endpointId,
    cwd: remoteRef.path,
  }

  it('inserts a CCLink terminal into only the selected destination draft', async () => {
    const key = remoteAgentComposerKey(remoteRef, 'first')
    const other = remoteAgentComposerKey(remoteRef, 'other')
    useCclinkStore.setState({
      selectedSessionId: 'first',
      sessions: ['first', 'other'].map((id) => ({
        id,
        name: id,
        serverId: remoteRef.endpointId,
        workspaceId: remoteRef.workspaceId,
        workspacePath: remoteRef.path,
        status: 'idle' as const,
        createdAt: 1,
        updatedAt: 1,
        contextUsage: 0,
        messageCount: 0,
      })),
      remoteAgentDrafts: { [key]: '原稿', [other]: '目标' },
    })
    setTerminalTab('running', remoteRuntime)
    useWorkspaceStore.setState({ activeWorkspaceRef: remoteRef, generation: 1 })
    await createTabConversationCommands()
      .find((c) => c.id === 'workbench.sendTabToOtherConversation')!
      .action({
        source: 'context-menu',
        target: {
          kind: 'tab',
          workspaceKey: workspaceRefKey(remoteRef),
          tabId: 'terminal-tab',
          tabType: 'terminal',
        },
        inputValue: 'other',
      })
    const { remoteAgentDrafts, remoteTerminalMounts } = useCclinkStore.getState()
    expect(remoteAgentDrafts[key]).toBe('原稿')
    expect(parseMessageParts(remoteAgentDrafts[other]).body).toContain('目标')
    expect(parseMessageParts(remoteAgentDrafts[other]).refs[0].ref.tabId).toBe('terminal-tab')
    expect(remoteTerminalMounts).toEqual({})
  })

  it.each([null, 'selected'])(
    'adds output to the visible remote draft (%s) without disturbing its attachments or other sessions',
    (sessionId) => {
      const selectionText = 'Active: active (running)\nMain PID: 774295'
      const workspaceKey = workspaceRefKey(remoteRef)!
      const key = remoteAgentComposerKey(remoteRef, sessionId)
      const other = remoteAgentComposerKey(remoteRef, 'other')
      const files = [{ id: 1, text: '第一行\r\n'.repeat(40) + '末行  ' }]
      useCclinkStore.setState({
        selectedSessionId: sessionId,
        sessions: sessionId
          ? ['other', sessionId].map((id) => ({
              id,
              name: id,
              serverId: remoteRef.endpointId,
              workspaceId: remoteRef.workspaceId,
              workspacePath: remoteRef.path,
              status: 'idle' as const,
              createdAt: 1,
              updatedAt: 1,
              contextUsage: 0,
              messageCount: 0,
            }))
          : [],
        remoteAgentDrafts: {
          [key]: withMessageParts({ body: '分析', refs: [], files }),
          [other]: '另一份草稿',
        },
      })
      setTerminalTab('running', remoteRuntime)
      useWorkspaceStore.setState({ activeWorkspaceRef: remoteRef, generation: 1 })
      unregisterTerminalSurface = registerTerminalContextSurface('terminal-session-old', {
        getSelectionText: () => selectionText,
        copy: vi.fn(),
        paste: vi.fn(),
        clear: vi.fn(),
        openFind: vi.fn(),
        closeFind: vi.fn(),
      })

      const command = createTerminalContextCommands().find(
        (item) => item.id === 'terminal.sendSelectionToAgent',
      )!
      command.action({
        source: 'context-menu',
        target: target('running', workspaceKey, selectionText),
      })

      const drafts = useCclinkStore.getState().remoteAgentDrafts
      expect(parseMessageParts(drafts[key])).toEqual({
        refs: [
          expect.objectContaining({
            ref: expect.objectContaining({ selectedText: selectionText }),
          }),
        ],
        body: expect.stringContaining('[引用1: Terminal 选区]'),
        files,
      })
      expect(drafts[other]).toBe('另一份草稿')
      expect(drafts[workspaceKey]).toBeUndefined()
      expect(window.dispatchEvent).toHaveBeenCalledOnce()
    },
  )

  it.each(['workspace-2', remoteRef.workspaceId])(
    'rejects a different path even if the workspace ID is reused (%s)',
    (workspaceId) => {
      const selectionText = 'do not cross workspaces'
      const workspaceKey = workspaceRefKey(remoteRef)!
      setTerminalTab('running', remoteRuntime)
      useWorkspaceStore.setState({
        activeWorkspaceRef: remoteWorkspaceRef({
          endpointId: 'agent-1',
          workspaceId,
          path: '/other',
        }),
        generation: 2,
      })
      unregisterTerminalSurface = registerTerminalContextSurface('terminal-session-old', {
        getSelectionText: () => selectionText,
        copy: vi.fn(),
        paste: vi.fn(),
        clear: vi.fn(),
        openFind: vi.fn(),
        closeFind: vi.fn(),
      })
      const command = createTerminalContextCommands().find(
        (item) => item.id === 'terminal.sendSelectionToAgent',
      )!

      expect(() =>
        command.action({
          source: 'context-menu',
          target: target('running', workspaceKey, selectionText),
        }),
      ).toThrow('当前远程 Agent 已切换到其他项目')
      expect(useCclinkStore.getState().remoteAgentDrafts).toEqual({})
    },
  )

  describe('CodexHost', () => {
    const hostRef = { ...remoteRef, transport: 'codexhost' as const }
    const selectionText = 'FAIL src/a.test.ts'
    const image = { id: 'i', name: 'a.png', mediaType: 'image/png' as const, data: 'AA', size: 1 }
    function add(source: 'shortcut' | 'context-menu' = 'shortcut'): void {
      setTerminalTab('running', { ...remoteRuntime, transport: 'codexhost', workspaceRef: hostRef })
      unregisterTerminalSurface = registerTerminalContextSurface('terminal-session-old', {
        getSelectionText: () => selectionText,
        copy: vi.fn(),
        paste: vi.fn(),
        clear: vi.fn(),
        openFind: vi.fn(),
        closeFind: vi.fn(),
      })
      const command = createTerminalContextCommands().find(
        (item) => item.id === 'terminal.sendSelectionToAgent',
      )!
      const context = {
        source,
        target: target('running', workspaceRefKey(hostRef)!, selectionText),
      }
      expect(command.enabled?.(context)).toBe(true)
      void command.action(context)
    }
    function select(selectedSessionId: string | null): void {
      useCodexHostSessionStore.setState({
        workspaces: {
          [workspaceRefKey(hostRef)!]: {
            selectedSessionId,
            data: {
              machineName: 'Host',
              chatEnabled: true,
              link: 'online',
              sessions: [
                {
                  id: 'selected',
                  machineId: hostRef.endpointId,
                  workspacePath: hostRef.path,
                  harness: 'codex',
                  title: 'test',
                  createdAt: 1,
                  updatedAt: 1,
                },
              ],
            },
          },
        },
      })
    }
    beforeEach(() => {
      useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
      useWorkspaceStore.setState({ activeWorkspaceRef: hostRef, generation: 1 })
    })

    it('inserts a CCLink terminal into only the selected destination draft', async () => {
      const key = remoteAgentComposerKey(remoteRef, 'first')
      const other = remoteAgentComposerKey(remoteRef, 'other')
      useCclinkStore.setState({
        selectedSessionId: 'first',
        sessions: ['first', 'other'].map((id) => ({
          id,
          name: id,
          serverId: remoteRef.endpointId,
          workspaceId: remoteRef.workspaceId,
          workspacePath: remoteRef.path,
          status: 'idle' as const,
          createdAt: 1,
          updatedAt: 1,
          contextUsage: 0,
          messageCount: 0,
        })),
        remoteAgentDrafts: { [key]: '原稿', [other]: '目标' },
      })
      setTerminalTab('running', remoteRuntime)
      useWorkspaceStore.setState({ activeWorkspaceRef: remoteRef, generation: 1 })
      await createTabConversationCommands()
        .find((c) => c.id === 'workbench.sendTabToOtherConversation')!
        .action({
          source: 'context-menu',
          target: {
            kind: 'tab',
            workspaceKey: workspaceRefKey(remoteRef),
            tabId: 'terminal-tab',
            tabType: 'terminal',
          },
          inputValue: 'other',
        })
      const { remoteAgentDrafts, remoteTerminalMounts } = useCclinkStore.getState()
      expect(remoteAgentDrafts[key]).toBe('原稿')
      expect(parseMessageParts(remoteAgentDrafts[other]).body).toContain('目标')
      expect(parseMessageParts(remoteAgentDrafts[other]).refs[0].ref.tabId).toBe('terminal-tab')
      expect(remoteTerminalMounts).toEqual({})
    })

    it.each([null, 'selected'])(
      'inserts the selection without a persistent grant (%s)',
      (sessionId) => {
        select(sessionId)
        const key = codexHostDraftKey(hostRef, sessionId)
        const other = { text: '另一份草稿', images: [] }
        useCodexHostSessionStore.setState({
          drafts: { [key]: { text: '分析', images: [image] }, other },
        })
        add(sessionId ? 'context-menu' : 'shortcut')
        const { drafts, outboxes, terminalMounts } = useCodexHostSessionStore.getState()
        expect(Object.keys(terminalMounts)).toEqual([])
        const parts = parseMessageParts(drafts[key].text)
        expect(parts.refs).toMatchObject([
          {
            kind: 'terminal',
            label: 'Terminal 选区',
            ref: { tabId: 'terminal-tab', selectedText: selectionText },
          },
        ])
        expect(parts.refs[0].ref).not.toHaveProperty('terminalMount')
        expect(terminalMounts[key]).toBeUndefined()
        expect(parts.body).toBe('[引用1: Terminal 选区]分析')
        expect(drafts[key].images).toEqual([image])
        expect(drafts.other).toBe(other)
        expect(outboxes).toEqual({})
        expect(useCclinkStore.getState().remoteAgentDrafts).toEqual({})
      },
    )

    it('does not write before the session is known, or from another project', () => {
      expect(add).toThrow('仍在读取')
      unregisterTerminalSurface()
      select('selected')
      useWorkspaceStore.setState({ activeWorkspaceRef: { ...hostRef, path: '/other' } })
      expect(add).toThrow('已切换到其他项目')
      expect(useCodexHostSessionStore.getState().drafts).toEqual({})
    })

    it('rejects vanished sessions and does not attach to a different draft', () => {
      select('stale')
      expect(add).toThrow('会话已失效')
      expect(useCodexHostSessionStore.getState().terminalMounts).toEqual({})
    })

    it('uses the CodexHost message limit and leaves the draft alone beyond it', () => {
      select('selected')
      const drafts = { selected: { text: 'x'.repeat(20_000), images: [] } }
      useCodexHostSessionStore.setState({ drafts })
      add()
      expect(
        parseMessageParts(useCodexHostSessionStore.getState().drafts.selected.text).refs[0].ref
          .selectedText,
      ).toBe(selectionText)
      unregisterTerminalSurface()
      const full = { selected: { text: 'x'.repeat(MAX_CODEXHOST_MESSAGE_LENGTH - 10), images: [] } }
      useCodexHostSessionStore.setState({ drafts: full })
      expect(add).toThrow(`${MAX_CODEXHOST_MESSAGE_LENGTH} 个字符`)
      expect(useCodexHostSessionStore.getState().drafts).toBe(full)
    })
  })

  it('adds the selection to the question and keeps pasted attachments intact', () => {
    const files = [{ id: 1, text: '日志\r\n'.repeat(40) + '末行  ' }]
    for (const body of ['', '检查']) {
      const draft = parseMessageParts(
        appendRemoteTerminalSelectionDraft(
          withMessageParts({ body, refs: [], files }),
          'npm test\n',
        ),
      )
      expect(draft.files).toEqual(files)
      expect(draft.body.endsWith(body)).toBe(true)
      expect(draft.refs[0].ref.selectedText).toBe('npm test\n')
    }
  })

  it('rejects a selection that would exceed the remote message byte limit', () => {
    const draft = withMessageParts({
      body: '',
      refs: [],
      files: [{ id: 1, text: '汉'.repeat(2650) }],
    })
    expect(() => appendRemoteTerminalSelectionDraft(draft, '错'.repeat(100))).toThrow(
      '超过远程消息 8 KiB 限制',
    )
    expect(() => appendRemoteTerminalSelectionDraft('', '错'.repeat(3_000))).toThrow(
      '超过远程消息 8 KiB 限制',
    )
  })
})

it('resumes a code block as a fresh interactive PTY without resubmitting the command', async () => {
  setTerminalTab('exited')
  const tab = useTabStore.getState().getActiveTab()!
  const codeBlockSource = { conversationId: 'c', messageId: 'm', line: 1, contentIndex: 0 }
  useTabStore.getState().updateTabTerminal(tab.id, { ...tab.terminal!, codeBlockSource })
  await restartCommand().action({ source: 'toolbar', target: target('exited') })
  const next = useTabStore.getState().getActiveTab()!.terminal!
  expect(next.codeBlockSource).toBeUndefined()
  expect(next.resumedFromSessionId).toBe(tab.terminal?.sessionId)
  expect(next.sessionId).not.toBe(tab.terminal?.sessionId)
  expect(window.cclinkStudio.terminal.recordLifecycleEvent).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'created', codeBlockSource: undefined }),
  )
})

it('auto resumes only the active app-ended local tab once, even after a failed attempt', async () => {
  setTerminalTab('exited')
  const tab = useTabStore.getState().getActiveTab()!
  const record = { ...tab.terminalRecord!, endedByApp: true as const }
  expect(canAutoResume(tab.terminalRecord!)).toBe(false)
  for (const hostId of ['ssh', 'android:serial', 'colab:host'])
    expect(canAutoResume({ ...record, runtime: { ...runtime, hostId } })).toBe(false)
  expect(
    canAutoResume({
      ...record,
      codeBlockSource: { conversationId: 'c', messageId: 'm', line: 0, contentIndex: 0 },
    }),
  ).toBe(false)
  expect(
    canAutoResume({ ...record, runtime: { ...runtime, location: 'remote', transport: 'cclink' } }),
  ).toBe(false)
  const resume = () => resumeTerminal(record, { auto: true, tabId: tab.id })
  setTerminalTab('running')
  await resume()
  setTerminalTab('exited', { ...runtime, hostId: 'different-host' })
  await resume()
  setTerminalTab('exited')
  useTabStore.setState({ activeTabId: null })
  await resume()
  expect(window.cclinkStudio.terminal.recordLifecycleEvent).not.toHaveBeenCalled()
  useTabStore.setState({ activeTabId: tab.id })
  await Promise.all([resume(), resume()])
  expect(useTabStore.getState().getActiveTab()?.terminal?.resumedFromSessionId).toBe(
    record.sessionId,
  )
  const next = useTabStore.getState().getActiveTab()!.terminal!
  useTabStore.getState().updateTabTerminal(tab.id, { ...next, status: 'error' })
  await resumeTerminal(
    { ...record, sessionId: next.sessionId!, status: 'error', endedByApp: undefined },
    { auto: true, tabId: tab.id },
  )
  setTerminalTab('exited')
  await resume()
  expect(window.cclinkStudio.terminal.recordLifecycleEvent).toHaveBeenCalledTimes(1)
})

it('starts without history after a two-second termination timeout', async () => {
  vi.useFakeTimers()
  try {
    setTerminalTab('running')
    vi.mocked(window.cclinkStudio.terminal.terminatePty).mockImplementationOnce(
      () => new Promise(() => {}),
    )
    const pending = restartCommand().action({ source: 'toolbar', target: target('running') })
    await vi.advanceTimersByTimeAsync(2000)
    await pending
    const next = useTabStore.getState().getActiveTab()?.terminal
    expect(next?.sessionId).not.toBe('terminal-session-old')
    expect(next?.resumedFromSessionId).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it('does not block a confirmed restart on the additional audit receipt', async () => {
  setTerminalTab('running')
  vi.mocked(window.cclinkStudio.terminal.recordLifecycleEvent).mockImplementationOnce(
    () => new Promise(() => {}),
  )
  await restartCommand().action({ source: 'toolbar', target: target('running') })
  expect(useTabStore.getState().getActiveTab()?.terminal?.resumedFromSessionId).toBe(
    'terminal-session-old',
  )
})
