export type TaskResult<T> = { success: true; data: T } | { success: false; error: string }

export type TaskListResult<T> = TaskResult<T[]> & { warning?: string }

export function parseTaskChangedEvent(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 4096 &&
    value.startsWith('/')
    ? value
    : null
}

export type WorkTaskGitResult =
  | { state: 'committed'; commit: string }
  | { state: 'not-repository' | 'unverified' | 'failed'; message: string }
