import { dirname, join } from 'node:path'
import { legacyJournalNames } from './project-affair-files'
import { setImmediate } from 'node:timers/promises'
import type { DirEntry, FileService } from '../fs/file-service'

export const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build'])
const BATCH_SIZE = 5000
const MAX_DIRECTORIES = 5000
const MAX_TASKS = 5000

interface TaskScanOptions {
  signal: AbortSignal
  prefetch: boolean
}

// FileService cannot abort a disk read. Only the current DFS slot needs a
// cancellation listener. Every issued read already handles its own rejection.
async function waitForDirectory<T>(read: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return read
  signal.throwIfAborted()
  let cancel!: () => void
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
  })
  try {
    return await Promise.race([read, aborted])
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

/** Visit the default task tree first. Unrelated files consume a time slice, not a task slot. */
export async function scanTaskFiles(
  files: FileService,
  root: string,
  matches: (name: string) => boolean,
  warn?: (message: string) => void,
  onDirectory?: (dir: string) => void,
  options?: TaskScanOptions,
): Promise<string[]> {
  const found: string[] = []
  const pending = [root]
  let visited = 0
  let skipped = 0
  let truncated = false
  let entries = 0
  const reads = new Map<string, Promise<{ items: DirEntry[] } | { error: unknown }>>()
  const width = options?.prefetch ? 4 : 1
  while (pending.length) {
    options?.signal.throwIfAborted()
    if (found.length >= MAX_TASKS) {
      truncated = true
      break
    }
    // Keep completed siblings in the same four slots as outstanding reads.
    // A new descendant always has the slot freed by its parent.
    for (let i = pending.length - 1; i >= 0 && reads.size < width; i--) {
      const path = pending[i]!
      if (reads.has(path)) continue
      onDirectory?.(path)
      reads.set(
        path,
        (dirname(path) === join(root, '交办')
          ? files.readDir(path, { showHiddenFiles: true })
          : files.readDir(path)
        ).then(
          (items) => ({ items }),
          (error: unknown) => ({ error }),
        ),
      )
    }
    const dir = pending.pop()!
    const result = await waitForDirectory(reads.get(dir)!, options?.signal)
    reads.delete(dir)
    options?.signal.throwIfAborted()
    visited++
    if (options && visited % 64 === 0) {
      await setImmediate()
      options.signal.throwIfAborted()
    }
    if ('error' in result) {
      if (dir === root) throw result.error
      skipped++
      continue
    }
    const items = result.items
    if (
      dirname(dir) === join(root, '交办') &&
      items.some((item) => legacyJournalNames.includes(item.name))
    )
      continue
    // Reverse insertion keeps traversal in FileService order on a LIFO stack.
    const children: string[] = []
    let preferred: string | undefined
    for (const item of items) {
      if (++entries % BATCH_SIZE === 0) {
        await setImmediate()
        options?.signal.throwIfAborted()
      }
      if (item.symbolicLink || item.name.startsWith('.')) continue
      if (item.type === 'directory') {
        if (SKIP_DIRS.has(item.name)) continue
        if (item.name === '任务' && dir === root) preferred = item.path
        else if (children.length < MAX_DIRECTORIES - visited) children.push(item.path)
        else truncated = true
      } else if (matches(item.name)) {
        if (found.length === MAX_TASKS) {
          truncated = true
          break
        }
        found.push(item.path)
      }
    }
    if (preferred) children.unshift(preferred)
    // Deeper descendants take priority over unvisited siblings; keep the stack bounded.
    const remaining = MAX_DIRECTORIES - visited
    if (children.length + pending.length > remaining) {
      // Only consumed DFS entries count. Keep displaced reads in their slots
      // until the scan ends, bounding unused prefetch to width - 1 in total.
      children.length = Math.min(children.length, remaining)
      pending.splice(0, pending.length + children.length - remaining)
      truncated = true
    }
    pending.push(...children.reverse())
  }
  // Never wait for unused siblings. Their rejection handlers stay attached.
  options?.signal.throwIfAborted()
  if (skipped || truncated)
    warn?.(
      ['任务列表不完整', skipped && skipped + ' 个目录读取失败', truncated && '已达到扫描上限']
        .filter(Boolean)
        .join('，'),
    )
  return found.sort()
}

/** An ambiguous document ID or schedule link must never pick a winner by scan order. */
export function markConflicts<T extends { error?: string | null }>(
  items: T[],
  key: (row: T) => string | null,
  message = '任务编号重复，请移走副本后刷新',
) {
  const seen = new Map<string, T>()
  for (const row of items) {
    const id = key(row)?.toLowerCase()
    if (!id) continue
    const previous = seen.get(id)
    if (previous) row.error = previous.error = message
    seen.set(id, row)
  }
}
