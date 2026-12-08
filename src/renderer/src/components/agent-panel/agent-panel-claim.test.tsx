import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { registerAgentPanelSurface } from './agent-panel-surfaces'

vi.mock('../../features/cclink-remote/remote-agent-controller', () => ({
  RemoteAgentController: () => <div data-remote-conversation="" />,
}))

const { AgentPanel, candidatePickerFromInput, RESOURCE_BUTTON_PICKER, resourceCompletionDraft } =
  await import('./AgentPanel')

// A surface that claims one conversation and draws its own view, so the local controller is never
// rendered here.
registerAgentPanelSurface({
  id: 'test-claim',
  useClaim: () => {
    const active = useAgentStore((s) => s.activeConversationId)
    return active === 'owner-desk-bot-1' ? () => <div data-bot-chat="" /> : null
  },
})

const remote = remoteWorkspaceRef({ endpointId: 'mac-mini', workspaceId: 'ws-1', path: '/srv/p' })
const agentState = useAgentStore.getState()
const workspaceState = useWorkspaceStore.getState()

// Server rendering reads a store's initial state, so the tests write their state there.
interface TestStore<T> {
  getInitialState: () => T
  setState: (patch: Partial<T>) => void
}
const restores: Array<() => void> = []
function put<T extends object>(store: TestStore<T>, patch: Partial<T>): void {
  const initial = store.getInitialState()
  const saved = { ...initial }
  restores.push(() => Object.assign(initial, saved))
  Object.assign(initial, patch)
  store.setState(patch)
}

beforeAll(() => vi.stubGlobal('React', React))
afterAll(() => vi.unstubAllGlobals())
afterEach(() => {
  restores
    .splice(0)
    .reverse()
    .forEach((restore) => restore())
  useAgentStore.setState(agentState, true)
  useWorkspaceStore.setState(workspaceState, true)
})

function show(activeConversationId: string): string {
  put(useAgentStore, { activeConversationId })
  return renderToStaticMarkup(<AgentPanel />)
}

describe('AgentPanel in a remote project', () => {
  it('shows the remote conversation when nothing was opened over it', () => {
    put(useWorkspaceStore, { activeWorkspaceRef: remote })
    const html = show('owner-desk-bot-1')
    expect(html).toContain('data-remote-conversation')
    expect(html).not.toContain('data-bot-chat')
    expect(html).not.toMatch(/<div class="agent-workspace-chat" hidden/u)
  })

  it('needs no pin in a local project', () => {
    put(useWorkspaceStore, { activeWorkspaceRef: localWorkspaceRef('/Users/me/p') })
    const html = show('owner-desk-bot-1')
    expect(html).toContain('data-bot-chat')
    expect(html).not.toContain('data-remote-conversation')
  })
})

describe('local resource picker', () => {
  it('switches from a slash candidate to button mounting without consuming the draft', () => {
    const draft = '保留这段 /model'
    let picker = candidatePickerFromInput(draft)
    expect(picker?.kind).toBe('skill')
    picker = RESOURCE_BUTTON_PICKER
    expect(picker.kind).toBe('resource')
    expect(resourceCompletionDraft(draft, picker)).toBe(draft)
    expect(resourceCompletionDraft('draft  ', picker)).toBe('draft  ')
    expect(resourceCompletionDraft('正文 @abc', candidatePickerFromInput('正文 @abc'))).toBe('正文')
  })
})
