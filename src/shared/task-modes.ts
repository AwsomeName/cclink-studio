export const HISTORY_SUFFIX = '.work.md'
export const historyModes = [
  'writing',
  'board-check',
  'publishing',
  'part-edit',
  'ai-video',
  'custom',
] as const
export type HistoryMode = (typeof historyModes)[number]
export const historyStatuses = ['draft', 'running', 'waiting', 'done', 'dropped'] as const
export type HistoryStatus = (typeof historyStatuses)[number]
