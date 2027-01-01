// @vitest-environment jsdom
import { expect, it } from 'vitest'
import {
  documentList,
  isManuscript,
  reconcileManuscriptDestination,
  rememberManuscript,
  hideManuscript,
} from './documents'
import { localWorkspaceRef } from '@shared/workspace-ref'
import {
  boundMessage,
  editableBoundText,
  useBoundTab,
} from '../agent-conversations/bound-tab-context'
function moveManuscripts(
  root: string,
  from: string,
  to: string,
  operationId = crypto.randomUUID(),
) {
  reconcileManuscriptDestination(root, to, { from, operationId })
}
it('keeps file identity after a folder move, removal and explicit reassignment, scoped by workspace', async () => {
  const a = await rememberManuscript('/a', '/a/d/稿.md')
  expect(isManuscript('old.work.md')).toBe(false)
  expect(isManuscript('test.markdown')).toBe(true)
  expect((await rememberManuscript('/b', '/b/d/稿.md')).id).not.toBe(a.id)
  moveManuscripts('/a', '/a/d', '/a/new')
  expect(documentList('/a')[0]).toMatchObject({ path: '/a/new/稿.md', id: a.id })
  hideManuscript('/a', a.id)
  expect(documentList('/a')[0].hidden).toBe(true)
  const b = await rememberManuscript('/a', '/a/new/稿.md')
  expect(b.id).toBe(a.id)
  expect((await rememberManuscript('/a', '/a/new/新.md', b.id)).id).toBe(a.id)
  await expect(rememberManuscript('/a', '/a/../b/x.md')).rejects.toThrow()
  useBoundTab.setState(
    {
      tabId: 't',
      phase: 'ready',
      conversationId: a.id,
      current: () => true,
      retry: () => {},
      workspacePath: '/a',
      manuscript: 'new/新.md',
    },
    true,
  )
  const wire = boundMessage('修改', a.id, localWorkspaceRef('/a'))
  expect(wire).toContain('new/新.md')
  expect(editableBoundText(wire, a.id)).toBe('修改')
  expect(boundMessage('修改', a.id, localWorkspaceRef('/b'))).toBe('修改')
  useBoundTab.setState(null, true)
})
it('associates observed changes only with the completed reply, retaining its original path', async () => {
  const { noteWritingChange } = await import('./documents')
  const row = await rememberManuscript('/docs', '/docs/book.md')
  noteWritingChange('/docs', row, 'reply', 'before', 'after')
  noteWritingChange('/docs', row, 'question', 'after', 'after')
  moveManuscripts('/docs', row.path, '/docs/renamed.md')
  noteWritingChange('/docs', row, 'late', 'before', 'after')
  await rememberManuscript('/docs', '/docs/renamed.md')
  expect(documentList('/docs')[0].changes).toEqual([{ message: 'reply', path: 'book.md' }])
})

it('keeps a displaced writing conversation for reassignment without binding it to a different file', async () => {
  const root = '/moved'
  const old = await rememberManuscript(root, root + '/a.md')
  const moved = await rememberManuscript(root, root + '/b.md')
  moveManuscripts(root, moved.path, old.path)
  expect(documentList(root).find((r) => r.id === old.id)).toMatchObject({ detached: true })
  expect((await rememberManuscript(root, old.path)).id).toBe(moved.id)
  moveManuscripts(root, old.path, root + '/c.md')
  expect((await rememberManuscript(root, root + '/original.md', old.id)).id).toBe(old.id)
  expect((await rememberManuscript(root, root + '/c.md')).id).toBe(moved.id)
})

it('does not let an ordinary file moved onto a missing manuscript inherit the old conversation', async () => {
  const root = '/reuse'
  const old = await rememberManuscript(root, root + '/稿.md')
  moveManuscripts(root, root + '/普通文件.md', old.path)
  const fresh = await rememberManuscript(root, old.path)
  expect(fresh.id).not.toBe(old.id)
  expect(documentList(root).find((r) => r.id === old.id)?.detached).toBe(true)
  expect((await rememberManuscript(root, root + '/找回.md', old.id)).id).toBe(old.id)
})

it('only transfers known manuscripts when a folder replaces missing paths', async () => {
  const root = '/folder-reuse'
  const moved = await rememberManuscript(root, root + '/新目录/甲.md')
  const old = await rememberManuscript(root, root + '/旧目录/乙.md')
  const neighbor = await rememberManuscript(root, root + '/旧目录2/乙.md')
  moveManuscripts(root, root + '/新目录', root + '/旧目录')
  expect((await rememberManuscript(root, old.path)).id).not.toBe(old.id)
  expect((await rememberManuscript(root, root + '/旧目录/甲.md')).id).toBe(moved.id)
  expect((await rememberManuscript(root, neighbor.path)).id).toBe(neighbor.id)
})

it('preserves the moved conversation across journal replay but detaches on a fresh creation', async () => {
  const root = '/replayed'
  const path = root + '/new.md'
  const old = await rememberManuscript(root, root + '/old.md')
  const operationId = crypto.randomUUID()
  moveManuscripts(root, old.path, path, operationId)
  expect((await rememberManuscript(root, path)).id).toBe(old.id)
  moveManuscripts(root, old.path, path, operationId)
  expect((await rememberManuscript(root, path)).id).toBe(old.id)
  reconcileManuscriptDestination(root, path)
  expect((await rememberManuscript(root, path)).id).not.toBe(old.id)
})
