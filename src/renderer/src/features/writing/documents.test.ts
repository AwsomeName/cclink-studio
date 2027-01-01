// @vitest-environment jsdom
import { expect, it } from 'vitest'
import {
  documentList,
  isManuscript,
  moveManuscripts,
  rememberManuscript,
  hideManuscript,
} from './documents'
import { localWorkspaceRef } from '@shared/workspace-ref'
import {
  boundMessage,
  editableBoundText,
  useBoundTab,
} from '../agent-conversations/bound-tab-context'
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
