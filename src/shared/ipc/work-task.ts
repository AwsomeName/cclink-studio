import {
  type TaskResult as WorkTaskResult,
  type TaskListResult as WorkListResult,
} from './task-common'
export type { TaskResult as WorkTaskResult, TaskListResult as WorkListResult } from './task-common'
import { defineIpcCall } from './contract'
import type {
  WorkTaskDocument,
  WorkTaskMode,
  WorkTaskParseError,
  WorkTaskProperties,
  WorkTaskStatus,
} from '../work-task/work-task-file'

import type { WorkTaskGitResult } from './task-common'
export type { WorkTaskGitResult } from './task-common'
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
  mode: Exclude<WorkTaskMode, 'custom'>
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

/** Status moves the renderer may ask for; running/waiting/done come from real events in main. */
export type WorkTaskUserTransition = 'dropped'

export interface WorkTaskApiContract {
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
  complete(input: { path: string; note?: string }): Promise<WorkTaskResult<WorkTaskCompleteResult>>
  /** 文章发布短工作：这台电脑上关联的网页事务 ID，或 null。 */
  getAffair(input: { path: string }): Promise<WorkTaskResult<string | null>>
  bindAffair(input: { path: string; affairId: string }): Promise<WorkTaskResult<null>>
  /** 零件修改短工作：第一次运行前的零件外形（这台电脑上保存），或 null。 */
  partBaseline(input: { path: string }): Promise<WorkTaskResult<WorkTaskPartBaselineDto | null>>
  /** The task's current Agent conversation on this device, or null. */
  getSession(input: { path: string }): Promise<WorkTaskResult<string | null>>
  bindSession(input: { path: string; conversationId: string }): Promise<WorkTaskResult<null>>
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
    [{ path: string; note?: string }],
    WorkTaskResult<WorkTaskCompleteResult>
  >('work-task:complete'),
  getAffair: defineIpcCall<[{ path: string }], WorkTaskResult<string | null>>(
    'work-task:get-affair',
  ),
  bindAffair: defineIpcCall<[{ path: string; affairId: string }], WorkTaskResult<null>>(
    'work-task:bind-affair',
  ),
  partBaseline: defineIpcCall<[{ path: string }], WorkTaskResult<WorkTaskPartBaselineDto | null>>(
    'work-task:part-baseline',
  ),
  getSession: defineIpcCall<[{ path: string }], WorkTaskResult<string | null>>(
    'work-task:get-session',
  ),
  bindSession: defineIpcCall<[{ path: string; conversationId: string }], WorkTaskResult<null>>(
    'work-task:bind-session',
  ),
} as const

export const workTaskIpcEvents = {
  changed: 'work-task:changed',
} as const
