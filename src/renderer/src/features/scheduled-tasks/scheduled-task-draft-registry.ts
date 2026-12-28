import type { Tab } from '../../types'
import type {
  ScheduledTaskDefinitionSource,
  ScheduledTaskSchedule,
} from '@shared/scheduled-task/scheduled-task-types'

export interface TaskForm {
  title: string
  instruction: string
  scheduleKind: ScheduledTaskSchedule['kind']
  time: string
  onceAt: string
  weekdays: number[]
  timezone: string
  resourcePaths: string
  allowWebSearch: boolean
  resultMode: 'history' | 'workspace-file'
  outputDirectory: string
  fileNameTemplate: string
  failureTemplate: string
  definitionSource: ScheduledTaskDefinitionSource
}

export type TaskPrefill = Pick<
  TaskForm,
  'title' | 'instruction' | 'resourcePaths' | 'scheduleKind' | 'time' | 'weekdays' | 'timezone'
>

interface TaskEdits {
  form: TaskForm
  baseSignature: string
  sourceKey: string
  revision?: number
  digest?: string
  instruction?: string
}

// Renderer memory only. A persisted tab descriptor alone cannot resurrect an unsaved task.
const edits = new Map<string, TaskEdits>()
function editKey(tab: Tab): string {
  return JSON.stringify([
    tab.workspaceRef?.kind === 'local' ? tab.workspaceRef.path : null,
    tab.id,
    tab.scheduledTask?.draftKey,
    tab.scheduledTask?.taskId,
  ])
}

export function readTaskEdits(tab: Tab): TaskEdits | undefined {
  return edits.get(editKey(tab))
}

export function retainTaskEdits(tab: Tab, draft: TaskEdits): void {
  if (tab.workspaceRef?.kind === 'local') edits.set(editKey(tab), draft)
}

export function discardTaskEdits(tab: Tab): void {
  edits.delete(editKey(tab))
}

// Installation already inspects dirty tabs in the active workspace.
export function hasUnlistedTaskEdits(tabs: readonly Tab[]): boolean {
  const listed = new Set(
    tabs.filter((tab) => tab.type === 'scheduled-task' && tab.dirty).map(editKey),
  )
  for (const key of edits.keys()) if (!listed.has(key)) return true
  return false
}

export interface ScheduledTaskDraftSurface {
  save: () => Promise<boolean>
}

const surfaces = new Map<string, ScheduledTaskDraftSurface>()

export function registerScheduledTaskDraft(
  tabId: string,
  surface: ScheduledTaskDraftSurface,
): () => void {
  surfaces.set(tabId, surface)
  return () => {
    if (surfaces.get(tabId) === surface) surfaces.delete(tabId)
  }
}

export function getScheduledTaskDraft(tabId: string): ScheduledTaskDraftSurface | undefined {
  return surfaces.get(tabId)
}
