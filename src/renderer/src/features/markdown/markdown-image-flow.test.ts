import { Editor } from '@tiptap/core'
import { history } from '@tiptap/pm/history'
import { NodeSelection } from '@tiptap/pm/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMarkdownDocument, markdownDocumentExtensions } from './markdown-document-view'
import { inspectMarkdownRoundTrip } from './markdown-codec'
import { parseMarkdownEditorDocument } from './markdown-editor-document'
import { inspectMarkdownEditorBeforeSave } from './markdown-save-guard'
import {
  insertMarkdownImage,
  trackMarkdownImageInsertion,
  moveMarkdownImage,
  splitAfterSelectedImage,
} from './markdown-image-flow'

let editor: Editor
const plain = '![甲](a.png)'
const sized = '<img src="b.png" alt="乙" width="160">'
function load(source: string) {
  editor.commands.setContent(parseMarkdownEditorDocument(editor, source), { emitUpdate: false })
  editor.state.doc.check()
}

function reopen() {
  const save = inspectMarkdownEditorBeforeSave(editor)
  expect(save.diagnostics).toEqual([])
  expect(save.safeToSave).toBe(true)
  load(save.markdown)
  return save.markdown
}

function imagePosition(index: number) {
  const { doc } = editor.state
  let pos = -1
  doc.descendants((node, offset) => {
    if (['image', 'inlineImage'].includes(node.type.name) && index-- === 0) pos = offset
  })
  expect(pos).toBeGreaterThanOrEqual(0)
  return pos
}

function selectImage(index: number) {
  const { doc, tr } = editor.state
  editor.view.dispatch(tr.setSelection(NodeSelection.create(doc, imagePosition(index))))
}

beforeEach(() => {
  vi.stubGlobal('window', { HTMLUnknownElement: class {} })
  editor = new Editor({
    element: null,
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    extensions: markdownDocumentExtensions(2, {}),
  })
})

afterEach(() => {
  editor.destroy()
  vi.unstubAllGlobals()
})

describe('Markdown image flow', () => {
  it.each([sized, sized.replace('alt="乙"', 'alt=""')])(
    'preserves spaces at both cell edges when editing another column (%s)',
    (image) => {
      const cell = '\u00a0' + image + '\u3000'
      const source = '| 日期 | 照片 |\n| --- | --- |\n| 早上 | ' + cell + ' |\n'
      expect(loadMarkdownDocument(editor, source)).toEqual([])
      expect(editor.state.doc.nodeAt(imagePosition(0))?.attrs.width).toBe(160)
      let position = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.text === '早上') position = pos
      })
      expect(position).toBeGreaterThan(0)
      editor.view.dispatch(editor.state.tr.insertText('今天', position))
      const save = inspectMarkdownEditorBeforeSave(editor, source)
      expect(save.safeToSave).toBe(true)
      expect(save.markdown).toContain('今天早上')
      expect(save.markdown).toContain(cell)
      expect(save.reparsedMarkdown).toBe(save.markdown)
      expect(inspectMarkdownRoundTrip(source, source.replace(cell, image)).equivalent).toBe(false)
    },
  )

  it.each(['\u00a0', '\u3000', '&nbsp;'])(
    'keeps both sized images on adjacent lines after editing a recovered draft (%j)',
    (space) => {
      const source = '正文\n\n' + space + sized + '\n' + sized + '\n\n记录\n'
      expect(loadMarkdownDocument(editor, source)).toEqual([])
      expect(editor.state.doc.nodeAt(imagePosition(1))?.attrs.width).toBe(160)
      editor.view.dispatch(editor.state.tr.insertText('新增', editor.state.doc.content.size - 1))
      const save = inspectMarkdownEditorBeforeSave(editor, source)
      expect(save.diagnostics).toEqual([])
      expect(save.markdown).toBe(source.replace('记录', '记录新增'))
      expect(save.reparsedMarkdown).toBe(save.markdown)
      expect(loadMarkdownDocument(editor, save.markdown)).toEqual([])
      expect(editor.state.doc.nodeAt(imagePosition(0))?.attrs.width).toBe(160)
    },
  )

  it('edits the table while preserving spaces beside an image and literal private-use text', () => {
    const cell = '图片\u00a0' + sized + '\u3000说明'
    const source = '| 时间 | 记录 |\n| --- | --- |\n| 上午\uE000 | ' + cell + ' |\n'
    expect(loadMarkdownDocument(editor, source)).toEqual([])
    editor.state.doc.check()
    editor.view.dispatch(editor.state.tr.insertText('新', imagePosition(0) + 2))
    const save = inspectMarkdownEditorBeforeSave(editor, source)
    expect(save.diagnostics).toEqual([])
    expect(save.markdown).toContain(cell.replace('说明', '新说明'))
    expect(save.markdown).toContain('上午\uE000')
    expect(save.reparsedMarkdown).toBe(save.markdown)
    expect(loadMarkdownDocument(editor, save.markdown)).toEqual([])
    expect(editor.state.doc.nodeAt(imagePosition(0))?.attrs.width).toBe(160)
  })

  it.each(['\u00a0', '\u3000'])(
    'keeps a space beside a resized image through save and reopen (%j)',
    (space) => {
      const tag = '<img src="notes.assets/image-1.png" alt="image-1.png" width="441">'
      const source = ['正文', space + tag, '## 计划', tag + space].join('\n\n')
      expect(loadMarkdownDocument(editor, source)).toEqual([])
      expect(editor.state.doc.nodeAt(imagePosition(0))?.type.name).toBe('inlineImage')
      editor.view.dispatch(editor.state.tr.insertText('新增', 1))
      const save = inspectMarkdownEditorBeforeSave(editor, source)
      expect(save.diagnostics).toEqual([])
      expect(save.markdown).toBe('新增' + source)
      expect(save.reparsedMarkdown).toBe(save.markdown)
      expect(loadMarkdownDocument(editor, save.markdown)).toEqual([])
      expect(editor.state.doc.nodeAt(imagePosition(1))?.attrs.width).toBe(441)
    },
  )

  it('tracks queued paste events together across earlier edits without moving the live caret', () => {
    load('前段\n\n末段')
    editor.commands.setTextSelection(5)
    const first = trackMarkdownImageInsertion(editor)
    const second = trackMarkdownImageInsertion(editor)
    try {
      editor.view.dispatch(editor.state.tr.insertText('新', 1))
      editor.commands.setTextSelection(2)
      expect(first.insert('/a.png', 'a.png')).toBe(true)
      expect(first.insert('/b.png', 'b.png')).toBe(true)
      expect(second.insert('/c.png', 'c.png')).toBe(true)
      expect(editor.state.selection.from).toBe(2)
      expect(reopen().trim()).toBe('新前段\n\n![a.png](a.png)![b.png](b.png)![c.png](c.png)末段')
    } finally {
      first.dispose()
      second.dispose()
    }
  })

  it('does not overwrite replacement text when the original selection was edited', () => {
    load('保留文字')
    editor.commands.setTextSelection({ from: 1, to: 5 })
    const anchor = trackMarkdownImageInsertion(editor)
    try {
      editor.view.dispatch(editor.state.tr.insertText('已改动'))
      expect(anchor.insert('/a.png', 'a.png')).toBe(false)
      expect(editor.state.doc.textContent).toBe('已改动')
    } finally {
      anchor.dispose()
    }
  })

  it('appends a delayed batch to its selected figure even after moving the caret', () => {
    load(sized + '\n\n说明')
    selectImage(0)
    const anchor = trackMarkdownImageInsertion(editor)
    try {
      editor.commands.setTextSelection(3)
      expect(anchor.insert('/a.png', 'a.png')).toBe(true)
      expect(anchor.insert('/c.png', 'c.png')).toBe(true)
      expect(editor.state.selection.$from.parent.textContent).toBe('说明')
      expect(reopen().trim()).toBe(sized + '![a.png](a.png)![c.png](c.png)\n\n说明')
    } finally {
      anchor.dispose()
    }
  })

  it('keeps the title through resize, drag, reopen and clearing the width', () => {
    load('![甲](a.png "春 & 秋")\n\n' + sized)
    editor.view.dispatch(editor.state.tr.setNodeAttribute(imagePosition(0), 'width', 208))
    const tag = '<img src="a.png" alt="甲" title="春 &amp; 秋" width="208">'
    expect(reopen().trim()).toBe(tag + '\n\n' + sized)
    expect(editor.state.doc.nodeAt(imagePosition(0))?.attrs.title).toBe('春 & 秋')
    const transaction = moveMarkdownImage(editor.state, imagePosition(0), imagePosition(1), true)
    editor.view.dispatch(transaction!)
    expect(reopen().trim()).toBe(sized + tag)
    editor.view.dispatch(editor.state.tr.setNodeAttribute(imagePosition(1), 'width', null))
    expect(reopen().trim()).toBe(sized + '![甲](a.png "春 & 秋")')
  })

  it.each([plain + plain, plain + ' ' + sized, sized + plain, sized + sized, sized + ' ' + sized])(
    'retains one image paragraph on reopen: %s',
    (source) => {
      load(source)
      expect(reopen().trim()).toBe(source)
      expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
      expect(editor.state.doc.firstChild?.firstChild?.type.name).toBe('inlineImage')
      expect(editor.state.doc.firstChild?.lastChild?.type.name).toBe('inlineImage')
    },
  )

  it('preserves soft line breaks and separate paragraphs in older files', () => {
    load(plain + '\n' + plain + ' ' + plain + '\n\n' + sized)
    reopen()
    const doc = editor.state.doc
    expect(doc.child(0).type.name).toBe('image')
    expect(doc.child(1).childCount).toBe(3)
    expect(doc.child(2).type.name).toBe('image')
  })

  it('appends successive pastes, inserts next to a selection and splits without deleting', () => {
    for (const name of ['a.png', 'c.png']) insertMarkdownImage(editor, '/dir/' + name, name)
    selectImage(0)
    insertMarkdownImage(editor, '/dir/b.png', 'b.png')
    expect(reopen().trim()).toBe('![a.png](a.png)![b.png](b.png)![c.png](c.png)')
    selectImage(1)
    expect(splitAfterSelectedImage(editor)).toBe(true)
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph')
    expect(reopen().trim()).toBe('![a.png](a.png)![b.png](b.png)\n\n![c.png](c.png)')
  })

  it('extends a reopened standalone figure without losing its saved width, then resizes just its neighbour', () => {
    load(sized)
    selectImage(0)
    insertMarkdownImage(editor, '/dir/x.png', 'x.png')
    selectImage(1)
    editor.view.dispatch(
      editor.state.tr.setNodeAttribute(editor.state.selection.from, 'width', 208),
    )
    expect(reopen().trim()).toBe(sized + '<img src="x.png" alt="x.png" width="208">')
    expect(editor.state.doc.firstChild?.lastChild?.attrs.width).toBe(208)
  })

  it('starts a separate line after a selected figure when Enter precedes paste', () => {
    load(plain)
    selectImage(0)
    expect(splitAfterSelectedImage(editor)).toBe(true)
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph')
    insertMarkdownImage(editor, '/dir/x.png', 'x.png')
    expect(reopen().trim()).toBe(plain + '\n\n![x.png](x.png)')
  })
})

describe('moving existing images into a row', () => {
  const last = '![丙](c.png "图注")'
  function move(from: number, to: number, after: boolean) {
    const tr = moveMarkdownImage(editor.state, imagePosition(from), imagePosition(to), after)
    expect(tr).not.toBeNull()
    editor.view.dispatch(tr!)
    editor.state.doc.check()
  }

  it.each([true, false])(
    'joins existing figures on either side, retaining width, caption and relative source (after=%s)',
    (after) => {
      load([sized, last].join('\n\n'))
      move(1, 0, after)
      expect(reopen().trim()).toBe(after ? sized + last : last + sized)
      expect(editor.state.doc.firstChild!.childCount).toBe(2)
    },
  )

  it('maps positions when moving forward across text and undoes in one step', () => {
    const source = [plain, '保留正文', sized].join('\n\n')
    load(source)
    // A headless editor does not mount the StarterKit view plugins.
    editor.registerPlugin(history())
    move(0, 1, true)
    expect(editor.getMarkdown().trim()).toBe('保留正文\n\n' + sized + plain)
    expect(editor.commands.undo()).toBe(true)
    expect(editor.getMarkdown().trim()).toBe(source)
    expect(editor.commands.redo()).toBe(true)
    expect(reopen().trim()).toBe('保留正文\n\n' + sized + plain)
  })

  it('allows reordering in a row and dropping into an existing row', () => {
    load(plain + ' ' + sized + '\n\n' + last)
    move(0, 1, true)
    expect(reopen().trim()).toBe(sized + ' ' + plain + '\n\n' + last)
    move(2, 1, false)
    expect(reopen().trim()).toBe(sized + ' ' + last + plain)
  })

  it('moves only the indicated picture even with duplicate sources', () => {
    const duplicate = '![另一个标题](a.png)'
    load(plain + ' ' + duplicate + '\n\n' + sized)
    move(1, 2, true)
    expect(reopen().trim()).toBe(plain + '\n\n' + sized + duplicate)
  })

  it('keeps surrounding text and table images intact', () => {
    load('开始' + plain + '结束\n\n' + sized + '\n\n| 记录 |\n| --- |\n| ' + last + ' |')
    expect(moveMarkdownImage(editor.state, imagePosition(0), imagePosition(2), true)).toBeNull()
    expect(moveMarkdownImage(editor.state, imagePosition(2), imagePosition(0), true)).toBeNull()
    move(0, 1, false)
    expect(reopen()).toContain('开始结束\n\n' + plain + sized)
  })

  it('does not consume a separator when dropping the middle picture back in place', () => {
    load([plain, sized, last].join(' '))
    expect(moveMarkdownImage(editor.state, imagePosition(1), imagePosition(0), true)).toBeNull()
    expect(moveMarkdownImage(editor.state, imagePosition(1), imagePosition(2), false)).toBeNull()
  })

  it('shows the surviving figure and its caption immediately, as on reopen', () => {
    load(plain + ' ' + sized + '\n\n' + last)
    move(0, 2, true)
    const remaining = editor.state.doc.firstChild
    expect(remaining?.type.name).toBe('image')
    expect(remaining?.attrs).toMatchObject({ alt: '乙', width: 160 })
    reopen()
    expect(editor.state.doc.firstChild?.eq(remaining!)).toBe(true)
  })

  it('does not dirty a no-op drop or a missing target', () => {
    load(plain + ' ' + sized)
    for (const [from, to, after] of [
      [0, 0, true],
      [0, 1, false],
      [1, 0, true],
    ] as const) {
      expect(
        moveMarkdownImage(editor.state, imagePosition(from), imagePosition(to), after),
      ).toBeNull()
    }
    expect(moveMarkdownImage(editor.state, imagePosition(0), 999, false)).toBeNull()
  })
})
