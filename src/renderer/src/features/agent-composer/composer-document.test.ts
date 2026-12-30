import { it, expect } from 'vitest'
import { insertReferenceAt, parseMessageParts, referenceAnchor } from '@shared/message-parts'
import {
  bodyPosition,
  editorPosition,
  composerDocument,
  readDocument,
  moveCaret,
} from './composer-document'
import { ComposerUndo } from './use-composer-undo'

it('maps adjacent atoms, both edges, surrogate pairs and trailing LF', () => {
  let value = '😀\n'
  for (const label of ['A', 'B'])
    value = insertReferenceAt(
      value,
      { label, kind: 'file', ref: { type: 'file', path: label } },
      { start: 0, end: 0 },
    ).value
  const parts = parseMessageParts(value),
    doc = composerDocument(parts)
  expect(readDocument(doc)).toMatchObject({ body: parts.body, refs: parts.refs })
  expect(bodyPosition(doc, 2)).toBe(referenceAnchor(parts.refs[1]).length)
  for (let pos = 1; pos <= 6; pos++) expect(editorPosition(doc, bodyPosition(doc, pos))).toBe(pos)
  expect(moveCaret('AB', 'AxxB', 2)).toBe(4)
  expect(moveCaret('AB', 'ABCD', 1)).toBe(1)
})

it('groups typing and keeps IME, voice, reference, card and sent clears independent', () => {
  const u = new ComposerUndo()
  const snap = (value: string) => ({ value, start: value.length, end: value.length })
  u.record(snap(''), snap('a'), 'typing')
  u.record(snap('a'), snap('ab'), 'typing')
  let now = snap('ab')
  for (const kind of ['composition', 'voice', 'reference', 'paste', 'external'] as const) {
    const next = snap(kind === 'external' ? '' : now.value + kind)
    u.record(now, next, kind)
    now = next
  }
  for (let i = 0; i < 5; i++) now = u.travel(now, false)!
  expect(now).toEqual(snap('ab'))
  expect(u.travel(now, false)).toEqual(snap(''))
  expect(u.travel(snap(''), true)).toEqual(now)
})
