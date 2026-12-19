// This module runs only in the isolated frame. Even layout can create live DOM
// (e.g. HTML labels and image nodes) before Mermaid returns the final SVG.
import mermaid from 'mermaid'

mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true })
let diagramId = 0

export async function renderDiagram(source: string) {
  const { svg } = await mermaid.render('markdown-diagram-' + ++diagramId, source)
  // Give the responsive SVG intrinsic dimensions without removing its XHTML labels.
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
  if (root.localName !== 'svg') throw new Error('Mermaid 未生成有效图表')
  const viewBox = root
    .getAttribute('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number)
  if (viewBox?.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0) {
    return { svg, width: Math.ceil(viewBox[2]), height: Math.ceil(viewBox[3]) }
  }
  return { svg }
}
