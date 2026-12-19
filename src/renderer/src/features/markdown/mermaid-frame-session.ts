import type { Editor } from '@tiptap/core'
import type { renderDiagram } from './mermaid-render'

type Diagram = Awaited<ReturnType<typeof renderDiagram>>
type Request = {
  source: string
  resolve: (diagram: Diagram) => void
  reject: (error: Error) => void
}
const batches = new WeakMap<Editor, ReturnType<typeof startBatch>>()
let batchId = 0

// One opaque frame for the editor's outstanding diagrams. Never share live
// Mermaid state across documents or keep a frame around after rendering.
function startBatch(editor: Editor) {
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.inert = true
  frame.setAttribute('aria-hidden', 'true')
  // Keep the sandbox in the viewport for Chromium layout and font measurement.
  // An offscreen cross-origin frame can be suspended mid-render.
  frame.style.cssText =
    'position:fixed;left:0;top:0;width:1024px;height:768px;opacity:0;pointer-events:none;border:0'
  const url = new URL('mermaid-preview.html', document.baseURI)
  const session = crypto.randomUUID()
  // Fragments alone share a resource request. Concurrent Electron file loads
  // must remain independent when the first completed frame is removed.
  url.searchParams.set('batch', String(++batchId))
  url.hash = session
  const pending = new Map<number, Request>()
  let sequence = 0
  let port: MessagePort | undefined
  let timer: number
  function close() {
    batches.delete(editor)
    window.clearTimeout(timer)
    window.removeEventListener('message', ready)
    port?.close()
    frame.remove()
  }
  function watch() {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      for (const job of pending.values()) job.reject(new Error('Mermaid 图表渲染超时'))
      pending.clear()
      close()
    }, 30000)
  }
  function ready(event: MessageEvent) {
    if (
      !frame.contentWindow ||
      event.source !== frame.contentWindow ||
      event.origin !== 'null' ||
      event.data?.type !== 'mermaid-ready' ||
      event.data.session !== session ||
      !event.ports[0]
    )
      return
    window.removeEventListener('message', ready)
    port = event.ports[0]
    port.onmessage = ({ data }) => {
      const job = pending.get(data?.id)
      if (!job) return
      pending.delete(data.id)
      if (typeof data.svg === 'string') job.resolve(data)
      else
        job.reject(new Error(typeof data.error === 'string' ? data.error : 'Mermaid 图表渲染失败'))
      if (pending.size) watch()
      else close()
    }
    for (const [id, job] of pending) port.postMessage({ id, source: job.source })
    watch()
  }
  window.addEventListener('message', ready)
  frame.src = url.href
  document.body.append(frame)
  watch()
  return (source: string, signal: AbortSignal) => {
    const id = ++sequence
    function cancel() {
      const job = pending.get(id)
      if (!job) return
      pending.delete(id)
      job.reject(new Error('Mermaid 图表渲染已取消'))
      if (!pending.size) close()
    }
    return new Promise<Diagram>((resolve, reject) => {
      pending.set(id, { source, resolve, reject })
      signal.addEventListener('abort', cancel, { once: true })
      port?.postMessage({ id, source })
    }).finally(() => signal.removeEventListener('abort', cancel))
  }
}

export function renderMermaid(editor: Editor, source: string, signal: AbortSignal) {
  let batch = batches.get(editor)
  if (!batch) {
    batch = startBatch(editor)
    batches.set(editor, batch)
  }
  return batch(source, signal)
}
