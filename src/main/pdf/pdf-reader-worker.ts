import { parentPort, workerData } from 'node:worker_threads'
import { createRequire } from 'node:module'
import { dirname, sep } from 'node:path'
import type { PdfRequest } from './pdf-read-module'

/** Only bytes from the authorized file cross the worker boundary. */
export async function readPages({ bytes, name, page, query }: PdfRequest & { bytes: Uint8Array }) {
  const load = createRequire(__filename)
  const pdf: typeof import('pdfjs-dist/legacy/build/pdf.mjs') = load(
    'pdfjs-dist/legacy/build/pdf.mjs',
  )
  const base = dirname(load.resolve('pdfjs-dist/package.json')) + sep
  const task = pdf.getDocument({
    data: bytes,
    cMapUrl: base + 'cmaps' + sep,
    cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts' + sep,
    wasmUrl: base + 'wasm' + sep,
    useWorkerFetch: false,
    stopAtErrors: true,
    maxImageSize: 16000000,
    canvasMaxAreaInBytes: 32000000,
    isOffscreenCanvasSupported: false,
    useSystemFonts: false,
  })
  try {
    const doc = await task.promise
    const total = doc.numPages
    if (name === 'pdf_info')
      return {
        pages: total,
        outline: (await doc.getOutline())?.slice(0, 40).map((x) => x.title.slice(0, 120)) ?? [],
      }
    if (page > total) throw Error('页码超出范围，共 ' + total + ' 页')
    if (name === 'pdf_render') {
      const current = await doc.getPage(page)
      const natural = current.getViewport({ scale: 1 })
      const scale = Math.min(3, 1800 / Math.max(natural.width, natural.height))
      if (!Number.isFinite(scale) || scale <= 0) throw Error('页面尺寸异常')
      const viewport = current.getViewport({ scale })
      type Surface = {
        canvas: HTMLCanvasElement & { toBuffer(t: 'image/png'): Buffer }
        context: CanvasRenderingContext2D
      }
      const factory = doc.canvasFactory as {
        create: (w: number, h: number) => Surface
        destroy: (s: Surface) => void
      }
      const surface = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height))
      try {
        await current.render({ canvas: surface.canvas, canvasContext: surface.context, viewport })
          .promise
        const image = surface.canvas.toBuffer('image/png')
        if (image.byteLength > 6 * 1024 * 1024) throw Error('页面图片超过 6 MiB')
        return { screenshot: image.toString('base64') }
      } finally {
        factory.destroy(surface)
      }
    }
    const hits: { page: number; text: string; truncated: boolean }[] = []
    const imagePages: number[] = []
    const end = Math.min(total, page + (name === 'pdf_search' ? 15 : 0))
    for (let n = page; n <= end; n++) {
      const current = await doc.getPage(n)
      const { items } = await current.getTextContent()
      const text = items
        .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
        .join('')
        .trim()
      current.cleanup()
      if (!text) imagePages.push(n)
      if (name === 'pdf_read')
        hits.push({ page: n, text: text.slice(0, 16000), truncated: text.length > 16000 })
      else {
        const index = text.toLowerCase().indexOf(query.toLowerCase())
        if (index >= 0)
          hits.push({
            page: n,
            text: text.slice(Math.max(0, index - 140), index + query.length + 200),
            truncated: true,
          })
      }
    }
    return {
      pages: total,
      from: page,
      to: end,
      hits,
      imagePages,
      nextPage: end < total ? end + 1 : null,
      note: '无文字页请用 pdf_render 看图。表格和引脚以原图为准。',
    }
  } finally {
    await task.destroy()
  }
}

if (parentPort && workerData?.kind === 'mounted-pdf') {
  readPages(workerData).then(
    (result) => parentPort!.postMessage({ result }),
    (err: unknown) =>
      parentPort!.postMessage({
        error:
          err instanceof Error && err.name === 'PasswordException'
            ? 'PDF 已加密，请使用可阅读的版本。'
            : 'PDF 页面解析失败，请核对文件与页码。',
      }),
  )
}
