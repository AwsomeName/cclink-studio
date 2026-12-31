import { macKeyboard } from '@shared/keybindings'
import { useLayoutEffect, useRef, useImperativeHandle, type HTMLAttributes, type Ref } from 'react'
import { createRoot } from 'react-dom/client'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'
import {
  parseMessageParts,
  referenceAnchor,
  withMessageParts,
  type InlineReference,
} from '@shared/message-parts'
import {
  composerDocument,
  bodyPosition,
  editorPosition,
  moveCaret,
  readDocument,
  segments,
} from './composer-document'
import {
  composerHandles,
  type ComposerEditorHandle,
  type ComposerEditType,
} from './composer-handle'
import { useComposerUndo, type ComposerUndo, type Snapshot } from './use-composer-undo'
import { useToastStore } from '../../components/common/Toast'
import { ReferencePill } from '../agent-conversations/reference-pill'
import { insertComposerReference } from './insert-composer-reference'
import './composer-editor.css'

interface Props extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  ref: Ref<ComposerEditorHandle>
  draft: string
  session: string
  disabled?: boolean
  maxLength?: number
  placeholder: string
  validate?: (value: string) => string | undefined
  onChange(value: string): void
}

function interactive(target: EventTarget | null) {
  return (
    target instanceof Element && !!target.closest('button,a,input,select,textarea,[role="button"]')
  )
}

// Compute both matches independently. Overlap means repeated characters
// could belong to either side of a concurrent change.
function matchingEdges(a: string, b: string) {
  const limit = Math.min(a.length, b.length)
  let prefix = 0,
    suffix = 0
  while (prefix < limit && a[prefix] === b[prefix]) prefix++
  while (suffix < limit && a.at(-1 - suffix) === b.at(-1 - suffix)) suffix++
  return { prefix, suffix, limit }
}

export function mergeComposition(
  base: string,
  composed: string,
  external: string,
  caretAtStart = base.length,
) {
  // Only map body positions. Long paste cards and their delimiters stay
  // outside the editable range, even when the external body is empty.
  const incoming = parseMessageParts(external)
  const { body } = incoming
  const edit = matchingEdges(base, composed)
  // In a run of equal characters the selection disambiguates the IME edit.
  const from = Math.min(edit.prefix, Math.max(caretAtStart, edit.limit - edit.suffix))
  const tail = Math.min(edit.suffix, edit.limit - from)
  const to = base.length - tail
  const inserted = composed.slice(from, composed.length - tail)

  const { prefix, suffix, limit } = matchingEdges(base, body)
  const delta = body.length - base.length
  // Both ends must lie in the same unambiguous unchanged span. Otherwise
  // keep the external text and map only the insertion point.
  const inPrefix = to <= Math.min(prefix, limit - suffix)
  const inSuffix = from >= base.length - Math.min(suffix, limit - prefix)
  const shift = body === base || inPrefix ? 0 : inSuffix ? delta : undefined
  let start = from <= prefix ? from : Math.max(from + delta, body.length - suffix)
  let end = start
  if (
    to > from &&
    shift !== undefined &&
    body.slice(from + shift, to + shift) === base.slice(from, to)
  ) {
    start = from + shift
    end = to + shift
  }

  let offset = 0
  for (const segment of segments(incoming)) {
    if (typeof segment === 'string') {
      offset += segment.length
      continue
    }
    const edge = offset + referenceAnchor(segment).length
    if (start > offset && start < edge) start = end = edge
    else if (start < edge && end > offset) end = start
    offset = edge
  }
  const merged = body === composed ? body : body.slice(0, start) + inserted + body.slice(end)
  const value = withMessageParts({ ...incoming, body: merged })
  const caret = start + inserted.length
  return { before: { value: external, start, end }, after: { value, start: caret, end: caret } }
}

function mount(element: HTMLElement, props: () => Props, undo: ComposerUndo) {
  let recall: string | undefined
  let draft = props().draft
  let parts = parseMessageParts(draft)
  let composing: Snapshot | undefined
  let deferred: string | undefined
  let clipboard: { text: string; refs: InlineReference[] } | undefined
  let kind: ComposerEditType = 'typing'
  const view: EditorView = new EditorView(
    { mount: element },
    {
      state: EditorState.create({ doc: composerDocument(parts) }),
      editable: () => !props().disabled,
      handleDOMEvents: {
        paste: () => true,
        drop: () => true,
        copy: () => true,
        cut: () => true,
        beforeinput: (_, e) => {
          if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
            e.preventDefault()
            travel(e.inputType === 'historyRedo')
            return true
          }
          kind = e.inputType.startsWith('delete') ? 'delete' : 'typing'
          return false
        },
        compositionstart: () => {
          composing ??= snapshot()
          return false
        },
        compositionend: () => {
          queueMicrotask(() => {
            if (view.isDestroyed || !composing) return
            const start = composing
            composing = undefined
            const external = deferred
            deferred = undefined
            if (external === undefined || external === start.value) {
              publish(start, 'composition')
              return
            }
            const { before, after } = mergeComposition(
              parts.body,
              readDocument(view.state.doc).body,
              external,
              start.start,
            )
            undo.record(start, before, 'external')
            apply(before)
            if (after.value !== external) commit(after, 'composition')
          })
          return false
        },
      },
      nodeViews: {
        reference(node, _view, getPos) {
          const dom = document.createElement('span')
          dom.contentEditable = 'false'
          const root = createRoot(dom)
          root.render(
            <ReferencePill
              item={node.attrs.item}
              remove={() => {
                const pos = getPos()
                if (pos === undefined || handle.disabled || handle.isComposing) return
                const start = bodyPosition(view.state.doc, pos)
                handle.replaceRange(start, bodyPosition(view.state.doc, pos + 1), '', 'reference')
                handle.focus()
              }}
            />,
          )
          return {
            dom,
            stopEvent: () => true,
            ignoreMutation: () => true,
            destroy: () => queueMicrotask(() => root.unmount()),
          }
        },
      },
      dispatchTransaction(tr) {
        const before = snapshot()
        view.updateState(view.state.apply(tr))
        if (tr.docChanged) {
          // An IME preedit is not published yet, but it already occupies the placeholder's space.
          if (composing) markEmpty()
          else publish(before, kind)
        }
        kind = 'typing'
      },
    },
  )
  const range = () => ({
    start: bodyPosition(view.state.doc, view.state.selection.from),
    end: bodyPosition(view.state.doc, view.state.selection.to),
  })
  const snapshot = (): Snapshot => ({ value: draft, ...range() })
  const markEmpty = () => {
    element.dataset.empty = String(!readDocument(view.state.doc).body)
  }
  const flags = () => {
    markEmpty()
    element.dataset.canUndo = String(undo.canUndo)
    element.dataset.canRedo = String(undo.canRedo)
  }
  function publish(before: Snapshot, edit: ComposerEditType) {
    const data = readDocument(view.state.doc)
    const next = withMessageParts({ ...data, files: parts.files })
    if (
      props().maxLength &&
      data.body.length > props().maxLength! &&
      data.body.length > parts.body.length
    ) {
      apply(before)
      return
    }
    if (next === draft) return
    draft = next
    parts = parseMessageParts(next)
    undo.record(before, snapshot(), edit)
    flags()
    props().onChange(next)
  }
  function apply({ value, start, end }: Snapshot) {
    draft = value
    parts = parseMessageParts(value)
    const doc = composerDocument(parts)
    const selection = TextSelection.create(
      doc,
      editorPosition(doc, start),
      editorPosition(doc, end),
    )
    view.updateState(EditorState.create({ doc, selection }))
    flags()
  }
  function commit(after: Snapshot, edit: ComposerEditType) {
    const before = snapshot()
    undo.record(before, after, edit)
    apply(after)
    props().onChange(after.value)
  }
  function travel(redo: boolean) {
    if (handle.disabled || handle.isComposing) return
    const after = undo.travel(snapshot(), redo)
    if (after) {
      apply(after)
      props().onChange(after.value)
    }
  }
  const handle: ComposerEditorHandle = {
    element,
    get draft() {
      return draft
    },
    get value() {
      return parts.body
    },
    get selectionStart() {
      return range().start
    },
    get selectionEnd() {
      return range().end
    },
    get isComposing() {
      return !!composing || view.composing
    },
    get disabled() {
      return Boolean(props().disabled)
    },
    get placeholder() {
      return props().placeholder
    },
    isFocused: () => view.hasFocus(),
    focus(options) {
      if (!handle.disabled) {
        element.focus(options)
        view.focus()
      }
    },
    recall(value) {
      recall = value
      if (value === draft) {
        handle.setSelectionRange(parts.body.length, parts.body.length)
        recall = undefined
      }
    },
    select() {
      handle.setSelectionRange(0, parts.body.length)
    },
    setSelectionRange(start, end) {
      const { doc, tr } = view.state
      view.dispatch(
        tr.setSelection(
          TextSelection.create(doc, editorPosition(doc, start), editorPosition(doc, end)),
        ),
      )
    },
    replaceRange(start, end, text, edit = 'external') {
      if (handle.disabled || handle.isComposing) return
      const { doc, tr } = view.state
      kind = edit
      const from = editorPosition(doc, start)
      tr.insertText(text, from, editorPosition(doc, end))
      tr.setSelection(TextSelection.create(tr.doc, from + text.length))
      view.dispatch(
        typeof Range !== 'undefined' && 'getClientRects' in Range.prototype
          ? tr.scrollIntoView()
          : tr,
      )
    },
    insertReference(item, at = range()) {
      if (handle.disabled || handle.isComposing)
        return { status: 'rejected', value: draft, reason: '当前输入框暂不可编辑' }
      const result = insertComposerReference(draft, item, at, props().validate)
      if (result.status === 'rejected') return result
      if (result.status === 'duplicate') {
        handle.setSelectionRange(result.caret, result.caret)
        handle.flashReference(result.id)
      } else commit({ value: result.value, start: result.caret, end: result.caret }, 'reference')
      handle.focus()
      return result
    },
    flashReference(id) {
      const pill = element.querySelector<HTMLElement>('[data-reference-id="' + id + '"]')
      pill?.scrollIntoView?.({ block: 'nearest' })
      pill?.classList.add('flash')
      setTimeout(() => pill?.classList.remove('flash'), 700)
    },
  }
  function key(e: KeyboardEvent) {
    if (
      interactive(e.target) ||
      e.defaultPrevented ||
      handle.disabled ||
      e.isComposing ||
      e.keyCode === 229 ||
      handle.isComposing
    )
      return
    const redoY =
      !macKeyboard() && e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'y'
    if (!e.altKey && (redoY || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z'))) {
      e.preventDefault()
      travel(redoY || e.shiftKey)
      return
    }
    const { start, end } = range()
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault()
      handle.replaceRange(start, end, '\n')
      return
    }
    const { from, to, $from, $to } = view.state.selection
    const { $head, anchor, empty } = view.state.selection
    const left = e.key === 'ArrowLeft'
    const adjacent = left ? $head.nodeBefore : $head.nodeAfter
    let dest: number | undefined
    if (
      (left || e.key === 'ArrowRight') &&
      !e.metaKey &&
      !e.altKey &&
      !e.ctrlKey &&
      (empty || e.shiftKey) &&
      adjacent?.type.name === 'reference'
    )
      dest = $head.pos + (left ? -1 : 1)
    if ((e.key === 'Home' || (left && e.metaKey)) && !e.ctrlKey && !e.altKey) {
      // Commit the visual line boundary synchronously. Otherwise ProseMirror
      // treats position zero just after focus as a browser selection reset.
      const sel = element.ownerDocument.getSelection()
      if (sel?.modify && sel.focusNode && element.contains(sel.focusNode)) {
        sel.modify(e.shiftKey ? 'extend' : 'move', 'backward', 'lineboundary')
        if (sel.focusNode) dest = view.posAtDOM(sel.focusNode, sel.focusOffset)
      }
      if (dest === undefined || dest < 1)
        dest = editorPosition(view.state.doc, parts.body.slice(0, start).lastIndexOf('\n') + 1)
    }
    if (dest !== undefined) {
      e.preventDefault()
      const tr = view.state.tr.setSelection(
        TextSelection.create(view.state.doc, e.shiftKey ? anchor : dest, dest),
      )
      view.dispatch(tr.scrollIntoView())
      return
    }
    const back = e.key === 'Backspace'
    if (back || e.key === 'Delete') {
      const adjacent = back ? $from.nodeBefore : $to.nodeAfter
      if (from !== to || adjacent?.type.name === 'reference') {
        e.preventDefault()
        handle.replaceRange(
          from === to && back ? bodyPosition(view.state.doc, from - 1) : start,
          from === to && !back ? bodyPosition(view.state.doc, to + 1) : end,
          '',
          'reference',
        )
      }
    }
  }
  function copy(e: ClipboardEvent) {
    if (interactive(e.target) || !e.clipboardData) return
    const { start, end } = range()
    if (start === end || handle.isComposing) return
    e.preventDefault()
    const text = parts.body.slice(start, end)
    clipboard = { text, refs: parts.refs.filter((r) => text.includes(referenceAnchor(r))) }
    e.clipboardData.setData('text/plain', text)
    if (e.type === 'cut') handle.replaceRange(start, end, '', 'reference')
  }
  function paste(e: ClipboardEvent | DragEvent) {
    if (interactive(e.target) || e.defaultPrevented || handle.disabled || handle.isComposing) return
    if (!('clipboardData' in e ? e.clipboardData : e.dataTransfer)) return
    e.preventDefault()
    const text = ('clipboardData' in e ? e.clipboardData : e.dataTransfer)?.getData('text/plain')
    if (!text) return
    const { start, end } = range()
    if (e.type === 'paste' && clipboard?.text === text && clipboard.refs.length) {
      const refs = [...parts.refs]
      const replacements = new Map<string, string>()
      let number = Math.max(0, ...refs.map((r) => r.number), ...clipboard.refs.map((r) => r.number))
      for (const ref of clipboard.refs) {
        let next = refs.find((r) => r.id === ref.id)
        if (!next) {
          next = refs.some((r) => r.number === ref.number) ? { ...ref, number: ++number } : ref
          refs.push(next)
        }
        replacements.set(referenceAnchor(ref), referenceAnchor(next))
      }
      const inserted = text.replace(
        /\[引用\d+: [^[\]]+\]/gu,
        (anchor) => replacements.get(anchor) ?? anchor,
      )
      const value = withMessageParts({
        ...parts,
        refs,
        body: parts.body.slice(0, start) + inserted + parts.body.slice(end),
      })
      const problem = props().validate?.(value)
      if (problem) {
        useToastStore.getState().show(problem, 'warning')
        return
      }
      commit({ value, start: start + inserted.length, end: start + inserted.length }, 'paste')
    } else handle.replaceRange(start, end, text, 'paste')
  }
  // Chromium publishes selectionchange asynchronously. A click in another pane
  // can replace the DOM selection before ProseMirror ever sees the last arrow.
  function rememberCaret() {
    if (composing || view.composing) return
    const sel = element.ownerDocument.getSelection()
    if (!sel?.isCollapsed || !sel.focusNode || !element.contains(sel.focusNode)) return
    const pos = view.posAtDOM(sel.focusNode, sel.focusOffset)
    if (pos > 0 && pos < view.state.doc.content.size && pos !== view.state.selection.head)
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)))
  }
  element.addEventListener('keyup', rememberCaret, true)
  element.addEventListener('blur', rememberCaret, true)
  element.addEventListener('keydown', key, true)
  element.addEventListener('copy', copy, true)
  element.addEventListener('cut', copy, true)
  element.addEventListener('paste', paste, true)
  element.addEventListener('drop', paste, true)
  composerHandles.set(element, handle)
  flags()
  return {
    handle,
    sync(value: string) {
      view.setProps({ editable: () => !handle.disabled })
      if (composing) {
        deferred = value
        return
      }
      if (value === draft) return
      const before = snapshot()
      const next = parseMessageParts(value).body
      const move = (pos: number) =>
        recall === value ? next.length : moveCaret(parts.body, next, pos)
      const after = { value, start: move(before.start), end: move(before.end) }
      recall = undefined
      undo.record(before, after, 'external')
      apply(after)
    },
    destroy() {
      composerHandles.delete(element)
      element.removeEventListener('keyup', rememberCaret, true)
      element.removeEventListener('blur', rememberCaret, true)
      element.removeEventListener('keydown', key, true)
      element.removeEventListener('copy', copy, true)
      element.removeEventListener('cut', copy, true)
      element.removeEventListener('paste', paste, true)
      element.removeEventListener('drop', paste, true)
      view.destroy()
    },
  }
}

export function ComposerEditor(props: Props) {
  const {
    ref,
    draft,
    session,
    placeholder,
    disabled,
    onChange: _,
    maxLength: __,
    validate: ___,
    onKeyDown,
    onDrop,
    onPaste,
    ...attrs
  } = props
  const node = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  const editor = useRef<ReturnType<typeof mount> | null>(null)
  const undo = useComposerUndo(session)
  useLayoutEffect(() => {
    latest.current = props
  })
  useLayoutEffect(() => {
    const instance = mount(node.current!, () => latest.current, undo)
    editor.current = instance
    return () => {
      editor.current = null
      instance.destroy()
    }
  }, [undo])
  useImperativeHandle(ref, () => editor.current!.handle, [undo])
  useLayoutEffect(() => editor.current?.sync(draft), [draft, disabled])
  return (
    <div
      {...attrs}
      className="agent-input"
      aria-label="对话消息"
      aria-multiline="true"
      role="textbox"
      aria-disabled={disabled}
      spellCheck={false}
      data-maxlength={__}
      data-placeholder={placeholder}
      ref={node}
      onKeyDownCapture={(e) => {
        if (!interactive(e.target)) onKeyDown?.(e)
      }}
      onDropCapture={(e) => {
        if (!interactive(e.target)) onDrop?.(e)
      }}
      onPasteCapture={(e) => {
        if (!interactive(e.target)) onPaste?.(e)
      }}
    />
  )
}
