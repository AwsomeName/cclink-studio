import { describe, expect, it } from 'vitest'
import { decodePdfBase64, pdfBytesForLoad, pdfjsAssetOptions } from './pdf-preview-data'

describe('decodePdfBase64', () => {
  it('decodes binary PDF bytes without treating them as text', () => {
    const source = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x0a])
    const content = Buffer.from(source).toString('base64')

    expect(decodePdfBase64(content)).toEqual(source)
  })
})

describe('pdfBytesForLoad', () => {
  it('gives pdf.js its own copy so a transferred buffer never empties the source', () => {
    const source = Uint8Array.from([0x25, 0x50, 0x44, 0x46])
    const first = pdfBytesForLoad(source)
    structuredClone(first, { transfer: [first.buffer] })

    expect(first.byteLength).toBe(0)
    expect(pdfBytesForLoad(source)).toEqual(Uint8Array.from([0x25, 0x50, 0x44, 0x46]))
  })

  it('still accepts base64 from remote previews', () => {
    expect(pdfBytesForLoad(Buffer.from('%PDF').toString('base64'))).toEqual(
      Uint8Array.from([0x25, 0x50, 0x44, 0x46]),
    )
  })
})

describe('pdfjsAssetOptions', () => {
  it('builds absolute, slash-terminated asset directories next to the renderer entry', () => {
    expect(pdfjsAssetOptions('file:///App/out/renderer/index.html#auxiliary')).toEqual({
      cMapUrl: 'file:///App/out/renderer/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: 'file:///App/out/renderer/pdfjs/standard_fonts/',
      wasmUrl: 'file:///App/out/renderer/pdfjs/wasm/',
      iccUrl: 'file:///App/out/renderer/pdfjs/iccs/',
    })
    expect(pdfjsAssetOptions('http://localhost:5173/').cMapUrl).toBe(
      'http://localhost:5173/pdfjs/cmaps/',
    )
  })
})
