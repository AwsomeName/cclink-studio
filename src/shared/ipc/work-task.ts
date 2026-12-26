import type {
  ProjectAdvance,
  ProjectAffairItem,
  ProjectAffairSnapshot,
  CreateProjectAffair,
  SaveProjectPlan,
} from '../work-task/project-affair'
import type { ReviewPrompt, ReviewAnswer, ReviewSource, Review } from '../work-task/custom-review'
import type { DesignAction, DesignResult } from '../cad/speaker-fit'
import { defineIpcCall } from './contract'
import type {
  WorkTaskDocument,
  WorkTaskMode,
  WorkTaskParseError,
  WorkTaskProperties,
  WorkTaskStatus,
} from '../work-task/work-task-file'
import type { LongtermDocument, LongtermSchedule } from '../work-task/longterm-task-file'

export type WorkTaskResult<T> = { success: true; data: T } | { success: false; error: string }

export type WorkListResult<T> = WorkTaskResult<T[]> & { warning?: string }

export type WorkTaskGitResult =
  | { state: 'committed'; commit: string }
  | { state: 'not-repository' | 'unverified' | 'failed'; message: string }

export interface WorkTaskSnapshotDto {
  /** Only supplied for completed work. An absent result never proves a commit. */
  git?: WorkTaskGitResult
  path: string
  relativePath: string
  hash: string
  document: WorkTaskDocument | null
  error: WorkTaskParseError | null
}

export interface WorkTaskListItemDto {
  path: string
  relativePath: string
  title: string
  status: WorkTaskStatus | null
  customMode?: { id: string; version: number; name: string; picked: number }
  mode: WorkTaskMode | null
  id: string | null
  error: string | null
}

export interface CreateWorkTaskRequest {
  folder?: string
  title: string
  goal: string
  mode: WorkTaskMode
  resources: WorkTaskProperties['resources']
  requirements?: WorkTaskProperties['requirements']
  onFinish?: WorkTaskProperties['on_finish']
}

export interface WorkTaskCompleteResult {
  snapshot: WorkTaskSnapshotDto
  /** null when the project has no Git history or nothing changed. */
  commit: string | null
  commitMessage: string
}

export interface LongtermSnapshotDto {
  path: string
  relativePath: string
  hash: string
  document: LongtermDocument | null
  error: WorkTaskParseError | null
}

export interface LongtermListItemDto {
  path: string
  relativePath: string
  title: string
  id: string | null
  /** Linked scheduled task; enablement and runs are read from the scheduled-task API. */
  scheduledTask: string | null
  error: string | null
}

export interface CreateLongtermRequest {
  folder?: string
  title: string
  duty: string
  resources: string[]
  schedule: LongtermSchedule
  rules: string[]
  trialRun: boolean
}

/** Changes a 周期值守's 职责、计划、规则; its scheduled task follows. */
export interface UpdateLongtermRequest {
  expectedHash: string
  path: string
  duty: string
  schedule: LongtermSchedule
  rules: string[]
}

/** Status moves the renderer may ask for; running/waiting/done come from real events in main. */
export type WorkTaskUserTransition = 'dropped'

export type ReviewAction =
  | { kind: 'create'; root: string; title: string; input: ReviewSource }
  | { kind: 'save'; root: string; path: string; expectedHash: string; progress: Review['progress'] }
export interface MigrateAffairRequest {
  root: string
  id: string
  revision: number
}
export interface WorkTaskApiContract {
  migrateProjectAffair(input: MigrateAffairRequest): Promise<WorkTaskResult<ProjectAffairSnapshot>>
  listProjectAffairs(): Promise<WorkListResult<ProjectAffairItem>>
  readProjectAffair(input: { path: string }): Promise<WorkTaskResult<ProjectAffairSnapshot>>
  createProjectAffair(input: CreateProjectAffair): Promise<WorkTaskResult<ProjectAffairSnapshot>>
  advanceProjectAffair(input: ProjectAdvance): Promise<WorkTaskResult<null>>
  saveProjectPlan(input: SaveProjectPlan): Promise<WorkTaskResult<ProjectAffairSnapshot>>
  review(input: ReviewAction): Promise<WorkTaskResult<WorkTaskSnapshotDto>>
  reviewChat(input: ReviewPrompt): Promise<WorkTaskResult<ReviewAnswer>>
  list(): Promise<WorkListResult<WorkTaskListItemDto>>
  read(input: { path: string }): Promise<WorkTaskResult<WorkTaskSnapshotDto>>
  create(input: CreateWorkTaskRequest): Promise<WorkTaskResult<WorkTaskSnapshotDto>>
  updateGoal(input: {
    path: string
    expectedHash: string
    goal: string
  }): Promise<WorkTaskResult<WorkTaskSnapshotDto>>
  updateProperties(input: {
    path: string
    expectedHash: string
    patch: Partial<
      Pick<WorkTaskProperties, 'title' | 'mode' | 'resources' | 'requirements' | 'on_finish'>
    >
  }): Promise<WorkTaskResult<WorkTaskSnapshotDto>>
  transition(input: {
    path: string
    to: WorkTaskUserTransition
    reason: string
  }): Promise<WorkTaskResult<WorkTaskSnapshotDto>>
  /** `note` goes into the completion record (e.g. 只保存草稿，未公开发布). */
  complete(input: {
    path: string
    note?: string
    reviewHash?: string
  }): Promise<WorkTaskResult<WorkTaskCompleteResult>>
  /** 文章发布短工作：这台电脑上关联的网页事务 ID，或 null。 */
  getAffair(input: { path: string }): Promise<WorkTaskResult<string | null>>
  bindAffair(input: { path: string; affairId: string }): Promise<WorkTaskResult<null>>
  /** 零件修改短工作：第一次运行前的零件外形（这台电脑上保存），或 null。 */
  designStep(input: DesignAction): Promise<WorkTaskResult<DesignResult>>
  partBaseline(input: { path: string }): Promise<WorkTaskResult<WorkTaskPartBaselineDto | null>>
  /** The task's current Agent conversation on this device, or null. */
  getSession(input: { path: string }): Promise<WorkTaskResult<string | null>>
  bindSession(input: { path: string; conversationId: string }): Promise<WorkTaskResult<null>>
  listLongterm(): Promise<WorkListResult<LongtermListItemDto>>
  readLongterm(input: { path: string }): Promise<WorkTaskResult<LongtermSnapshotDto>>
  /** Writes the file and registers its schedule; `problem` says what did not happen. */
  createLongterm(
    input: CreateLongtermRequest,
  ): Promise<WorkTaskResult<{ snapshot: LongtermSnapshotDto; problem: string | null }>>
  /** Rewrites 职责、计划、规则 and re-registers the schedule; `problem` says what did not happen. */
  updateLongterm(
    input: UpdateLongtermRequest,
  ): Promise<WorkTaskResult<{ snapshot: LongtermSnapshotDto; problem: string | null }>>
  /** Fires with the project root whenever a task file changed through Studio. */
  onChanged(callback: (root: string) => void): () => void
}

export interface WorkTaskPartBaselineDto {
  capturedAt: string
  /** The part directory relative to the project root. */
  partPath: string
  /** Binary STL of the 改前 shape, base64; null when the part had no preview. */
  stlBase64: string | null
  /** The 改前 revision.json text, when the part had one. */
  revisionJson: string | null
  /** AI 视频：改前的 video-project.json 文本。 */
  videoProjectJson: string | null
}

export const workTaskIpc = {
  migrateProjectAffair: defineIpcCall<
    [MigrateAffairRequest],
    WorkTaskResult<ProjectAffairSnapshot>
  >('work-task:migrate-project-affair'),
  listProjectAffairs: defineIpcCall<[], WorkListResult<ProjectAffairItem>>(
    'work-task:project-affairs',
  ),
  readProjectAffair: defineIpcCall<[{ path: string }], WorkTaskResult<ProjectAffairSnapshot>>(
    'work-task:read-project-affair',
  ),
  createProjectAffair: defineIpcCall<[CreateProjectAffair], WorkTaskResult<ProjectAffairSnapshot>>(
    'work-task:create-project-affair',
  ),
  advanceProjectAffair: defineIpcCall<[ProjectAdvance], WorkTaskResult<null>>(
    'work-task:advance-project-affair',
  ),
  saveProjectPlan: defineIpcCall<[SaveProjectPlan], WorkTaskResult<ProjectAffairSnapshot>>(
    'work-task:save-project-plan',
  ),
  review: defineIpcCall<[ReviewAction], WorkTaskResult<WorkTaskSnapshotDto>>('work-task:review'),
  reviewChat: defineIpcCall<[ReviewPrompt], WorkTaskResult<ReviewAnswer>>('work-task:review-chat'),
  list: defineIpcCall<[], WorkListResult<WorkTaskListItemDto>>('work-task:list'),
  read: defineIpcCall<[{ path: string }], WorkTaskResult<WorkTaskSnapshotDto>>('work-task:read'),
  create: defineIpcCall<[CreateWorkTaskRequest], WorkTaskResult<WorkTaskSnapshotDto>>(
    'work-task:create',
  ),
  updateGoal: defineIpcCall<
    [{ path: string; expectedHash: string; goal: string }],
    WorkTaskResult<WorkTaskSnapshotDto>
  >('work-task:update-goal'),
  updateProperties: defineIpcCall<
    [Parameters<WorkTaskApiContract['updateProperties']>[0]],
    WorkTaskResult<WorkTaskSnapshotDto>
  >('work-task:update-properties'),
  transition: defineIpcCall<
    [{ path: string; to: WorkTaskUserTransition; reason: string }],
    WorkTaskResult<WorkTaskSnapshotDto>
  >('work-task:transition'),
  complete: defineIpcCall<
    [{ path: string; note?: string; reviewHash?: string }],
    WorkTaskResult<WorkTaskCompleteResult>
  >('work-task:complete'),
  getAffair: defineIpcCall<[{ path: string }], WorkTaskResult<string | null>>(
    'work-task:get-affair',
  ),
  bindAffair: defineIpcCall<[{ path: string; affairId: string }], WorkTaskResult<null>>(
    'work-task:bind-affair',
  ),
  designStep: defineIpcCall<[DesignAction], WorkTaskResult<DesignResult>>('work-task:design-step'),
  partBaseline: defineIpcCall<[{ path: string }], WorkTaskResult<WorkTaskPartBaselineDto | null>>(
    'work-task:part-baseline',
  ),
  getSession: defineIpcCall<[{ path: string }], WorkTaskResult<string | null>>(
    'work-task:get-session',
  ),
  bindSession: defineIpcCall<[{ path: string; conversationId: string }], WorkTaskResult<null>>(
    'work-task:bind-session',
  ),
  listLongterm: defineIpcCall<[], WorkListResult<LongtermListItemDto>>('work-task:list-longterm'),
  readLongterm: defineIpcCall<[{ path: string }], WorkTaskResult<LongtermSnapshotDto>>(
    'work-task:read-longterm',
  ),
  createLongterm: defineIpcCall<
    [CreateLongtermRequest],
    WorkTaskResult<{ snapshot: LongtermSnapshotDto; problem: string | null }>
  >('work-task:create-longterm'),
  updateLongterm: defineIpcCall<
    [UpdateLongtermRequest],
    WorkTaskResult<{ snapshot: LongtermSnapshotDto; problem: string | null }>
  >('work-task:update-longterm'),
} as const

export const workTaskIpcEvents = {
  changed: 'work-task:changed',
} as const

export function parseWorkTaskChangedEvent(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 4096 &&
    value.startsWith('/')
    ? value
    : null
}
