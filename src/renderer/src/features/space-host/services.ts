// Desktop-only bindings for the built-in views. Keep references to the original service owners.
// The sandbox uses a different origin and never receives these objects or the preload.
import type { ScheduledTaskSnapshot } from '@shared/scheduled-task/scheduled-task-types'
import { isActivationRunnable } from '@shared/scheduled-task/task-activation'
import { useScheduledTaskStore } from '../scheduled-tasks/scheduled-task-store'
type Studio = Window['cclinkStudio']
export const spaceServices = {
  isolated: false,
  taskActivation({ activation, definition }: ScheduledTaskSnapshot) {
    const enabled = isActivationRunnable(activation, definition)
    const review =
      !enabled &&
      Boolean(activation.enabled || activation.suspensionReason || definition.instructionProblem)
    return { enabled, review }
  },
  toggleScheduledTask(workspacePath: string, task: ScheduledTaskSnapshot) {
    return useScheduledTaskStore.getState().toggleEnabled(workspacePath, task)
  },
  async importTasks(): Promise<void> {
    throw Error('请使用工作台任务导入')
  },
  openSync() {
    throw Error('当前已在 Studio 中')
  },
  get agent(): Pick<Studio['agent'], 'getCapabilities'> {
    return window.cclinkStudio.agent
  },
  get fs(): Pick<
    Studio['fs'],
    | 'readDir'
    | 'readFile'
    | 'readTextDocument'
    | 'saveTextDocument'
    | 'stat'
    | 'mkdir'
    | 'createFile'
    | 'writeFile'
    | 'watchDir'
    | 'trashMarkdownDocument'
    | 'delete'
  > {
    return window.cclinkStudio.fs
  },
  get diet(): Pick<
    Studio['diet'],
    | 'getToday'
    | 'recommend'
    | 'listPurchases'
    | 'addPurchase'
    | 'updatePurchase'
    | 'deletePurchase'
    | 'ensurePurchaseFile'
  > {
    return window.cclinkStudio.diet
  },
  get workspaceState(): Pick<
    Studio['workspaceState'],
    'listLocalWorkspaces' | 'verifyLocalIdentity' | 'get' | 'diaryDocument'
  > {
    return window.cclinkStudio.workspaceState
  },
  get techDaily(): Pick<Studio['techDaily'], 'getRun' | 'getStatus' | 'generate' | 'stop'> {
    return window.cclinkStudio.techDaily
  },
  get scheduledTasks(): Pick<
    Studio['scheduledTasks'],
    | 'list'
    | 'onChanged'
    | 'readDrafts'
    | 'inspect'
    | 'exportBundle'
    | 'importBundle'
    | 'delete'
    | 'runNow'
    | 'cancelRun'
  > {
    return window.cclinkStudio.scheduledTasks
  },
}
