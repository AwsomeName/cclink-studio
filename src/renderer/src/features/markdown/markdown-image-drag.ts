import { Extension } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { NodeSelection, Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { moveMarkdownImage } from './markdown-image-flow'

const picture = '.markdown-image-sizer > img'

/** Only the row under the pointer participates, including its unused right margin. */
function imageTarget(view: EditorView, source: HTMLImageElement, x: number, y: number) {
  const hit = view.dom.ownerDocument.elementFromPoint(x, y)
  const row = hit?.closest('p, .node-image')
  if (!row || !view.dom.contains(row) || row.closest('td, th')) return null
  let best: HTMLImageElement | undefined
  let distance = Infinity
  for (const img of row.querySelectorAll<HTMLImageElement>(picture)) {
    const r = img.getBoundingClientRect()
    if (y < r.top || y > r.bottom) continue
    const gap = Math.max(0, r.left - x, x - r.right)
    if (gap < distance) {
      distance = gap
      best = img
    }
  }
  if (!best || best === source) return null
  const pos = view.posAtDOM(best, 0)
  if (pos < 0) return null
  // Only bare image rows have a blank drop zone. Marked prose also counts as text.
  if (
    !hit?.closest('[data-markdown-image]') &&
    row.tagName === 'P' &&
    view.state.doc.resolve(pos).parent.textContent.trim()
  )
    return null
  const rect = best.getBoundingClientRect()
  return { pos, after: x >= rect.left + rect.width / 2, rect }
}

function bindImageDrag(view: EditorView) {
  const root = view.dom
  const document = root.ownerDocument
  const win = document.defaultView!
  let cancel: (() => void) | undefined

  function down(event: PointerEvent) {
    const target = event.target
    if (
      !view.editable ||
      !event.isPrimary ||
      event.button !== 0 ||
      event.pointerType === 'touch' ||
      event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      !(target instanceof HTMLImageElement) ||
      !target.matches(picture) ||
      target.closest('td,th,a')
    )
      return
    const image = target
    const from = view.posAtDOM(image, 0)
    const { doc } = view.state
    if (from < 0 || !['image', 'inlineImage'].includes(doc.nodeAt(from)?.type.name ?? '')) return
    // Prevent ProseMirror's native drag from moving a whole block or copying a file.
    event.preventDefault()
    cancel?.()
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(doc, from)))
    view.focus()
    const controller = new AbortController()
    const { signal } = controller
    const id = event.pointerId
    let ghost: HTMLCanvasElement | undefined
    let marker: HTMLDivElement | undefined
    function clear() {
      controller.abort()
      if (image.hasPointerCapture(id)) image.releasePointerCapture(id)
      ghost?.remove()
      marker?.remove()
      image.classList.remove('markdown-image-moving')
      cancel = undefined
    }
    function move(e: PointerEvent) {
      if (e.pointerId !== id) return
      if (doc !== view.state.doc || !view.editable) return clear()
      const { clientX: x, clientY: y } = e
      if (!ghost || !marker) {
        if (Math.hypot(x - event.clientX, y - event.clientY) < 5) return
        // Paint the already loaded pixels without requesting the image a second time.
        const r = image.getBoundingClientRect()
        const scale = Math.min(1, 96 / r.width, 84 / r.height)
        ghost = document.createElement('canvas')
        ghost.className = 'markdown-image-ghost'
        ghost.width = Math.max(1, Math.round(r.width * scale))
        ghost.height = Math.max(1, Math.round(r.height * scale))
        if (image.naturalWidth)
          ghost.getContext('2d')?.drawImage(image, 0, 0, ghost.width, ghost.height)
        marker = document.createElement('div')
        marker.className = 'markdown-image-insertion'
        document.body.append(ghost, marker)
        image.classList.add('markdown-image-moving')
      }
      ghost.style.left = Math.min(x + 16, win.innerWidth - ghost.width - 4) + 'px'
      ghost.style.top = Math.min(y + 12, win.innerHeight - ghost.height - 4) + 'px'
      const target = imageTarget(view, image, x, y)
      marker.hidden = !target
      if (!target) return
      const { rect, after } = target
      marker.style.left = (after ? rect.right + 3 : rect.left - 6) + 'px'
      marker.style.top = rect.top + 'px'
      marker.style.height = rect.height + 'px'
      marker.dataset.label = after ? '放在右侧' : '放在左侧'
    }
    function up(e: PointerEvent) {
      if (e.pointerId !== id) return
      const hit =
        ghost &&
        view.editable &&
        doc === view.state.doc &&
        imageTarget(view, image, e.clientX, e.clientY)
      clear()
      if (!hit) return
      const tr = moveMarkdownImage(view.state, from, hit.pos, hit.after)
      if (!tr) return
      view.dispatch(tr)
      view.dispatch(closeHistory(view.state.tr))
    }
    cancel = clear
    image.setPointerCapture(id)
    image.addEventListener('pointermove', move, { signal })
    image.addEventListener('pointerup', up, { signal })
    image.addEventListener('pointercancel', clear, { signal })
    image.addEventListener('lostpointercapture', clear, { signal })
    win.addEventListener('blur', clear, { signal })
    win.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          clear()
        }
      },
      { signal, capture: true },
    )
  }
  root.addEventListener('pointerdown', down)
  return {
    update(current: EditorView, previous: EditorView['state']) {
      if (current.state.doc !== previous.doc || !current.editable) cancel?.()
    },
    destroy() {
      cancel?.()
      root.removeEventListener('pointerdown', down)
    },
  }
}

export const MarkdownImageDrag = Extension.create({
  name: 'markdownImageDrag',
  addProseMirrorPlugins() {
    return [new Plugin({ view: bindImageDrag })]
  },
})
