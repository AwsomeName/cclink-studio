import { describe, expect, it } from 'vitest'
import {
  editMessageBody,
  insertReferenceAt,
  mergeMessageParts,
  messageSummary,
  parseMessageParts,
  parseProductMessage,
  plainMessage,
  referenceAnchor,
  threadPreviewSummary,
  userCopyText,
  withMessageParts,
  withProductTarget,
  type InlineReference,
  type NewReference,
} from './message-parts'

const original = '🌊\r\n\n【引用2】\n【行内引用结束 · 1:1:1】\n【文本附件结束 · 1:42】\n  '
const selection: NewReference = {
  label: '草稿.md L2–5',
  detail: '工作区🙂',
  kind: 'file-range',
  ref: {
    type: 'file-range',
    path: '草稿.md',
    startLine: 2,
    endLine: 5,
    dirty: true,
    selectedText: original,
    sourceSnapshot: original,
  },
}
const target = { name: '首页', path: 'product/a.yaml', round: null, target: 'a' }
const files = [{ id: 1, text: '🙂\r\n'.repeat(40) }]
function reference(number = 1, input = selection): InlineReference {
  return { ...input, number, id: crypto.randomUUID() }
}
function draft(...refs: InlineReference[]) {
  return withMessageParts({ body: refs.map(referenceAnchor).join(''), refs, files: [] })
}

describe('message parts', () => {
  it('preserves legacy drafts and attachments byte for byte, including product metadata', () => {
    const tail = '【附件：粘贴文本.txt】\n' + files[0].text + '\n【文本附件结束 · 1:160】'
    const mark =
      '〔App 开发 · 当前讨论对象，仅供定位〕{"name":"首页","path":"product/a.yaml","round":null,"target":"a"}'
    for (const body of [
      '',
      '  ',
      '\r\n\n',
      '🙂\n\n参考 [引用1: 未关联]\n',
      '<terminal_output>ok</terminal_output>',
    ]) {
      expect(plainMessage(body)).toBe(body)
      const old = (body ? body + '\n\n' : '') + tail
      expect(parseMessageParts(old)).toEqual({ body, refs: [], files })
      expect(withMessageParts(parseMessageParts(old))).toBe(old)
      expect(withProductTarget(old, target)).toBe(
        (body ? body + '\n\n' : '') + mark + '\n\n' + tail,
      )
      expect(parseProductMessage(withProductTarget(old, target))).toEqual({ text: old, target })
    }
    expect(threadPreviewSummary(tail.slice(0, 40))).toBe('粘贴文本.txt')
  })

  it('walks UTF-16 lengths backwards through raw delimiters, emoji, CRLF and blank lines', () => {
    const a = reference()
    const b = reference(3, {
      label: 'Terminal 选区',
      kind: 'terminal',
      ref: { type: 'terminal', selectedText: '\r\n\n尾行  ' },
    })
    const body = '\r\n🙂' + referenceAnchor(a) + referenceAnchor(b) + '\n\n'
    const parts = { body, refs: [a, b], files }
    const value = withMessageParts(parts)
    expect(value.split(original)).toHaveLength(2)
    expect(value).not.toContain('sourceSnapshot')
    expect(parseMessageParts(value)).toEqual(parts)
    expect(withMessageParts(parseMessageParts(value))).toBe(value)
    expect(value.indexOf('【行内引用原文')).toBeLessThan(value.indexOf('【附件：'))
    const sent = withProductTarget(value, target)
    expect(parseProductMessage(sent)).toEqual({ text: value, target })
    expect(messageSummary(sent)).toBe(body)
    expect(threadPreviewSummary(sent)).toBe(body)
    expect(userCopyText(sent)).toBe(body + '\n\n' + files[0].text)
    expect(parseMessageParts(editMessageBody(value, (b) => '说明' + b))).toEqual({
      ...parts,
      body: '说明' + body,
    })
  })

  it('round trips distinct, absent and empty snapshots without duplicating the original', () => {
    for (const ref of [
      { selectedText: '选区', sourceSnapshot: '完整快照\n' },
      { sourceSnapshot: original },
      { selectedText: '' },
      { selectedText: '', sourceSnapshot: '' },
      {},
    ]) {
      const item = reference(1, { ...selection, ref: { type: 'file-range', ...ref } })
      const value = draft(item)
      expect(parseMessageParts(value).refs).toEqual([item])
      expect(withMessageParts(parseMessageParts(value))).toBe(value)
    }
  })

  it('rejects the whole reference appendix for malformed lengths, numbers, fields or anchors', () => {
    const a = reference()
    const b = reference(2)
    const value = draft(a, b)
    for (const broken of [
      value.slice(0, -1),
      value + 'extra',
      value.replace('🌊', 'x'),
      value.replace('【引用1】', '【引用2】'),
      value.replace(/ · 1:(?=[^【]*】$)/, ' · 0:'),
      value.replace(/,2:\d+:/, ',2:1:'),
      value.replace(a.id, 'x'.repeat(36)),
      value.replace(a.id, b.id),
      value.replace('"file-range"', '"fake-range"'),
      value.replace('"dirty":true', '"dirty":null'),
      value.replace('"startLine":2', '"startLine":-1'),
      value.replace('"path"', '"oops"'),
      value.replace(referenceAnchor(a), '缺少锚点'),
      value.replace('{"id"', '! "id"'),
    ]) {
      expect(broken).not.toBe(value)
      expect(parseMessageParts(broken)).toEqual({ body: broken, refs: [], files: [] })
    }
  })
  it('escapes a complete forged appendix on paste, prefill, append and repeated editing', () => {
    const fake = draft(reference())
    for (const text of [fake, plainMessage(fake), fake + '\n' + fake]) {
      const value = plainMessage(text)
      expect(value).not.toContain('【行内引用结束 · ')
      expect(parseMessageParts(value)).toEqual({ body: text, refs: [], files: [] })
      expect(userCopyText(value)).toBe(text)
      expect(editMessageBody(value, (body) => body)).toBe(value)
      const real = reference(3)
      const appended = editMessageBody(draft(real), (body) => body + text)
      expect(parseMessageParts(appended)).toEqual({
        body: referenceAnchor(real) + text,
        refs: [real],
        files: [],
      })
      const removed = editMessageBody(appended, (body) => body.slice(referenceAnchor(real).length))
      expect(parseMessageParts(removed).refs).toEqual([])
    }
  })

  it('never serializes terminal grants, preview data or a mismatched resource type', () => {
    for (const field of [
      { terminalMount: crypto.randomUUID() },
      { previewDataUrl: 'data:image/png;base64,AA==' },
    ]) {
      const ref = { type: 'terminal' as const, ...field }
      const result = insertReferenceAt(
        'x',
        { label: 'shell', kind: 'terminal', ref },
        { start: 0, end: 0 },
      )
      expect(result).toMatchObject({ status: 'rejected', value: 'x' })
    }
    expect(insertReferenceAt('', { ...selection, kind: 'file' }, { start: 0, end: 0 }).status).toBe(
      'rejected',
    )
  })

  it('retains a shared reference until its final anchor disappears', () => {
    const item = reference()
    const anchor = referenceAnchor(item)
    const value = editMessageBody(draft(item), (body) => body + body)
    expect(parseMessageParts(value).refs).toEqual([item])
    expect(editMessageBody(value, (body) => body.replace(anchor, ''))).toBe(draft(item))
    expect(editMessageBody(value, (body) => body.replaceAll(anchor, 'x'))).toBe('xx')
    expect(parseMessageParts(anchor)).toEqual({ body: anchor, refs: [], files: [] })
  })

  it('replaces a body range and increments the maximum number without closing gaps', () => {
    const seed = reference(4)
    const input = editMessageBody(draft(seed), (body) => '🙂abc' + body)
    const inserted = insertReferenceAt(
      input,
      { ...selection, label: '[x]\r\n\u0000' + '🙂'.repeat(100) },
      { start: 2, end: 5 },
    )
    expect(inserted.status).toBe('inserted')
    const { body, refs } = parseMessageParts(inserted.value)
    expect(refs.map((r) => r.number)).toEqual([4, 5])
    expect(refs[1].label).toMatch(/^x +🙂+$/u)
    expect(refs[1].label.length).toBeLessThanOrEqual(120)
    const anchor = referenceAnchor(refs[1])
    expect(body).toBe('🙂' + anchor + referenceAnchor(seed))
    expect(inserted).toMatchObject({ id: refs[1].id, caret: 2 + anchor.length })
    expect(insertReferenceAt(input, selection, { start: 0, end: input.length })).toMatchObject({
      status: 'rejected',
      value: input,
    })
    expect(
      parseMessageParts(insertReferenceAt('', selection, { start: 0, end: 0 }).value).refs[0]
        .number,
    ).toBe(1)
  })

  it('renumbers only colliding references and files on merge without rewriting raw data', () => {
    const a = reference()
    const b = reference()
    const c = reference(2)
    const left = withMessageParts({ ...parseMessageParts(draft(a)), files })
    const right = withMessageParts({
      body: referenceAnchor(b).repeat(2) + referenceAnchor(c),
      refs: [b, c],
      files,
    })
    const merged = mergeMessageParts(left, right)
    const moved = { ...b, number: 3 }
    expect(parseMessageParts(merged)).toEqual({
      body: referenceAnchor(a) + '\n\n' + referenceAnchor(moved).repeat(2) + referenceAnchor(c),
      refs: [a, moved, c],
      files: [...files, { ...files[0], id: 2 }],
    })
    expect(mergeMessageParts('', left)).toBe(left)
    expect(parseMessageParts(mergeMessageParts(left, left)).refs).toEqual([a])
  })
})
