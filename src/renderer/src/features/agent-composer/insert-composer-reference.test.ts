import { it, expect } from 'vitest'
import { parseMessageParts } from '@shared/message-parts'
import { insertComposerReference, migrateSelections } from './insert-composer-reference'
import {
  messageResources,
  remoteReferenceError,
  referenceLimit,
  splitInlineReferences,
  legacyLimit,
} from '../agent-conversations/payload'

const item = {
  id: 'a',
  kind: 'file-range' as const,
  label: 'a',
  ref: { type: 'file-range' as const, path: 'a', sourceSnapshot: 'A', selectedText: 'A' },
}
it('migrates only once, deduplicates and preserves oversized legacy snapshots', () => {
  const migrated = migrateSelections('', [item], '/x')
  expect(migrated.mountedResources).toEqual([])
  expect(migrateSelections(migrated.input, [item], '/x')).toEqual(migrated)
  expect(splitInlineReferences(migrated.input).message).toBe(
    '请结合当前对话查看我选中的文本。[引用1: a]',
  )
  expect(migrateSelections('', [item], '/x', 20).mountedResources[0].detail).toBe(legacyLimit)
  expect(referenceLimit(migrated.input, [], '/y')).toContain('其他工作空间')
})
it('checks line, single and aggregate byte boundaries', () => {
  let value = ''
  for (const [path, text, reason] of [
    ['a', 'x'.repeat(32768), ''],
    ['b', 'x'.repeat(32768), ''],
    ['c', 'y', '64KB'],
    ['d', '汉'.repeat(12000), '32KB'],
    ['e', '\n'.repeat(201), '200'],
  ]) {
    const result = insertComposerReference(
      value,
      { ...item, ref: { ...item.ref, path, sourceSnapshot: text } },
      { start: 0, end: 0 },
      (v) => referenceLimit(v, []),
    )
    if (reason)
      expect(result).toMatchObject({ status: 'rejected', reason: expect.stringContaining(reason) })
    value = result.value
  }
  expect(parseMessageParts(value).refs).toHaveLength(2)
})

it('counts the whole UTF-8 message and restricts remote paths and workspace identity', () => {
  const selection = (path: string) =>
    insertComposerReference(
      '',
      { ...item, ref: { ...item.ref, path, workspaceKey: 'key', selectedText: '中文' } },
      { start: 0, end: 0 },
    ).value
  const v = selection('src/a')
  const full = 'x'.repeat(8192 - new TextEncoder().encode(v).length) + v
  expect(remoteReferenceError(full, [], 'key', 'cclink')).toBeUndefined()
  expect(remoteReferenceError('x' + full, [], 'key', 'cclink')).toContain('8 KiB')
  expect(remoteReferenceError(full, [], 'other', 'codexhost')).toContain('工作空间')
  for (const path of ['/tmp/a', '../a', 'c:/a'])
    expect(remoteReferenceError(selection(path), [], 'key', 'codexhost')).toContain('工作空间')
})

it('accepts only Host attachment copies as whole remote files', () => {
  const file = (path: string, kind: 'file' | 'folder' = 'file') =>
    insertComposerReference(
      '',
      { kind, label: 'a.pdf', ref: { type: kind, path, workspaceKey: 'key' } },
      { start: 0, end: 0 },
    ).value
  const folder = '/attachments/files/' + 'a'.repeat(64) + '/'
  const home = '/Users/me/.codexhost/web'
  for (const path of [
    home + folder + '中文 a.pdf',
    'C:\\Users\\me\\.codexhost\\web' + folder.replaceAll('/', '\\') + 'a.pdf',
  ])
    expect(remoteReferenceError(file(path), [], 'key', 'codexhost')).toBeUndefined()
  for (const value of [
    file('/etc/passwd'),
    file('/Users/me' + folder + 'a.pdf'),
    file(home + folder + '.'),
    file(home + folder + 'a\nb.pdf'),
    file('src/a'),
    file(home + folder + 'x/y'),
    file(home + '/../..' + folder + 'a.pdf'),
    file(home + folder + 'a.pdf', 'folder'),
  ])
    expect(remoteReferenceError(value, [], 'key', 'codexhost')).toContain('工作空间')
  expect(remoteReferenceError(file(home + folder + 'a'), [], 'key', 'cclink')).toContain('工作空间')
  expect(remoteReferenceError(file(home + folder + 'a'), [], 'other', 'codexhost')).toContain(
    '工作空间',
  )
})

it.each(['browser', 'terminal', 'file', 'folder', 'data-source', 'android'] as const)(
  'deduplicates %s across mounts and inline anchors at the 20-item boundary',
  (kind) => {
    const ref = {
      type: kind,
      ...(kind === 'data-source'
        ? { sourceId: 's' }
        : kind === 'file' || kind === 'folder'
          ? { path: 'doc' }
          : { tabId: 't' }),
    }
    const pinned = { id: 'pin', kind, label: 'pin', ref }
    const inline = { ...pinned, id: 'inline', label: 'inline', ref: { ...ref, workspaceKey: '/p' } }
    const others = Array.from({ length: 19 }, (_, i) => ({
      ...item,
      id: String(i),
      ref: { ...item.ref, path: 'path' + i },
    }))
    const draft = insertComposerReference('', inline, { start: 0, end: 0 }).value
    expect(referenceLimit(draft, [...others, pinned], '/p')).toBeUndefined()
    expect(referenceLimit(draft, [...others, pinned, item], '/p')).toContain('20')
    expect(messageResources([pinned, ...others, inline])).toEqual([...others, inline])
    expect(insertComposerReference(draft, inline, { start: 0, end: 0 }).status).toBe('duplicate')
  },
)
it('preserves the last browser target, terminal grants and independent selections', () => {
  const browser = (id: string) => ({
    id,
    label: id,
    kind: 'browser' as const,
    ref: { type: 'browser' as const, tabId: id },
  })
  const terminal = {
    id: 't',
    label: 't',
    kind: 'terminal' as const,
    ref: { type: 'terminal' as const, tabId: 't', terminalMount: 'grant' },
  }
  const text = { ...terminal, ref: { type: 'terminal' as const, tabId: 't', selectedText: 'hi' } }
  const other = { ...terminal, id: 'u', ref: { ...terminal.ref, tabId: 'u' } }
  expect(
    messageResources([browser('a'), browser('b'), terminal, other, text, browser('a'), terminal]),
  ).toEqual([browser('b'), other, text, browser('a'), terminal])
})
