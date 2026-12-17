// Build-time imports for the reviewed space views. Never exposed to a workspace.
export {
  isLegacyDraftSourceLine,
  isLegacyDraftSourceText,
  isValidCalendarDate,
  parseRecordItemHeader,
  scanMarkdownRecordDates,
  tryUpdateMarkdownFence,
  type MarkdownFenceState,
  type MarkdownRecordDateMatch,
  type ParsedRecordItemHeader,
} from '../markdown/markdown-record-dates'
export { type DietToday } from '@shared/diet/diet-types'
export {
  FOOD_PURCHASE_FILE,
  type FoodPurchase,
  type FoodPurchaseList,
  type FoodPurchaseValues,
} from '@shared/diet/food-purchase'
export { type FsDirEntry } from '@shared/ipc/fs'
export { matchMarkdownSizedImageAtStart } from '@shared/markdown-sized-image'
export {
  defaultDiaryDirectory,
  defaultDiaryTimezone,
  diaryDateParts,
  diaryDayLocation,
  type DiaryDocument,
  type PersonalDiarySource,
} from '@shared/personal-diary-source'
export { MIND_RECORD_FILE } from '@shared/personal-mind'
export { JOURNAL_DONE_SECTION, journalDoneItems } from '@shared/project-journal'
export { isoWeek } from '@shared/scheduled-task/scheduled-task-file-name'
export { type ScheduledTaskSnapshot } from '@shared/scheduled-task/scheduled-task-types'
export {
  TECHDAILY_PROVIDER_LABELS,
  type TechDailyRun,
  type TechDailyStatus,
  type TechDailyStepId,
} from '@shared/techdaily/techdaily-types'
export { type WorkspaceRef } from '@shared/workspace-ref'
