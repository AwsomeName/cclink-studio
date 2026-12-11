export function decodePdfBase64(content: string): Uint8Array {
  const binary = atob(content)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

/**
 * pdf.js transfers (detaches) the buffer it is given to its worker, so every load gets its own
 * copy. Otherwise a remount or a second effect run would hand pdf.js an empty, detached buffer.
 */
export function pdfBytesForLoad(content: Uint8Array | string): Uint8Array {
  return typeof content === 'string' ? decodePdfBase64(content) : content.slice()
}

/** Directory URLs for the pdf.js data the renderer build ships under `pdfjs/` (see scripts/vite). */
export function pdfjsAssetOptions(baseURI: string): {
  cMapUrl: string
  cMapPacked: true
  standardFontDataUrl: string
  wasmUrl: string
  iccUrl: string
} {
  // Absolute URLs: pdf.js may fetch from its worker, where relative paths resolve elsewhere.
  const base = new URL('pdfjs/', baseURI)
  return {
    cMapUrl: new URL('cmaps/', base).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('standard_fonts/', base).href,
    wasmUrl: new URL('wasm/', base).href,
    iccUrl: new URL('iccs/', base).href,
  }
}
