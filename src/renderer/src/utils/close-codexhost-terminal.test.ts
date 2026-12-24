import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TerminalControl } from '@shared/terminal'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../stores/tab-store'
import { useTerminalStore } from '../stores/terminal-store'
import { useWorkspaceStore } from '../stores/workspace-store'
import { closeTabWithDraftPolicy } from './close-tab'
import { buildTerminalTabDraft } from './terminal-tab'

vi.mock('../features/tab-recovery/tab-recovery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../features/tab-recovery/tab-recovery')>()),
  captureTabsBeforeClose: () => ({ entries: new Map() }),
  recordClosedTabs: vi.fn(),
}))

const ref = remoteWorkspaceRef(
  { endpointId: 'host-1', workspaceId: 'ws-1', path: '/remote/repo' },
  'codexhost',
)
const showMessageBox = vi.fn()
const terminatePty = vi.fn()
const recordLifecycleEvent = vi.fn()
const closeTab = vi.fn()
const previousWorkspace = useWorkspaceStore.getState()
const previousTabs = useTabStore.getState()
let sessionId = ''

function control(value: TerminalControl) {
  useTerminalStore
    .getState()
    .appendExecutionEvent({ kind: 'control', sessionId, control: value, timestamp: 1 })
}

beforeEach(() => {
  vi.resetAllMocks()
  showMessageBox.mockResolvedValue({ response: 0 })
  terminatePty.mockResolvedValue({ success: true })
  recordLifecycleEvent.mockResolvedValue({ success: true })
  vi.stubGlobal('window', {
    cclinkStudio: {
      dialog: { showMessageBox },
      terminal: { terminatePty, recordLifecycleEvent },
    },
  })
  const { forceNew: _forceNew, ...draft } = buildTerminalTabDraft(ref)
  sessionId = draft.terminal.sessionId!
  useTerminalStore.setState({ accessBySessionId: {} })
  useWorkspaceStore.setState({ activeWorkspaceRef: ref })
  useTabStore.setState({
    tabs: [
      {
        ...draft,
        id: 'terminal-tab',
        workspaceRef: ref,
        terminal: { ...draft.terminal, status: 'running' },
      },
    ],
    activeTabId: 'terminal-tab',
    closeTab,
  })
})

afterEach(() => {
  useTabStore.setState(previousTabs, true)
  useWorkspaceStore.setState(previousWorkspace, true)
  vi.unstubAllGlobals()
})

it('terminates a writable terminal after confirmation', async () => {
  control('writable')
  expect(await closeTabWithDraftPolicy('terminal-tab')).toBe(true)
  expect(terminatePty).toHaveBeenCalledWith(sessionId)
  expect(closeTab).toHaveBeenCalledWith('terminal-tab')
})

it('releases a read-only view without claiming the process was terminated', async () => {
  control('readonly')
  expect(await closeTabWithDraftPolicy('terminal-tab')).toBe(true)
  expect(terminatePty).toHaveBeenCalledWith({ terminalSessionId: sessionId, viewOnly: true })
  expect(showMessageBox.mock.calls[0][0].buttons).toEqual(['关闭视图', '取消'])
  expect(recordLifecycleEvent.mock.calls[0][0].message).not.toContain('终止')
})

it('keeps a read-only tab when the user cancels', async () => {
  control('readonly')
  showMessageBox.mockResolvedValue({ response: 1 })
  expect(await closeTabWithDraftPolicy('terminal-tab')).toBe(false)
  expect(terminatePty).not.toHaveBeenCalled()
  expect(closeTab).not.toHaveBeenCalled()
})

it('keeps the tab while disconnected or when termination is not confirmed', async () => {
  control('reconnecting')
  expect(await closeTabWithDraftPolicy('terminal-tab')).toBe(false)
  expect(terminatePty).not.toHaveBeenCalled()

  control('writable')
  terminatePty.mockResolvedValueOnce({ success: false, error: 'timeout' })
  expect(await closeTabWithDraftPolicy('terminal-tab')).toBe(false)
  terminatePty.mockRejectedValueOnce(new Error('disconnected'))
  expect(await closeTabWithDraftPolicy('terminal-tab')).toBe(false)
  expect(closeTab).not.toHaveBeenCalled()
})

it.each([
  ['writable', true],
  ['readonly', false],
] as const)(
  'handles a terminal that becomes %s while its close is being confirmed',
  async (next, closes) => {
    showMessageBox.mockImplementationOnce(async () => {
      control(next)
      return { response: 0 }
    })
    expect(await closeTabWithDraftPolicy('terminal-tab')).toBe(closes)
    expect(terminatePty).toHaveBeenCalledTimes(closes ? 1 : 0)
    expect(closeTab).toHaveBeenCalledTimes(closes ? 1 : 0)
  },
)

it('does not kill a process when control arrives during a view-only confirmation', async () => {
  control('readonly')
  showMessageBox.mockImplementationOnce(async () => {
    control('writable')
    return { response: 0 }
  })
  expect(await closeTabWithDraftPolicy('terminal-tab')).toBe(false)
  expect(terminatePty).not.toHaveBeenCalled()
  expect(closeTab).not.toHaveBeenCalled()
})
