// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useTabStore } from '../../stores/tab-store'
import { openRemoteConversationInWorkbench } from '../agent-conversations/conversation-workbench'
import { CodexHostAgentPanel } from './CodexHostAgentPanel'
import { useCodexHostSessionStore as host } from './codexhost-session-store'

vi.mock('./codexhost-session-store', async (original) => ({
  ...(await original<typeof import('./codexhost-session-store')>()),
  startCodexHostSessionSync: vi.fn(),
}))

it.each([true, false])(
  'binds the first receipt to the same tab, side selection unchanged if switched (switch=%s)',
  async (switched) => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    vi.stubGlobal('requestAnimationFrame', () => 0)
    const ref = remoteWorkspaceRef(
      { endpointId: 'demo', workspaceId: 'sample', path: '/sample' },
      'codexhost',
    )
    const key = workspaceRefKey(ref)!
    const session = {
      id: 'created',
      machineId: 'demo',
      title: '会话',
      workspacePath: ref.path,
      harness: switched ? 'cursor-cli' : 'codex',
      createdAt: 1,
      updatedAt: 1,
    }
    let resolve!: () => void
    const createSession = vi.fn(
      () =>
        new Promise((done) => {
          resolve = () => done({ success: true, value: { id: 'created', turnId: 'turn' } })
        }),
    )
    const data = { sessions: [], machineName: 'demo', chatEnabled: true, link: 'online' as const }
    const harnesses = [
      { id: 'codex', name: 'Codex', ready: true, verified: true },
      { id: 'cursor-cli', name: 'Cursor CLI', ready: true, verified: false },
    ]
    const confirm = vi.spyOn(window, 'confirm')
    Object.defineProperty(window, 'cclinkStudio', {
      configurable: true,
      value: {
        window: { focusRenderer: async () => {} },
        codexHostWorkspace: {
          createSession,
          listSessions: async () => ({
            success: true,
            value: {
              ...data,
              harnesses,
              sessions: createSession.mock.calls.length ? [session] : [],
            },
          }),
          readSession: async () => ({
            success: true,
            value: { session, turns: [], interactions: [], epoch: '1' },
          }),
        },
      },
    })
    const container = document.body.appendChild(document.createElement('div'))
    const root = createRoot(container)
    try {
      useWorkspaceStore.getState().commitActiveWorkspace(ref)
      host.setState({
        links: { demo: 'online' },
        workspaces: { [key]: { selectedSessionId: null, data } },
        drafts: { ['new:' + key]: { text: '草稿', images: [] } },
      })
      if (switched) {
        await act(async () => root.render(<CodexHostAgentPanel workspaceRef={ref} />))
        const click = (selector: string) =>
          act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
        await click('[data-agent-action="runtime"]')
        await click('[data-runtime-option="cursor-cli"]')
        await click('.handoff-actions button:first-child')
        expect(host.getState().draftHarness[key]).toBeUndefined()
        await click('[data-runtime-option="cursor-cli"]')
        await click('.handoff-actions button:last-child')
        expect(document.querySelector('.handoff')).toBeNull()
        expect(host.getState().draftHarness[key]?.id).toBe('cursor-cli')
        // The acknowledgement expired (another project was opened meanwhile): ask again.
        const send = () => container.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!
        const kept = host.getState().draftHarness[key]!
        await act(async () =>
          host.setState({
            draftHarness: { [key]: { ...kept, acknowledgedGeneration: undefined } },
          }),
        )
        expect(send().disabled).toBe(true)
        expect(container.textContent).toContain('请在算力位中重新确认')
        // A permission change cannot confirm an unverified AI on the user's behalf.
        const settings = useSettingsStore.getState().settings
        await act(async () =>
          useSettingsStore.setState({ settings: { ...settings, permissionMode: 'full' } }),
        )
        expect(send().disabled).toBe(true)
        await click('[data-agent-action="runtime"]')
        await click('[data-runtime-option="cursor-cli"]')
        await click('.handoff-actions button:last-child')
        expect(send().disabled).toBe(false)
        expect(createSession).not.toHaveBeenCalled()
        await act(async () => useSettingsStore.setState({ settings }))
        expect(send().disabled).toBe(true)
        await click('[data-agent-action="runtime"]')
        await click('[data-runtime-option="cursor-cli"]')
        await click('.handoff-actions button:last-child')
        expect(send().disabled).toBe(false)
      }
      await act(async () => {
        expect(openRemoteConversationInWorkbench(null, ref)).toBe(true)
      })
      const tabId = useTabStore.getState().activeTabId!
      function Tab() {
        const pinned = useTabStore(
          (state) => state.tabs.find((tab) => tab.id === tabId)?.remoteConversation,
        )
        return (
          <CodexHostAgentPanel
            variant="center"
            workspaceRef={ref}
            pinnedSessionId={pinned!.sessionId}
            tabId={tabId}
          />
        )
      }
      await act(async () => root.render(<Tab />))
      expect(createSession).not.toHaveBeenCalled()
      expect(container.querySelector('.agent-input')?.textContent).toBe('草稿')
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!.click(),
      )
      expect(createSession).toHaveBeenCalledTimes(1)
      expect(createSession).toHaveBeenCalledWith(
        expect.objectContaining({ harness: session.harness }),
      )
      expect(confirm).not.toHaveBeenCalled()
      if (switched)
        await act(async () =>
          host.setState({ workspaces: { [key]: { selectedSessionId: 'other', data } } }),
        )
      await act(async () => resolve())
      expect(useTabStore.getState().tabs).toMatchObject([
        { id: tabId, remoteConversation: { sessionId: 'created' } },
      ])
      expect(host.getState().workspaces[key].selectedSessionId).toBe(switched ? 'other' : 'created')
      expect(host.getState().draftHarness[key]).toBeUndefined()
      expect(container.querySelector('.agent-input')?.textContent).toBe('')
      expect(createSession).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => root.unmount())
      confirm.mockRestore()
      container.remove()
      host.setState(host.getInitialState(), true)
      useTabStore.setState(useTabStore.getInitialState(), true)
      useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
      Reflect.deleteProperty(window, 'cclinkStudio')
      vi.unstubAllGlobals()
    }
  },
)
