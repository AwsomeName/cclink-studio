import {
  type TaskResult as HistoryResult,
  type TaskListResult as WorkListResult,
} from './task-common'
export type { TaskResult as HistoryResult, TaskListResult as WorkListResult } from './task-common'
import { defineIpcCall } from './contract'
import type {
  HistoryDocument,
  HistoryMode,
  HistoryParseError,
  HistoryStatus,
} from '../history/history-file'

export interface HistorySnapshotDto {
  path: string
  relativePath: string
  hash: string
  document: HistoryDocument | null
  error: HistoryParseError | null
}

export interface HistoryListItemDto {
  path: string
  relativePath: string
  title: string
  status: HistoryStatus | null
  customMode?: { id: string; version: number; name: string; picked: number }
  mode: HistoryMode | null
  id: string | null
  error: string | null
}

export interface HistoryApiContract {
  list(): Promise<WorkListResult<HistoryListItemDto>>
  read(input: { path: string }): Promise<HistoryResult<HistorySnapshotDto>>
  getAffair(input: { path: string }): Promise<HistoryResult<string | null>>
  getSession(input: { path: string }): Promise<HistoryResult<string | null>>
  onChanged(callback: (root: string) => void): () => void
}
export const historyIpc = {
  list: defineIpcCall<[], WorkListResult<HistoryListItemDto>>('history:list'),
  read: defineIpcCall<[{ path: string }], HistoryResult<HistorySnapshotDto>>('history:read'),
  getAffair: defineIpcCall<[{ path: string }], HistoryResult<string | null>>('history:get-affair'),
  getSession: defineIpcCall<[{ path: string }], HistoryResult<string | null>>(
    'history:get-session',
  ),
} as const

export const historyIpcEvents = {
  changed: 'history:changed',
} as const
