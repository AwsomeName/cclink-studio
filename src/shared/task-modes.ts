export const WORK_TASK_SUFFIX = '.work.md'
export const workTaskModes = [
  'writing',
  'board-check',
  'publishing',
  'part-edit',
  'ai-video',
  'custom',
] as const
export type WorkTaskMode = (typeof workTaskModes)[number]
export const workTaskStatuses = ['draft', 'running', 'waiting', 'done', 'dropped'] as const
export type WorkTaskStatus = (typeof workTaskStatuses)[number]
