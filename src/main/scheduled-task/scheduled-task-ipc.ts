import { scheduledTasksIpcContracts as scheduledTasksIpc } from '../../shared/scheduled-task/scheduled-task-contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { ScheduledTaskService } from './scheduled-task-service'
import type { BrowserWindow } from 'electron'
import { scheduledTasksIpcEvents } from '../../shared/scheduled-task/scheduled-task-contract'

export function registerScheduledTaskIpc(
  service: ScheduledTaskService,
  trustedRendererGuard: TrustedRendererGuard,
  mainWindow?: BrowserWindow,
): void {
  registerTrustedIpcContract(
    scheduledTasksIpc.exportBundle,
    trustedRendererGuard,
    (_event, path, ids) => service.exportBundle(path, ids),
  )
  registerTrustedIpcContract(
    scheduledTasksIpc.importBundle,
    trustedRendererGuard,
    (_event, path, bundle) => service.importBundle(path, bundle),
  )
  registerTrustedIpcContract(
    scheduledTasksIpc.inspect,
    trustedRendererGuard,
    (_event, workspacePath) => service.inspect(workspacePath),
  )
  registerTrustedIpcContract(
    scheduledTasksIpc.list,
    trustedRendererGuard,
    (_event, workspacePath) => service.list(workspacePath),
  )
  registerTrustedIpcContract(
    scheduledTasksIpc.get,
    trustedRendererGuard,
    (_event, workspacePath, taskId) => service.get(workspacePath, taskId),
  )
  registerTrustedIpcContract(scheduledTasksIpc.save, trustedRendererGuard, (_event, input) =>
    service.save(input),
  )
  registerTrustedIpcContract(scheduledTasksIpc.delete, trustedRendererGuard, (_event, input) =>
    service.delete(input),
  )
  registerTrustedIpcContract(scheduledTasksIpc.setEnabled, trustedRendererGuard, (_event, input) =>
    service.setEnabled(input),
  )
  registerTrustedIpcContract(scheduledTasksIpc.runNow, trustedRendererGuard, (_event, input) =>
    service.runNow(input),
  )
  registerTrustedIpcContract(scheduledTasksIpc.cancelRun, trustedRendererGuard, (_event, input) =>
    service.cancelRun(input),
  )
  registerTrustedIpcContract(
    scheduledTasksIpc.listRuns,
    trustedRendererGuard,
    (_event, workspacePath, taskId) => service.listRuns(workspacePath, taskId),
  )
  registerTrustedIpcContract(
    scheduledTasksIpc.readDrafts,
    trustedRendererGuard,
    (_event, workspacePath, paths) => service.readDrafts(workspacePath, paths),
  )
  registerTrustedIpcContract(scheduledTasksIpc.getRuntimeStatus, trustedRendererGuard, () =>
    service.getRuntimeStatus(),
  )
  registerTrustedIpcContract(scheduledTasksIpc.reminder, trustedRendererGuard, (_event, cmd) =>
    service.reminders.command(cmd),
  )
  if (mainWindow) {
    // Filtering and settings navigation preserve drafts. A new renderer does not.
    const contents = mainWindow.webContents
    const clearEditing = () => service.reminders.clearEditing()
    contents.on('did-finish-load', clearEditing)
    contents.on('render-process-gone', clearEditing)
    service.reminders.notifications.bind(mainWindow, (event) =>
      mainWindow.webContents.send(scheduledTasksIpcEvents.reminder, event),
    )
    void service.reminders.start()
    const unsubscribeChanged = service.onChanged((workspacePath) => {
      if (!mainWindow.isDestroyed()) {
        mainWindow.webContents.send(scheduledTasksIpcEvents.changed, workspacePath)
      }
    })
    trustedRendererGuard.ipcRegistrations?.onDispose(() => {
      unsubscribeChanged()
      contents.off('did-finish-load', clearEditing)
      contents.off('render-process-gone', clearEditing)
      void service.stopReminders()
    })
  }
}
