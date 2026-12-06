import { APP_VERSION } from '../../app-metadata'
import { useAgentStore } from '../../stores/agent-store'
import { copyTextToClipboard } from '../../utils/clipboard'
import { buildAgentDiagnosticMarkdown } from './agent-diagnostic-report'
import { collectUnifiedDiagnosticReport } from './unified-diagnostic-report'

/**
 * `/diagnostics` for a conversation shown outside the Agent panel (a workbench tab). It reports the
 * conversation and its runtime; it does not attribute a browser tab, which only the panel tracks.
 */
export async function copyConversationDiagnostics(
  conversationId: string,
  activeFilePath: string | null,
): Promise<void> {
  const state = useAgentStore.getState()
  const conversation = state.conversations[conversationId] ?? null
  const [agentRuntime, capabilities] = await Promise.all([
    window.cclinkStudio.agent.getStatus(conversationId).catch(() => null),
    window.cclinkStudio.agent.getCapabilities().catch(() => []),
  ])
  const agentReport = buildAgentDiagnosticMarkdown({
    appVersion: APP_VERSION,
    platform: navigator.platform,
    workspaceRef: conversation?.runtime.workspaceRef ?? null,
    conversation,
    agentRuntime,
    capabilities,
    messages: conversation?.messages ?? [],
    backendState: conversation?.backendState ?? 'disconnected',
    permissionMode: state.permissionMode,
    scope: conversation?.scope ?? { kind: 'all' },
    browser: { tabId: null, url: null, title: null, profile: null, viewState: null },
    browserTask: null,
    browserActionLogs: [],
    browserDownloads: [],
    pendingConfirmationCount: state.pendingConfirmations.filter(
      (request) => request.conversationId === conversationId,
    ).length,
  })
  await copyTextToClipboard(await collectUnifiedDiagnosticReport({ agentReport, activeFilePath }))
}
