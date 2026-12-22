import type { ScheduledTaskSnapshot } from '@shared/scheduled-task/scheduled-task-types'
import { useTabStore } from '../../stores/tab-store'
import { getWorkspaceOwnerRevision } from '../../utils/workspace-state'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { createScheduledTaskTab } from './scheduled-task-view-model'

export async function visitScheduledTask(path: string, task: ScheduledTaskSnapshot) {
  const owner = getWorkspaceOwnerRevision()
  const ref = await openWorkspaceRef({ kind: 'local', path })
  if (ref.kind !== 'local' || ref.path !== path || owner !== getWorkspaceOwnerRevision())
    throw Error('工作空间已变化，请重新检查')
  useTabStore.getState().openTab(createScheduledTaskTab(path, task))
}
