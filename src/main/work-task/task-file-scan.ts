import { dirname, join } from 'node:path'
import { legacyJournalNames } from './project-affair-files'
import { setImmediate } from 'node:timers/promises'
import type { FileService } from '../fs/file-service'

export const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build'])
const BATCH_SIZE = 5000
const MAX_DIRECTORIES = 5000
const MAX_TASKS = 5000

/** Visit the default task tree first. Unrelated files consume a time slice, not a task slot. */
export async function scanTaskFiles(
  files: FileService,
  root: string,
  matches: (name: string) => boolean,
  warn?: (message: string) => void,
  onDirectory?: (dir: string) => void,
): Promise<string[]> {
  const found: string[] = []
  const pending = [root]
  let visited = 0
  let skipped = 0
  let truncated = false
  let entries = 0
  while (pending.length) {
    const dir = pending.pop()!
    onDirectory?.(dir)
    visited++
    if (found.length >= MAX_TASKS) {
      truncated = true
      break
    }
    const orderFolder = dirname(dir) === join(root, '交办')
    const items = await files
      .readDir(dir, orderFolder ? { showHiddenFiles: true } : undefined)
      .catch((error: unknown) => {
        if (dir === root) throw error
        skipped++
        return []
      })
    if (orderFolder && items.some((item) => legacyJournalNames.includes(item.name))) continue
    // Reverse insertion keeps traversal in FileService order on a LIFO stack.
    const children: string[] = []
    let preferred: string | undefined
    for (const item of items) {
      if (++entries % BATCH_SIZE === 0) await setImmediate()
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
      children.length = Math.min(children.length, remaining)
      pending.splice(0, pending.length + children.length - remaining)
      truncated = true
    }
    pending.push(...children.reverse())
  }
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
