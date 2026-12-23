import type {
  BrowserTaskFailureReason,
  BrowserActionLog,
  BrowserActionLogChangedPayload,
  BrowserTaskRun,
  BrowserTaskStatus,
  BrowserTaskChangedPayload,
} from '../../shared/ipc/browser'

export type {
  BrowserTaskFailureReason,
  BrowserActionLog,
  BrowserActionLogChangedPayload,
  BrowserTaskRun,
  BrowserTaskStatus,
  BrowserTaskChangedPayload,
}

export interface StartBrowserTaskOptions {
  tabId: string
  goal: string
  /** Main-only, derived before the display goal is truncated. */
  requirement?: import('./browser-task-completion').BrowserRequirement
  /** Main-only handoff from the pinned source page to its derived tab. */
  sourceTaskId?: string
  /** Target account and profile were resolved independently for another site. */
  independentSite?: boolean
  correlation?: BrowserTaskRun['correlation']
}

export type UpdateBrowserTaskCorrelationOptions = Partial<
  NonNullable<BrowserTaskRun['correlation']>
>

export interface FailBrowserTaskOptions {
  reason: BrowserTaskFailureReason
  errorMessage?: string
}

export interface StartBrowserActionLogOptions {
  taskRunId: string
  tabId: string
  action: string
  paramsSummary: string
}

export interface FailBrowserActionLogOptions {
  reason: BrowserTaskFailureReason
  errorMessage?: string
}
