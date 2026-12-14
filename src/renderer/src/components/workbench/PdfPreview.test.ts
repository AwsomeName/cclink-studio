import { describe, expect, it, vi } from 'vitest'

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  RenderingCancelledException: class extends Error {},
  getDocument: vi.fn(),
}))

import { formatPdfBarTitle, formatPdfPageLabel, stepPdfPage, stepPdfScale } from './PdfPreview'

describe('PdfPreview PageBar helpers', () => {
  it('formats page indicator and title with file name and path', () => {
    expect(formatPdfPageLabel(2, 12)).toBe('页码 2 / 12')
    expect(formatPdfBarTitle('spec.pdf')).toBe('spec.pdf')
    expect(formatPdfBarTitle('spec.pdf', 'spec.pdf')).toBe('spec.pdf')
    expect(formatPdfBarTitle('spec.pdf', '/workspace/docs/spec.pdf')).toBe(
      'spec.pdf — /workspace/docs/spec.pdf',
    )
  })

  it('clamps page navigation within document bounds', () => {
    expect(stepPdfPage(1, -1, 5)).toBe(1)
    expect(stepPdfPage(1, 1, 5)).toBe(2)
    expect(stepPdfPage(5, 1, 5)).toBe(5)
  })

  it('steps and clamps PDF zoom scale between 50% and 200%', () => {
    expect(stepPdfScale(1, -1)).toBe(0.75)
    expect(stepPdfScale(0.5, -1)).toBe(0.5)
    expect(stepPdfScale(1, 1)).toBe(1.25)
    expect(stepPdfScale(2, 1)).toBe(2)
  })
})
