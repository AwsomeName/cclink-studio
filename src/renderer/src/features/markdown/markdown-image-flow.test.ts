import { Editor } from '@tiptap/core'
import { NodeSelection } from '@tiptap/pm/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { markdownDocumentExtensions } from './markdown-document-view'
import { parseMarkdownEditorDocument } from './markdown-editor-document'
import { inspectMarkdownEditorBeforeSave } from './markdown-save-guard'
import { insertMarkdownImage, splitAfterSelectedImage } from './markdown-image-flow'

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

function selectImage(index: number) {
  const { doc, tr } = editor.state
  let pos = -1
  doc.descendants((node, offset) => {
    if (['image', 'inlineImage'].includes(node.type.name) && index-- === 0) pos = offset
  })
  editor.view.dispatch(tr.setSelection(NodeSelection.create(doc, pos)))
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
