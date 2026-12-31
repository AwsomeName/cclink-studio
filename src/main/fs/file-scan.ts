import { setImmediate } from 'node:timers/promises'
import type { DirEntry, FileService } from './file-service'

export const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build'])
const BATCH_SIZE = 5000
const MAX_DIRECTORIES = 5000
const MAX_MATCHES = 5000

interface FileScanOptions {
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

/** Bounded depth-first file search. Unrelated files consume a time slice, not a match slot. */
export async function scanFiles(
  files: FileService,
  root: string,
  matches: (name: string) => boolean,
  warn?: (message: string) => void,
  onDirectory?: (dir: string) => void,
  options?: FileScanOptions,
  traversal?: {
    includeHidden(dir: string): boolean
    skip(dir: string, items: DirEntry[]): boolean
    preferredRootFolder: string
    warningLabel: string
  },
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
    if (found.length >= MAX_MATCHES) {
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
        (traversal?.includeHidden(path)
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
    if (traversal?.skip(dir, items)) continue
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
        if (item.name === traversal?.preferredRootFolder && dir === root) preferred = item.path
        else if (children.length < MAX_DIRECTORIES - visited) children.push(item.path)
        else truncated = true
      } else if (matches(item.name)) {
        if (found.length === MAX_MATCHES) {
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
      [
        traversal?.warningLabel ?? '文件列表不完整',
        skipped && skipped + ' 个目录读取失败',
        truncated && '已达到扫描上限',
      ]
        .filter(Boolean)
        .join('，'),
    )
  return found.sort()
}
