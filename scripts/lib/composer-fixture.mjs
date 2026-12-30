import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
export async function prepareComposerWorkspace(studio) {
  const { runDir } = studio
  const workspace = await mkdtemp(join(studio.home, 'workspace-'))
  const userData = join(runDir, 'user-data')
  await mkdir(userData)
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({ componentSetupPageSeenVersion: 99, lastWorkspacePath: workspace }),
  )
  // ADR 0052: only a main-owned registry entry grants access to the isolated project.
  await writeFile(
    join(userData, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        [workspace]: {
          workspaceKey: workspace,
          workspacePath: workspace,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
  return workspace
}

export async function openComposer(page, workspace, id, realRuntime = false) {
  if (!page) throw Error('Studio renderer did not start')
  await page.waitForSelector('.main-window', { timeout: 30000 })
  const close = page.getByRole('button', { name: '关闭首次使用', exact: true })
  await close.waitFor({ timeout: 3000 }).catch(() => {})
  if (await close.isVisible()) await close.click()
  const back = page.getByRole('button', { name: '返回工作台', exact: true })
  if (await back.isVisible()) await back.click()
  await page.evaluate(
    async ({ workspace, id, realRuntime }) => {
      await window.cclinkStudio.workspaceState.listLocalWorkspaces(null)
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await openWorkspaceRef({ kind: 'local', path: workspace })
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      useAgentStore.getState().createConversation({
        id,
        activate: true,
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: { kind: 'local', path: workspace },
        },
      })
      useUIStore.getState().setAgentPanelMode('right', 'user')
      if (!realRuntime) {
        const { createConversationRunController } =
          await import('/src/features/agent-conversations/conversation-run-controller.ts')
        // Pause the app consumer during setup; test the same dispatcher with a deterministic backend.
        useAgentStore.getState().setMessageQueuePauseReason('smoke setup', id)
        window.queueSmokeSent = []
        window.queueSmokeApi = {
          saveMessageImages: window.cclinkStudio.agent.saveMessageImages,
          sendMessage: async (conversationId, payload) => {
            window.queueSmokeSent.push(payload.message)
            window.queuePayload = payload
            return {
              success: true,
              configurationReceipt: {
                conversationId,
                runId: payload.runId,
                configurationRevision: payload.configuration.revision,
                configurationFingerprint: null,
                runtimeSessionMode: 'new',
                skills: [],
              },
            }
          },
          abort: async () => ({ accepted: true }),
          compactConversation: async () => ({ success: true }),
        }
        // Keep the app consumer paused in deterministic mode. Unit tests cover automatic
        // scheduling; this UI smoke dispatches through the production send controller.
        window.queueSmokeDispatch = () => {
          const item = useAgentStore.getState().conversations[id].queuedMessages?.[0]
          return createConversationRunController({
            conversationId: id,
            agentApi: window.queueSmokeApi,
          }).sendQueued(item)
        }
        useAgentStore.getState().beginRun(id)
      }
    },
    { workspace, id, realRuntime },
  )
}
