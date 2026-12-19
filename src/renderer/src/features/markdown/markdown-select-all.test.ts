import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import TaskItem from '@tiptap/extension-task-item'
import TaskList from '@tiptap/extension-task-list'
import { Table } from '@tiptap/extension-table'
import { TableRow } from '@tiptap/extension-table-row'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import { AllSelection, EditorState, TextSelection } from '@tiptap/pm/state'
import { undoDepth, history } from '@tiptap/pm/history'
import type { Node } from '@tiptap/pm/model'
import { describe, expect, it } from 'vitest'
import { MarkdownListItem } from './markdown-list-item'
import { nextMarkdownSelection } from './markdown-select-all'

const schema = getSchema([
  StarterKit.configure({ listItem: false }),
  MarkdownListItem,
  TaskList,
  TaskItem.configure({ nested: true }),
  Table,
  TableRow,
  TableCell,
  TableHeader,
])
const p = (text: string) => schema.node('paragraph', null, text ? schema.text(text) : undefined)
const li = (...children: Node[]) => schema.node('listItem', null, children)
const ul = (...items: Node[]) => schema.node('bulletList', null, items)
function fixture(block: Node) {
  const doc = schema.node('doc', null, [p('Before'), block, p('After')])
  doc.check()
  const start = (word: string) => {
    let index = -1
    doc.descendants((node, pos) => {
      if (node.isText && node.text === word) index = pos
    })
    if (index < 0) throw Error(word)
    return index
  }
  let state = EditorState.create({ doc, plugins: [history()] })
  return {
    start,
    place(from: number, to = from) {
      state = state.apply(state.tr.setSelection(TextSelection.create(doc, from, to)))
    },
    step(ack = false) {
      const next = nextMarkdownSelection(state, ack)
      if (!next) return null
      state = state.apply(state.tr.setSelection(next))
      expect(state.doc).toBe(doc)
      expect(undoDepth(state)).toBe(0)
      return next instanceof AllSelection ? 'ALL' : doc.textBetween(next.from, next.to, '|')
    },
    replace(text: string) {
      return state.apply(state.tr.insertText(text)).doc
    },
  }
}

describe('progressive Markdown selection', () => {
  it('expands an existing reversed range across marks and hard breaks, then stays at the document', () => {
    const f = fixture(
      schema.node('paragraph', null, [
        schema.text('Left'),
        schema.node('hardBreak'),
        schema.text('Right', [schema.mark('bold')]),
      ]),
    )
    f.place(f.start('Right') + 2, f.start('Left') + 1)
    expect(f.step()).toBe('LeftRight')
    expect(f.step()).toBe('ALL')
    expect(f.step()).toBe('ALL')
    f.place(f.start('Before') + 1)
    expect(f.step()).toBe('Before')
  })
  it('stops at the nearest list, even when the last item contains a nested list', () => {
    const f = fixture(
      schema.node('orderedList', null, [
        li(p('Book')),
        li(p('Pack'), ul(li(p('Camera')), li(p('Coat')))),
      ]),
    )
    f.place(f.start('Pack'))
    expect(f.step()).toBe('Pack')
    expect(f.step()).toBe('Book|Pack|Camera|Coat')
    expect(f.step()).toBe('ALL')
    f.place(f.start('Camera') + 2)
    expect(f.step()).toBe('Camera')
    expect(f.step()).toBe('Camera|Coat')
    expect(f.step()).toBe('ALL')
    f.place(f.start('Coat') + 1, f.start('Book') + 2)
    expect(f.step()).toBe('Book|Pack|Camera|Coat')
    f.place(f.start('Before'), f.start('Book'))
    expect(f.step()).toBe('ALL')
  })
  it('leaves child items and task state intact on replacement', () => {
    const task = (text: string, checked = false) => schema.node('taskItem', { checked }, [p(text)])
    const f = fixture(
      schema.node('taskList', null, [
        schema.node('taskItem', { checked: true }, [
          p('Done'),
          schema.node('taskList', null, [task('Child')]),
        ]),
        task('Next'),
      ]),
    )
    f.place(f.start('Done'))
    expect(f.step()).toBe('Done')
    const result = f.replace('Updated').child(1)
    expect(result.firstChild?.attrs.checked).toBe(true)
    expect(result.textContent).toBe('UpdatedChildNext')
    expect(f.step()).toBe('Done|Child|Next')
    expect(f.step()).toBe('ALL')
  })
  it('selects only the current paragraph of a multi-block item and handles numbered headings', () => {
    const f = fixture(
      ul(
        li(schema.node('heading', { level: 3 }, schema.text('Title')), p('-detail')),
        li(p('End')),
      ),
    )
    f.place(f.start('Title'))
    expect(f.step()).toBe('Title')
    f.place(f.start('-detail'))
    expect(f.step()).toBe('-detail')
    expect(f.step()).toBe('Title|-detail|End')
    expect(f.step()).toBe('ALL')
  })
  it('skips an identical list range and never promotes an empty caret on the first press', () => {
    const f = fixture(ul(li(p('Solo'))))
    f.place(f.start('Solo'))
    expect(f.step()).toBe('Solo')
    expect(f.step()).toBe('ALL')
    const g = fixture(ul(li(p('')), li(p('Two'))))
    g.place(g.start('Two') - 4)
    expect(g.step()).toBeNull()
    expect(g.step(true)).toBe('|Two')
    expect(g.step()).toBe('ALL')
    const h = fixture(p(''))
    h.place(h.start('After') - 2)
    expect(h.step()).toBeNull()
    expect(h.step(true)).toBe('ALL')
  })
  it('keeps native full document selection inside code and table cells', () => {
    for (const block of [
      schema.node('codeBlock', null, schema.text('Code')),
      schema.node('table', null, [
        schema.node('tableRow', null, [schema.node('tableCell', null, [p('Code')])]),
      ]),
    ]) {
      const f = fixture(block)
      f.place(f.start('Code'))
      expect(f.step()).toBe('ALL')
    }
  })
})
