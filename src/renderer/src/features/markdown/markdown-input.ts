import { Extension, InputRule, markInputRule, wrappingInputRule } from '@tiptap/core'
import { closeHistory, undo } from '@tiptap/pm/history'
import type { NodeType } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { applyMarkdownTaskInputShortcut } from './markdown-editor-shortcuts'

const fence = /^(?:`{3}|·{3}|｀{3}|~{3})([\w+#.-]*)$/
const markerUndo = new PluginKey<'fence' | 'space' | null>('markdownMarkerUndo')

function chineseWrappingRule(find: RegExp, type: NodeType): InputRule {
  const rule = wrappingInputRule({ find, type })
  return new InputRule({
    find,
    handler(props) {
      const result = rule.handler(props)
      if (props.state.tr.docChanged) closeHistory(props.state.tr).setMeta(markerUndo, 'space')
      return result
    },
  })
}

function convertFence(view: EditorView): boolean {
  const { selection, schema, tr } = view.state
  const { $from } = selection
  if (view.composing || !selection.empty || $from.parent.type !== schema.nodes.paragraph)
    return false
  const match = fence.exec($from.parent.textBetween(0, $from.parentOffset, '', '\ufffc'))
  const parent = $from.node(-1)
  const index = $from.index(-1)
  if (!match || !parent.canReplaceWith(index, index + 1, schema.nodes.codeBlock)) return false
  tr.delete($from.start(), $from.pos)
  tr.setBlockType($from.start(), $from.start(), schema.nodes.codeBlock, {
    language: match[1] || null,
  })
  view.dispatch(closeHistory(tr).setMeta(markerUndo, 'fence').scrollIntoView())
  return true
}

export const MarkdownInput = Extension.create({
  name: 'markdownInput',
  priority: 1100,
  addInputRules() {
    const { marks, nodes } = this.editor.schema
    return [
      markInputRule({
        find: /(?<=[\p{Script=Han}，。、：；！？《》「」【】（）‘’“”…—])\*\*([^*\s](?:[^*]*?[^*\s])?)\*\*$/u,
        type: marks.bold,
      }),
      markInputRule({
        find: /(?<=[\p{Script=Han}，。、：；！？《》「」【】（）‘’“”…—])\*([^*\s](?:[^*]*?[^*\s])?)\*$/u,
        type: marks.italic,
      }),
      markInputRule({
        find: /(?<=[\p{Script=Han}，。、：；！？《》「」【】（）‘’“”…—])~~([^~\s](?:[^~]*?[^~\s])?)~~$/u,
        type: marks.strike,
      }),
      chineseWrappingRule(/^1。[ \u00a0]$/, nodes.orderedList),
      chineseWrappingRule(/^[》＞][ \u00a0]$/, nodes.blockquote),
    ]
  },
  addProseMirrorPlugins() {
    const editor = this.editor
    return [
      new Plugin({
        key: markerUndo,
        state: {
          init: () => null,
          apply: (tr, previous) =>
            tr.getMeta(markerUndo) ??
            (tr.getMeta('appendedTransaction') || (!tr.docChanged && !tr.selectionSet)
              ? previous
              : null),
        },
        props: {
          handleTextInput(view, from, to, text) {
            return (
              from === to &&
              from === view.state.selection.from &&
              (text === ' ' || text === '\u00a0') &&
              !view.composing &&
              (convertFence(view) || applyMarkdownTaskInputShortcut(editor))
            )
          },
          handleKeyDown(view, event) {
            if (
              event.isComposing ||
              event.keyCode === 229 ||
              view.composing ||
              event.metaKey ||
              event.ctrlKey ||
              event.altKey ||
              event.shiftKey
            )
              return false
            const marker = markerUndo.getState(view.state)
            if (event.key === 'Backspace' && marker) {
              return undo(view.state, (tr) =>
                view.dispatch(marker === 'space' ? tr.insertText(' ') : tr),
              )
            }
            return event.key === 'Enter' && convertFence(view)
          },
        },
      }),
    ]
  },
})
