import { renderDiagram } from './mermaid-render'

const channel = new MessageChannel()
const port = channel.port1
port.onmessage = async ({ data }) => {
  if (!Number.isInteger(data?.id) || typeof data.source !== 'string') return
  const { id, source } = data
  try {
    port.postMessage({ id, ...(await renderDiagram(source)) })
  } catch (error) {
    port.postMessage({ id, error: error instanceof Error ? error.message : String(error) })
  }
}
parent.postMessage({ type: 'mermaid-ready', session: location.hash.slice(1) }, '*', [channel.port2])
