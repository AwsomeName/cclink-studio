import { dailyReportIpcEvents } from '../../shared/ipc/daily-report'
import { dailyReportIpcContracts } from '../../shared/ipc/daily-report-contract'
import { textOrder } from '../../shared/runtime-order'
import { localWorkspaceRef, type ProjectRef } from '../../shared/workspace-ref'
import { registerTrustedIpcContract } from '../ipc/trusted-renderer-guard'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import { hasActualDocumentSecret } from '../workspace/hub-journal-evidence'
import { readHubCache } from '../workspace/project-hub-cache'
import { reportHost, validDraft } from './host'
import { github, remoteReport } from './remote'
import { ProjectDailyReportService } from './service'
export function registerDailyReport(runtime: CclinkStudioRuntimeState, root: string) {
  const refs = (): ProjectRef[] => {
    const ws = runtime.workspaceStateService!
    const active = ws.getActivation().ref
    const fixed = new Set(Object.values(ws.getFixedSpaces()).map((x) => x?.workspacePath))
    return [
      ...ws
        .listLocalWorkspaces()
        .filter((x) => !fixed.has(x.workspacePath))
        .map((x) => localWorkspaceRef(x.workspacePath)),
      ...ws.listOpenRemoteWorkspaces(),
      ...(active.kind === 'global' || (active.kind === 'local' && fixed.has(active.path))
        ? []
        : [active]),
    ]
  }
  const service = new ProjectDailyReportService(
    root,
    refs,
    (ref, job, signal, id, save, progress) => {
      if (job.action === 'preview') return github(job.config!, signal, true, runtime)
      if (ref.kind === 'remote')
        return remoteReport(runtime, ref, job, signal, id, save, root, progress)
      return reportHost(
        ref.path,
        job,
        hasActualDocumentSecret,
        async (prompt) => {
          if (!runtime.agentBridge) throw Error('AI 采编暂不可用，请稍后重试')
          return runtime.agentBridge
            .runTextWithFallback({
              purpose: '每日汇报',
              prompt,
              order: textOrder(runtime.settingsService?.getAll().runtimeOrders),
              signal,
              validate: (text) => validDraft(text, hasActualDocumentSecret),
            })
            .catch((error: unknown) => {
              throw Error(
                'AI 采编：' + (error instanceof Error ? error.message : '暂不可用，请稍后重试'),
              )
            })
        },
        signal,
        undefined,
        progress,
      )
    },
    () => void runtime.scheduledTaskService?.refreshBuiltInFlows(),
    (row) => {
      const win = runtime.mainWindow
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed())
        win.webContents.send(dailyReportIpcEvents.changed, row)
    },
    (ref) =>
      ref.kind === 'local' &&
      Object.values(runtime.workspaceStateService!.getFixedSpaces()).some(
        (x) => x?.workspacePath === ref.path,
      ),
    async (repo) => (await readHubCache(root, repo))?.projects,
  )
  registerTrustedIpcContract(
    dailyReportIpcContracts.command,
    runtime.trustedRendererGuard!,
    (_event, input) => service.command(input),
  )
  runtime.scheduledTaskService?.registerBuiltInFlow(service.flow)
  return service
}
