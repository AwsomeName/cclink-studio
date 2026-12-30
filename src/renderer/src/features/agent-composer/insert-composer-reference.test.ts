import { it, expect } from 'vitest'
import { parseMessageParts } from '@shared/message-parts'
import { insertComposerReference, migrateSelections } from './insert-composer-reference'
import {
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
