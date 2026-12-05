import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

function read(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8')
}

describe('unified Agent Panel production boundary', () => {
  it('does not fight the workspace fallback while a Browser Tab binding is loading', () => {
    const source = read('./AgentPanel.tsx')
    const missingBinding = source.slice(
      source.indexOf('if (!conversationId) {'),
      source.indexOf('const bindingKey = activeTabConversationTask'),
    )
    // agent-default has no local workspace and is excluded by buildQuickThreadList. Selecting it
    // here makes the workspace effect select the article again, repeating until React aborts.
    expect(missingBinding).toContain('focusedTabConversationRef.current = null')
    expect(missingBinding).not.toContain('switchConversation(')
    expect(missingBinding).not.toContain('createConversation(')
  })

  it('routes both layout positions through the single AgentPanel entry', () => {
    const appSource = read('../../App.tsx')
    const workspaceSource = read('./agent-workspace.tsx')

    expect(appSource).not.toContain('RemoteAgentPanel')
    // Both positions go through AgentWorkspace, which shows the chat or, in the same place, the
    // conversation list (ADR 0042); it renders the single AgentPanel entry.
    expect(appSource.match(/<AgentPanel\b/gu)).toBeNull()
    expect(appSource).toContain('<AgentWorkspace variant="center"')
    expect(appSource.match(/<AgentWorkspace\b/gu)).toHaveLength(2)
    expect(workspaceSource.match(/<AgentPanel\b/gu)).toHaveLength(1)
    expect(workspaceSource).toContain('<AgentPanel variant={variant}')
    expect(workspaceSource).not.toContain('RemoteAgentPanel')
    expect(workspaceSource).not.toContain('<textarea')
    expect(workspaceSource).not.toMatch(
      /agent\.(abort|resetSession|closeConversation|onStreamEvent)/u,
    )
  })

  it('keeps all production layout and the textarea inside the fixed AgentPanelView', () => {
    const viewSource = read('./agent-panel-view.tsx')
    const localControllerSource = read('./AgentPanel.tsx')
    const remoteControllerSource = read('../../features/cclink-remote/remote-agent-controller.tsx')

    expect(viewSource.match(/<textarea/gu)).toHaveLength(1)
    expect(viewSource).toContain('nativeEvent.isComposing')
    expect(viewSource).toContain('nativeEvent.keyCode === 229')
    expect(viewSource).toContain('onPointerDown={focusRenderer}')
    expect(viewSource).toContain('onFocus={focusRenderer}')
    expect(viewSource).toContain('export function PanelHeader')
    expect(viewSource).toContain('export function ContextBar')
    expect(viewSource).toContain('export function MessageTimeline')
    expect(viewSource).toContain('export function NoticePermissionArea')
    expect(viewSource).toContain('export function EmptyState')
    expect(viewSource).toContain('export function ComposerFrame')
    expect(viewSource).toContain('export function ActionBar')
    expect(localControllerSource).not.toContain('<textarea')
    expect(remoteControllerSource).not.toContain('<textarea')
    expect(localControllerSource).not.toContain('AgentPanelSurface')
    expect(remoteControllerSource).not.toContain('AgentPanelSurface')
    expect(remoteControllerSource).not.toContain('remote-agent-panel-toolbar')
    expect(remoteControllerSource).not.toContain('RemoteAgentMessage')
    expect(remoteControllerSource).not.toContain('agent.sendMessage')
  })

  it('does not expose class or arbitrary layout slots to either controller', () => {
    const viewSource = read('./agent-panel-view.tsx')
    expect(viewSource).not.toContain('containerClassName')
    expect(viewSource).not.toContain('textareaClassName')
    expect(viewSource).not.toContain('inputContainerClassName')
    expect(viewSource).not.toMatch(/children\??:/u)
  })

  it('copies the unified diagnostic report from both Agent entries', () => {
    const localControllerSource = read('./AgentPanel.tsx')
    const remoteControllerSource = read('../../features/cclink-remote/remote-agent-controller.tsx')

    expect(localControllerSource).toContain(
      "from '../../features/diagnostics/unified-diagnostic-report'",
    )
    expect(localControllerSource).toContain('await collectUnifiedDiagnosticReport({')
    expect(localControllerSource).toContain('await copyTextToClipboard(diagnosticReport)')
    expect(localControllerSource).not.toContain('await copyTextToClipboard(agentReport)')
    expect(remoteControllerSource).toContain("from '../diagnostics/unified-diagnostic-report'")
    expect(remoteControllerSource).toContain(
      'await collectUnifiedDiagnosticReport({ agentReport })',
    )
    expect(remoteControllerSource).toContain('await copyTextToClipboard(diagnosticReport)')
  })
})
