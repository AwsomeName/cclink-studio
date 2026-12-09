// Runs only inside the opaque-origin PPTX frame, with no preload or filesystem access.
import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from '@aiden0z/pptx-renderer/browser'

const channel = new MessageChannel()
const port = channel.port1
const controller = new AbortController()
let viewer: PptxViewer | undefined
window.addEventListener(
  'pagehide',
  () => {
    port.close()
    controller.abort()
    viewer?.destroy()
  },
  { once: true },
)

function reportError(error: unknown): void {
  if (!controller.signal.aborted) {
    port.postMessage({
      type: 'pptx-error',
      reason: error instanceof Error ? error.message : String(error),
    })
  }
}

async function open(event: MessageEvent): Promise<void> {
  if (!(event.data instanceof ArrayBuffer)) return
  port.onmessage = null
  try {
    const opened = await PptxViewer.open(event.data, document.getElementById('slides')!, {
      zipLimits: RECOMMENDED_ZIP_LIMITS,
      listOptions: { windowed: true },
      fitMode: 'contain',
      externalMedia: 'block',
      pdfjs: false,
      signal: controller.signal,
      // A single failed slide keeps its in-place placeholder; the rest stay visible.
      onSlideError: (index) => {
        if (!controller.signal.aborted) port.postMessage({ type: 'pptx-slide-error', index })
      },
    })
    if (controller.signal.aborted) opened.destroy()
    else {
      viewer = opened
      if (!viewer.slideCount) reportError('文件中没有可渲染的幻灯片。')
      else port.postMessage({ type: 'pptx-open' })
    }
  } catch (error) {
    reportError(error)
  }
}
port.onmessage = open
parent.postMessage({ type: 'pptx-ready', session: location.hash.slice(1) }, '*', [channel.port2])
