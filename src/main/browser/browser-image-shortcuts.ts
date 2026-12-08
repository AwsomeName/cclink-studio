import { clipboard, type WebContents } from 'electron'

// Chromium image documents expose the decoded image in an otherwise empty body.
// Read geometry in an isolated world; page scripts cannot supply a target or a path.
export const IMAGE_DOCUMENT_WORLD = 1998
export async function isImageDocument(wc: WebContents): Promise<boolean> {
  return (
    (await wc.executeJavaScriptInIsolatedWorld(IMAGE_DOCUMENT_WORLD, [
      {
        code: "document.contentType.startsWith('image/') && document.body?.firstElementChild instanceof HTMLImageElement",
      },
    ])) === true
  )
}

export async function copyDocumentImage(
  wc: WebContents,
  valid: () => boolean,
  pathOrUrl?: () => string,
  preserveSelection = true,
): Promise<'image' | 'path' | 'url' | undefined> {
  const point = await wc.executeJavaScriptInIsolatedWorld(IMAGE_DOCUMENT_WORLD, [
    {
      code: `(() => {
    if (${preserveSelection} && window.getSelection()?.toString()) return 'selection'
    const image = document.body?.firstElementChild
    if (!document.contentType.startsWith('image/') || !(image instanceof HTMLImageElement) || !image.naturalWidth) return null
    const r = image.getBoundingClientRect()
    const x = (Math.max(0,r.left) + Math.min(innerWidth,r.right))/2
    const y = (Math.max(0,r.top) + Math.min(innerHeight,r.bottom))/2
    return document.elementFromPoint(x,y) === image ? [x,y] : null
  })()`,
    },
  ])
  if (!valid() || wc.isDestroyed()) return
  if (point === 'selection') {
    wc.copy()
    return
  }
  if (pathOrUrl) {
    const text = pathOrUrl()
    clipboard.writeText(text)
    return text === wc.getURL() ? 'url' : 'path'
  }
  if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) return
  const zoom = wc.getZoomFactor()
  wc.copyImageAt(Math.round(point[0] * zoom), Math.round(point[1] * zoom))
  return 'image'
}
