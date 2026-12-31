import type {
  ProjectAdvance,
  ProjectAffairItem,
  ProjectAffairSnapshot,
  CreateProjectAffair,
  SaveProjectPlan,
} from '../project-affair/project-affair'
import { defineIpcCall } from './contract'
import {
  type TaskResult as ProjectAffairResult,
  type TaskListResult as WorkListResult,
} from './task-common'
export interface ProjectAffairApiContract {
  listProjectAffairs(nativeRoot?: string): Promise<WorkListResult<ProjectAffairItem>>
  readProjectAffair(input: { path: string }): Promise<ProjectAffairResult<ProjectAffairSnapshot>>
  createProjectAffair(
    input: CreateProjectAffair,
  ): Promise<ProjectAffairResult<ProjectAffairSnapshot>>
  advanceProjectAffair(input: ProjectAdvance): Promise<ProjectAffairResult<null>>
  saveProjectPlan(input: SaveProjectPlan): Promise<ProjectAffairResult<ProjectAffairSnapshot>>
  /** The task's current Agent conversation on this device, or null. */
  getSession(input: { path: string }): Promise<ProjectAffairResult<string | null>>
  bindSession(input: { path: string; conversationId: string }): Promise<ProjectAffairResult<null>>
  /** Fires with the project root whenever a task file changed through Studio. */
  onChanged(callback: (root: string) => void): () => void
}

export const projectAffairIpc = {
  listProjectAffairs: defineIpcCall<[nativeRoot?: string], WorkListResult<ProjectAffairItem>>(
    'project-affair:project-affairs',
  ),
  readProjectAffair: defineIpcCall<[{ path: string }], ProjectAffairResult<ProjectAffairSnapshot>>(
    'project-affair:read-project-affair',
  ),
  createProjectAffair: defineIpcCall<
    [CreateProjectAffair],
    ProjectAffairResult<ProjectAffairSnapshot>
  >('project-affair:create-project-affair'),
  advanceProjectAffair: defineIpcCall<[ProjectAdvance], ProjectAffairResult<null>>(
    'project-affair:advance-project-affair',
  ),
  saveProjectPlan: defineIpcCall<[SaveProjectPlan], ProjectAffairResult<ProjectAffairSnapshot>>(
    'project-affair:save-project-plan',
  ),
  getSession: defineIpcCall<[{ path: string }], ProjectAffairResult<string | null>>(
    'project-affair:get-session',
  ),
  bindSession: defineIpcCall<[{ path: string; conversationId: string }], ProjectAffairResult<null>>(
    'project-affair:bind-session',
  ),
} as const

export const projectAffairIpcEvents = {
  changed: 'project-affair:changed',
} as const
