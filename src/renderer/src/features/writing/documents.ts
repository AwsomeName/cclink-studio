import { useSyncExternalStore } from 'react'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { isMarkdownDocumentPath } from '@shared/markdown-document'
import { boundConversationId } from '../../utils/conversation-workspace'
import { getWorkspaceStateOwnerKey } from '../../utils/workspace-state'

export function isManuscript(path: string) {
  return isMarkdownDocumentPath(path) && !/\.(work|longterm|affair)\.md$/i.test(path)
}
export type Manuscript = {
  id: string
  path: string
  time: number
  hidden?: boolean
  detached?: boolean
  changes?: { message: string; path: string }[]
}
const key = (root: string) =>
  'studio.writing.' + JSON.stringify([getWorkspaceStateOwnerKey(), root])
function valid(root: string, path: string) {
  return (
    path.startsWith(root + '/') &&
    isManuscript(path) &&
    !path
      .slice(root.length + 1)
      .split('/')
      .some((p) => !p || p === '.' || p === '..' || /[\\\0]/.test(p))
  )
}
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
const cache = new Map<string, Manuscript[]>()
export function documentList(root: string): Manuscript[] {
  const slot = key(root)
  const found = cache.get(slot)
  if (found) return found
  let rows: Manuscript[] = []
  try {
    const list: unknown = JSON.parse(localStorage.getItem(slot) ?? '[]')
    if (Array.isArray(list))
      rows = list.filter(
        (r) =>
          r &&
          typeof r.path === 'string' &&
          valid(root, r.path) &&
          /^document-[a-f0-9]{64}$/.test(r.id) &&
          Number.isFinite(r.time),
      )
  } catch {
    /* An unreadable index must not prevent editor startup. */
  }
  cache.set(slot, rows)
  return rows
}
export function useDocuments(root: string) {
  return useSyncExternalStore(subscribe, () => documentList(root))
}
function save(root: string, rows: Manuscript[]) {
  localStorage.setItem(key(root), JSON.stringify(rows))
  cache.set(key(root), rows)
  for (const fn of listeners) fn()
}
export async function rememberManuscript(root: string, path: string, replace?: string) {
  if (!valid(root, path)) throw Error('请选择当前项目里的 Markdown 文稿')
  const owner = key(root)
  const candidate = await boundConversationId(
    localWorkspaceRef(root),
    'document',
    crypto.randomUUID(),
  )
  if (key(root) !== owner) throw Error('工作空间已切换')
  const list = documentList(root)
  const existing = list.find((r) => !r.detached && r.path === path)
  if (replace && (!list.some((r) => r.id === replace) || (existing && existing.id !== replace)))
    throw Error('该文稿已有其他会话，或原会话已变化')
  const changes = list.find((r) => r.id === (replace ?? existing?.id))?.changes
  const row = { changes, id: replace ?? existing?.id ?? candidate, path, time: Date.now() }
  save(root, [row, ...list.filter((r) => r.id !== row.id)])
  return row
}
export function hideManuscript(root: string, id: string) {
  save(
    root,
    documentList(root).map((r) => (r.id === id ? { ...r, hidden: true } : r)),
  )
}
export function moveManuscripts(root: string, from: string, to: string) {
  const rows = documentList(root)
  const moved = rows.filter(
    (r) => !r.detached && (r.path === from || r.path.startsWith(from + '/')),
  )
  if (!moved.length) return
  const movedIds = new Set(moved.map((r) => r.id))
  const next = moved.map((r) => {
    const path = to + r.path.slice(from.length)
    return valid(root, path) ? { ...r, path } : { ...r, detached: true }
  })
  // An externally removed destination can still own a conversation. Keep it
  // available for explicit reassignment without attaching it to the new file.
  const targets = new Set(next.filter((r) => !r.detached).map((r) => r.path))
  const retained = rows.filter((r) => !movedIds.has(r.id))
  save(root, [
    ...next,
    ...retained.map((r) => (targets.has(r.path) ? { ...r, detached: true } : r)),
  ])
}

export function noteWritingChange(
  root: string,
  row: Manuscript,
  message: string,
  before: string,
  after: string,
) {
  if (!before || !after || before === after) return
  const rows = documentList(root)
  const current = rows.find((r) => !r.detached && r.id === row.id && r.path === row.path)
  if (!current) return
  const changes = [
    { message, path: row.path.slice(root.length + 1) },
    ...(current.changes ?? []),
  ].slice(0, 100)
  save(
    root,
    rows.map((r) => (r === current ? { ...current, changes } : r)),
  )
}
