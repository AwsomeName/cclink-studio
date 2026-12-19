import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { parseKicadBoard } from '@shared/eda/kicad-pcb'
import { renderBoard } from '@shared/eda/kicad-pcb-render'
import { parseKicadSchematic } from '@shared/eda/kicad-schematic'
import { renderSchematic } from '@shared/eda/kicad-schematic-render'
import { FilePreviewBar } from '../../components/workbench/FilePreviewBar'
import { wheelZoomFactor } from '../../components/workbench/altium-zoom'
import { BoardLayers, fitBoardView, useBoardLayers } from './board-view'
import { BoardCanvas, type CanvasView } from './BoardCanvas'
import { SchematicSheet } from './SchematicPrimitives'
import './kicad-schematic-editor.css'

// Only the supplied file participates. Do not mount EDA sessions, resolve other
// sheets, run kicad-cli or treat a remote file name as a local document path.
function drawing(path: string, text: string) {
  try {
    if (/\.kicad_pcb$/i.test(path)) {
      const board = parseKicadBoard(text)
      return { kind: 'pcb' as const, board, items: renderBoard(board) }
    }
    const schematic = parseKicadSchematic(text)
    return { kind: 'sheet' as const, schematic, items: renderSchematic(schematic) }
  } catch (error) {
    return {
      kind: 'error' as const,
      message: error instanceof Error ? error.message : '无法解析图纸',
    }
  }
}

export function KicadDocumentPreview({ path, text }: { path: string; text: string }) {
  const model = useMemo(() => drawing(path, text), [path, text])
  const layers = useBoardLayers()
  const stage = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [manual, setManual] = useState<CanvasView>()
  useLayoutEffect(() => {
    setManual(undefined)
    const el = stage.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [model])
  const fit = useMemo(() => {
    if (model.kind === 'pcb') return fitBoardView(model, size)
    if (model.kind === 'error') return null
    const { width, height } = model.schematic.paper
    const scale = Math.min(size.width / (width + 8), size.height / (height + 8))
    if (!Number.isFinite(scale) || scale <= 0) return null
    return { x: (width - size.width / scale) / 2, y: (height - size.height / scale) / 2, scale }
  }, [model, size])
  if (model.kind === 'error')
    return (
      <>
        <FilePreviewBar title={path} />
        <div role="alert">{model.message}。可切换到源码查看。</div>
      </>
    )
  const view = manual ?? fit
  function zoom(factor: number, x = size.width / 2, y = size.height / 2) {
    if (!view) return
    const scale = Math.max(0.01, Math.min(200, view.scale * factor))
    const delta = 1 / view.scale - 1 / scale
    setManual({ scale, x: view.x + x * delta, y: view.y + y * delta })
  }
  return (
    <>
      <FilePreviewBar
        title={path}
        right={
          <>
            <button className="page-bar-button" aria-label="缩小" onClick={() => zoom(0.8)}>
              −
            </button>
            <button className="page-bar-button" onClick={() => setManual(undefined)}>
              适应窗口
            </button>
            <button className="page-bar-button" aria-label="放大" onClick={() => zoom(1.25)}>
              ＋
            </button>
          </>
        }
      >
        <span className="page-bar-text" title="只预览当前文件，不加载工程依赖">
          <span className="page-bar-label">{model.kind === 'pcb' ? 'PCB' : '原理图'} · </span>
          仅当前文件
        </span>
      </FilePreviewBar>
      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <div
          ref={stage}
          style={{ flex: 1, minWidth: 0, position: 'relative', overflow: 'hidden', cursor: 'grab' }}
          onWheel={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            zoom(
              wheelZoomFactor(event.deltaY, event.deltaMode, 1, event.ctrlKey),
              event.clientX - rect.left,
              event.clientY - rect.top,
            )
          }}
          onPointerDown={(event) => {
            if (event.button === 0) {
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
            }
          }}
          onPointerMove={(event) => {
            if (!view || !event.currentTarget.hasPointerCapture(event.pointerId)) return
            setManual({
              ...view,
              x: view.x - event.movementX / view.scale,
              y: view.y - event.movementY / view.scale,
            })
          }}
        >
          {model.kind === 'pcb' ? (
            <BoardCanvas
              items={model.items}
              visible={layers.visibleLayer}
              view={view}
              {...size}
              hidden={null}
            />
          ) : (
            <svg
              width="100%"
              height="100%"
              viewBox={
                view
                  ? [view.x, view.y, size.width / view.scale, size.height / view.scale].join(' ')
                  : undefined
              }
              fontFamily="'Helvetica Neue', Arial, sans-serif"
            >
              <SchematicSheet schematic={model.schematic} items={model.items} />
            </svg>
          )}
        </div>
        {model.kind === 'pcb' && (
          <div style={{ overflow: 'auto', padding: 8 }}>
            <BoardLayers board={model.board} layers={layers} />
          </div>
        )}
      </div>
    </>
  )
}
