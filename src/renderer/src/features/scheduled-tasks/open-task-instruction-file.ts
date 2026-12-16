import type { ScheduledTaskDefinition } from '@shared/scheduled-task/scheduled-task-types'
import { useTabStore } from '../../stores/tab-store'

/** Opens the Markdown file that holds what a task does, like any other file in the project. */
export function openTaskInstructionFile(definition: ScheduledTaskDefinition): void {
  const file = definition.instructionFile
  if (!file) return
  useTabStore.getState().openTab({
    type: 'editor',
    title: file.slice(file.lastIndexOf('/') + 1),
    filePath: `${definition.workspaceRef.path}/${file}`,
    workspaceRef: definition.workspaceRef,
    icon: '📄',
  })
}
