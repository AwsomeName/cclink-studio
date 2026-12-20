// Build-time imports for the reviewed space views. Never exposed to a workspace.
export { ConversationMarkdown } from '../../components/common/ConversationMarkdown'
export { useToastStore } from '../../components/common/Toast'
export { MarkdownEditor } from '../../components/workbench/MarkdownEditor'
export { DiaryPlanSidebar } from './plan-sidebar'
export { FoldedTabCreateActions } from './space-actions'
export { useAgentStore } from '../../stores/agent-store'
export { useCommandStore } from '../../stores/command-store'
export { useEditorStore } from '../../stores/editor-store'
export { useFsStore } from '../../stores/fs-store'
export { useOpenProjectsStore } from '../../stores/open-projects-store'
export { useTabStore } from '../../stores/tab-store'
export { useUIStore } from '../../stores/ui-store'
export { useWorkspaceStore } from '../../stores/workspace-store'
export { getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
export { createConversationRunController } from '../agent-conversations/conversation-run-controller'
export { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
export { removeTrashedTargets } from '../context-actions/domains/file-context-actions'
export { editorSessionState } from '../editor-save-target'
export {
  createScheduledTaskTab,
  describeSchedule,
} from '../scheduled-tasks/scheduled-task-view-model'
export { useTechDailyCalendar } from '../techdaily/techdaily-calendar-store'
export { DiaryImportPage, ipcMessage } from '../workspace-open/DiaryImport'
export { DiaryPlanCapturePopover } from '../workspace-open/DiaryPlanCapturePopover'
export { DiarySetupWizard } from '../workspace-open/DiarySetupWizard'
export { DiarySyncPage, useDiarySyncRevision } from '../workspace-open/DiarySyncStatus'
export { askAi, editRule } from '../workspace-open/diary-ai'
export {
  defaultBuiltInChoice,
  ensureBuiltInDiaryTasks,
  ensurePlanTask,
  findDailyDraft,
  isDailyDraftTask,
  isWeeklyReviewTask,
  planOutputs,
  type PlanTaskKind,
} from '../workspace-open/diary-builtin-tasks'
export { useDiaryCalendar } from '../workspace-open/diary-calendar-store'
export {
  createLongTermPlanFile,
  jumpToDiaryDate,
  listLongTermPlanFiles,
} from '../workspace-open/diary-record-capture'
export { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
export { useDiaryNavigation } from '../workspace-open/personal-diary-navigation'
export { useDiaryDietExtract, withExtracted } from '../workspace-open/use-diary-diet-extract'
export { showWorkspaceHome } from '../workspace-open/workspace-home-navigation'
