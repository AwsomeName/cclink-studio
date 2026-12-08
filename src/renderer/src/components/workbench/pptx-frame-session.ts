export function startPptxFrame(
  element: HTMLIFrameElement,
  bytes: Uint8Array,
  onOpen: () => void,
  fail: (reason: string) => void,
  slideFailed: (index: number) => void = () => {},
): () => void {
  const url = new URL('pptx-preview.html', document.baseURI)
  const session = crypto.randomUUID()
  url.hash = session
  let port: MessagePort | undefined
  const timeout = window.setTimeout(() => {
    window.removeEventListener('message', receive)
    fail('隔离预览器未能启动。')
  }, 30000)
  function receive(event: MessageEvent): void {
    if (
      !element.contentWindow ||
      event.source !== element.contentWindow ||
      event.origin !== 'null' ||
      event.data?.type !== 'pptx-ready' ||
      event.data.session !== session ||
      !event.ports[0]
    )
      return
    window.removeEventListener('message', receive)
    window.clearTimeout(timeout)
    port = event.ports[0]
    port.onmessage = ({ data }) => {
      if (data?.type === 'pptx-error') {
        port?.close()
        fail((typeof data.reason === 'string' && data.reason) || '幻灯片解析失败。')
      } else if (data?.type === 'pptx-open') onOpen()
      else if (data?.type === 'pptx-slide-error' && Number.isInteger(data.index) && data.index >= 0)
        slideFailed(data.index)
    }
    const copy = new Uint8Array(bytes)
    port.postMessage(copy.buffer, [copy.buffer])
  }
  window.addEventListener('message', receive)
  element.src = url.href
  return () => {
    window.clearTimeout(timeout)
    window.removeEventListener('message', receive)
    port?.close()
  }
}
