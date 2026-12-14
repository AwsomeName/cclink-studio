import { useEffect, useRef, useState } from 'react'
import {
  GlobalWorkerOptions,
  RenderingCancelledException,
  getDocument,
  type PDFDocumentProxy,
  type RenderTask,
} from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { IconArrowLeft, IconArrowRight, IconFile, IconZoomIn, IconZoomOut } from '../common/Icons'
import { PageBar } from './PageBar'
import { pdfBytesForLoad, pdfjsAssetOptions } from './pdf-preview-data'
import { recordRendererDiagnosticLog } from '../../features/diagnostics/renderer-diagnostic-log'

GlobalWorkerOptions.workerSrc = pdfWorkerUrl

interface PdfPreviewProps {
  /** Raw bytes from local preview, or base64 from remote CodexHost previews. */
  content: Uint8Array | string
  fileName: string
  filePath?: string
  /** Time spent reading and transferring the file before this component got it. */
  loadMs?: number
  externalLabel?: string
  toolbarActionLabel?: string
  onOpenExternal: () => void
}

type PdfDocumentState =
  | { status: 'loading' }
  | { status: 'ready'; document: PDFDocumentProxy }
  | { status: 'error'; message: string }

type PdfPageState = 'idle' | 'loading' | 'ready' | 'error'

interface PdfOpenTiming {
  startedAt: number
  bytes: number
  loadMs?: number
  decodeMs: number
  parseMs?: number
  reported: boolean
}

function roundMs(value: number | undefined): number | undefined {
  return value === undefined ? undefined : Math.round(value)
}

function reportPdfOpenTiming(
  timing: PdfOpenTiming,
  outcome: 'ready' | 'parse-failed' | 'render-failed',
  extra: { pages?: number; firstPageMs?: number } = {},
): void {
  if (timing.reported) return
  timing.reported = true
  recordRendererDiagnosticLog(outcome === 'ready' ? 'info' : 'warn', [
    `[PdfPreview] open-${outcome}`,
    {
      bytes: timing.bytes,
      loadMs: roundMs(timing.loadMs),
      decodeMs: roundMs(timing.decodeMs),
      parseMs: roundMs(timing.parseMs),
      firstPageMs: roundMs(extra.firstPageMs),
      totalMs: roundMs(performance.now() - timing.startedAt + (timing.loadMs ?? 0)),
      pages: extra.pages,
    },
  ])
}

const MIN_SCALE = 0.5
const MAX_SCALE = 2
const SCALE_STEP = 0.25

export function formatPdfPageLabel(pageNumber: number, pageCount: number): string {
  return `页码 ${pageNumber} / ${pageCount}`
}

export function formatPdfBarTitle(fileName: string, filePath?: string): string {
  return filePath && filePath !== fileName ? `${fileName} — ${filePath}` : fileName
}

export function stepPdfPage(current: number, delta: -1 | 1, pageCount: number): number {
  const safeCount = Math.max(1, pageCount)
  return Math.min(safeCount, Math.max(1, current + delta))
}

export function stepPdfScale(current: number, delta: -1 | 1): number {
  const next = Math.round((current + delta * SCALE_STEP) * 100) / 100
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, next))
}

export function PdfPreview({
  content,
  fileName,
  filePath,
  loadMs,
  externalLabel = '用系统应用打开',
  toolbarActionLabel,
  onOpenExternal,
}: PdfPreviewProps): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const timingRef = useRef<PdfOpenTiming | null>(null)
  const loadMsRef = useRef(loadMs)
  loadMsRef.current = loadMs
  const [documentState, setDocumentState] = useState<PdfDocumentState>({ status: 'loading' })
  const [pageNumber, setPageNumber] = useState(1)
  const [scale, setScale] = useState(1)
  const [pageState, setPageState] = useState<PdfPageState>('idle')

  useEffect(() => {
    let cancelled = false
    setDocumentState({ status: 'loading' })
    setPageNumber(1)
    setScale(1)
    setPageState('idle')

    const startedAt = performance.now()
    const data = pdfBytesForLoad(content)
    const timing: PdfOpenTiming = {
      startedAt,
      bytes: data.byteLength,
      loadMs: loadMsRef.current,
      decodeMs: performance.now() - startedAt,
      reported: false,
    }
    timingRef.current = timing

    const loadingTask = getDocument({
      data,
      stopAtErrors: true,
      ...pdfjsAssetOptions(window.document.baseURI),
    })
    loadingTask.onPassword = () => {
      if (!cancelled) {
        setDocumentState({
          status: 'error',
          message: '该 PDF 需要密码，请用系统应用打开。',
        })
      }
      void loadingTask.destroy()
    }
    void loadingTask.promise
      .then((document) => {
        timing.parseMs = performance.now() - startedAt - timing.decodeMs
        if (!cancelled) setDocumentState({ status: 'ready', document })
      })
      .catch((error) => {
        if (!cancelled) {
          reportPdfOpenTiming(timing, 'parse-failed')
          setDocumentState({ status: 'error', message: describePdfError(error) })
        }
      })

    return () => {
      cancelled = true
      void loadingTask.destroy()
    }
  }, [content])

  const document = documentState.status === 'ready' ? documentState.document : null

  useEffect(() => {
    if (!document) return
    const canvas = canvasRef.current
    if (!canvas) return

    let cancelled = false
    let renderTask: RenderTask | null = null
    const renderStartedAt = performance.now()
    setPageState('loading')

    void document
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return
        const viewport = page.getViewport({ scale })
        const outputScale = Math.min(window.devicePixelRatio || 1, 2)
        canvas.width = Math.floor(viewport.width * outputScale)
        canvas.height = Math.floor(viewport.height * outputScale)
        canvas.style.width = `${Math.floor(viewport.width)}px`
        canvas.style.height = `${Math.floor(viewport.height)}px`
        renderTask = page.render({
          canvas,
          viewport,
          transform: outputScale === 1 ? undefined : [outputScale, 0, 0, outputScale, 0, 0],
        })
        return renderTask.promise.finally(() => page.cleanup())
      })
      .then(() => {
        if (cancelled) return
        const timing = timingRef.current
        if (timing)
          reportPdfOpenTiming(timing, 'ready', {
            pages: document.numPages,
            firstPageMs: performance.now() - renderStartedAt,
          })
        setPageState('ready')
      })
      .catch((error) => {
        if (cancelled || error instanceof RenderingCancelledException) return
        const timing = timingRef.current
        if (timing) reportPdfOpenTiming(timing, 'render-failed', { pages: document.numPages })
        setPageState('error')
      })

    return () => {
      cancelled = true
      renderTask?.cancel()
    }
  }, [document, pageNumber, scale])

  const barTitle = formatPdfBarTitle(fileName, filePath)
  const toolbarExternalButton = toolbarActionLabel ? (
    <button
      type="button"
      className="page-bar-button collapsible"
      title={toolbarActionLabel}
      aria-label={toolbarActionLabel}
      onClick={onOpenExternal}
    >
      <IconFile size={13} />
      <span className="page-bar-label">{toolbarActionLabel}</span>
    </button>
  ) : null

  if (documentState.status === 'loading') {
    return (
      <>
        {toolbarExternalButton && (
          <PageBar title={barTitle} right={toolbarExternalButton}>
            <span className="page-bar-text">{fileName}</span>
          </PageBar>
        )}
        <div className="file-preview-pdf-message" data-pdf-preview-status="loading">
          正在加载 PDF...
        </div>
      </>
    )
  }

  if (documentState.status === 'error') {
    return (
      <>
        {toolbarExternalButton && (
          <PageBar title={barTitle} right={toolbarExternalButton}>
            <span className="page-bar-text">{fileName}</span>
          </PageBar>
        )}
        <div className="file-preview-message" data-pdf-preview-status="error">
          <div className="file-preview-message-title">PDF 加载失败</div>
          <div className="file-preview-message-detail">{documentState.message}</div>
          <button
            type="button"
            title={externalLabel}
            aria-label={externalLabel}
            onClick={onOpenExternal}
          >
            {externalLabel}
          </button>
        </div>
      </>
    )
  }

  const pageCount = documentState.document.numPages
  const canZoomOut = scale > MIN_SCALE
  const canZoomIn = scale < MAX_SCALE
  const zoomPercent = Math.round(scale * 100)

  return (
    <div
      className="file-preview-pdf-viewer"
      data-pdf-preview-status={pageState}
      aria-label={`PDF 预览：${fileName}`}
    >
      <PageBar
        className="file-preview-pdf-controls"
        title={barTitle}
        left={
          <>
            <button
              type="button"
              className="page-bar-button"
              title="上一页"
              aria-label="上一页"
              disabled={pageNumber <= 1}
              onClick={() => setPageNumber((current) => stepPdfPage(current, -1, pageCount))}
            >
              <IconArrowLeft size={14} />
            </button>
            <button
              type="button"
              className="page-bar-button"
              title="下一页"
              aria-label="下一页"
              disabled={pageNumber >= pageCount}
              onClick={() => setPageNumber((current) => stepPdfPage(current, 1, pageCount))}
            >
              <IconArrowRight size={14} />
            </button>
          </>
        }
        right={
          <>
            <button
              type="button"
              className="page-bar-button"
              title="缩小 PDF"
              aria-label="缩小 PDF"
              disabled={!canZoomOut}
              onClick={() => setScale((current) => stepPdfScale(current, -1))}
            >
              <IconZoomOut size={14} />
            </button>
            <button
              type="button"
              className="page-bar-button page-bar-zoom-readout"
              title="重置缩放为 100%"
              aria-label={`PDF 缩放 ${zoomPercent}%，点击重置为 100%`}
              onClick={() => setScale(1)}
            >
              {zoomPercent}%
            </button>
            <button
              type="button"
              className="page-bar-button"
              title="放大 PDF"
              aria-label="放大 PDF"
              disabled={!canZoomIn}
              onClick={() => setScale((current) => stepPdfScale(current, 1))}
            >
              <IconZoomIn size={14} />
            </button>
            {toolbarExternalButton}
          </>
        }
      >
        <span className="page-bar-text">{formatPdfPageLabel(pageNumber, pageCount)}</span>
      </PageBar>
      <div className="file-preview-pdf-stage">
        {pageState === 'loading' && <div className="file-preview-pdf-page-status">渲染中...</div>}
        {pageState === 'error' && (
          <div className="file-preview-pdf-page-status error">当前页面渲染失败</div>
        )}
        <canvas ref={canvasRef} aria-label={`第 ${pageNumber} 页`} />
      </div>
    </div>
  )
}

function describePdfError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/invalid pdf|missing pdf|unexpected server response/i.test(message)) {
    return '文件不是有效的 PDF，或内容已经损坏。'
  }
  return '无法解析该 PDF，请用系统应用打开。'
}
