import { KicadDocumentPreview } from '../src/renderer/src/features/eda/kicad-document-preview'
import { MarkdownSourceView } from '../src/renderer/src/features/markdown/markdown-source-pane'
import { Editor } from '@tiptap/core'
import {
  markdownDocumentExtensions,
  loadMarkdownDocument,
  ReadonlyMarkdownDocument,
} from '../src/renderer/src/features/markdown/markdown-document-view'
import '../src/renderer/src/components/workbench/markdown-editor.css'
import { createRoot } from 'react-dom/client'
import { RemoteHtmlPreview } from '../src/renderer/src/features/cclink-remote/RemoteHtmlPreview'
import '../src/renderer/src/assets/main.css'
import '../src/renderer/src/features/cclink-remote/remote-file.css'
const root = createRoot(document.querySelector('main'))
const needsReload = { current: null }
window.mount = (props) =>
  root.render(props ? <RemoteHtmlPreview {...props} needsReload={needsReload} /> : null)
window.checkRecovery = (text) => needsReload.current(text)

window.checkDiagrams = async (source) => {
  const started = performance.now()
  const events = []
  const report = (kind) => events.push([kind, Math.round(performance.now() - started)])
  const loaded = (event) => {
    if (event.target instanceof HTMLIFrameElement) report('loaded')
  }
  document.addEventListener('load', loaded, true)
  const ready = (event) => {
    if (event.data?.type === 'mermaid-ready') report('ready')
  }
  window.addEventListener('message', ready)
  const observer = new MutationObserver(() => {
    const counts = [
      document.querySelectorAll('iframe').length,
      document.querySelectorAll('.markdown-mermaid-image').length,
    ].join('/')
    if (events.at(-1)?.[0] !== counts) report(counts)
  })
  observer.observe(document.body, { childList: true, subtree: true })
  const local = new Editor({ extensions: markdownDocumentExtensions(2, {}) })
  document.body.append(local.view.dom)
  try {
    loadMarkdownDocument(local, source)
    root.render(
      <ReadonlyMarkdownDocument
        title="demo.md"
        source={source}
        resources={{ resolve: () => null, open: () => {}, image: () => {} }}
        onSource={() => {}}
      />,
    )
    const wait = () => new Promise((resolve) => setTimeout(resolve, 30))
    const deadline = performance.now() + 32000
    while (
      performance.now() < deadline &&
      (document.querySelectorAll('.markdown-mermaid-image').length !== 4 ||
        document.querySelector('iframe'))
    )
      await wait()
    const results = []
    for (const doc of [local.view.dom, document.querySelector('main .tiptap')]) {
      const images = [...doc.querySelectorAll('.markdown-mermaid-image')]
      if (images.length !== 2)
        throw Error('Mermaid render failed: ' + doc.textContent + JSON.stringify(events))
      await Promise.all(images.map((image) => image.decode()))
      if (images.some((image) => !image.width || !image.height)) throw Error('Invisible diagram')
      const dimensions = images.map((image) => [
        Number(image.getAttribute('width')),
        Number(image.getAttribute('height')),
      ])
      images[0].closest('button').click()
      results.push({
        dimensions,
        chinese: decodeURIComponent(images[0].src).includes('开始'),
        fallback:
          doc.textContent.includes('bad-diagram') && doc.textContent.includes('No diagram type'),
        editing: !!doc.querySelector('textarea:not([hidden])'),
        copy: !!doc.querySelector('[aria-label="复制代码块"]'),
        inlineSVG: !!doc.querySelector('svg'),
      })
    }
    return results
  } finally {
    document.removeEventListener('load', loaded, true)
    observer.disconnect()
    window.removeEventListener('message', ready)
    local.destroy()
    root.render(null)
  }
}

window.checkReadOnly = async (sheet, board) => {
  async function waitFor(selector) {
    const deadline = performance.now() + 10000
    while (performance.now() < deadline) {
      const node = document.querySelector(selector)
      if (node) return node
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    throw Error(selector + ' not found: ' + document.body.innerText.slice(0, 200))
  }
  try {
    root.render(
      <MarkdownSourceView
        tabId="test"
        filePath="/demo/test.md"
        content={'# demo\nnext'}
        navigation={{ line: 2 }}
      />,
    )
    await waitFor('.cm-lineNumbers')
    await waitFor('.cm-content[contenteditable=false] .cm-line span')
    root.render(<KicadDocumentPreview path="/demo/demo.kicad_sch" text={sheet} />)
    const svg = await waitFor('main svg[viewBox]')
    if (!svg.querySelector('polyline,path,line')) throw Error('No schematic geometry')
    root.render(<KicadDocumentPreview path="/demo/demo.kicad_pcb" text={board} />)
    const canvas = await waitFor('main canvas[data-draws]')
    const before = canvas.dataset.draws
    const layer = await waitFor('.pcb-layer input')
    layer.click()
    await waitFor('main canvas:not([data-draws="' + before + '"])')
    if (!canvas.width || !canvas.height || layer.checked) throw Error('Board did not draw')
    return 'ok'
  } catch (e) {
    return String(e)
  } finally {
    root.render(null)
  }
}
