import { useRef, useState } from 'react'
import { fullFrame, type VideoFrame } from '@shared/media-production/video-creation'

type DragMode =
  | { kind: 'edge'; edge: 'left' | 'right' | 'top' | 'bottom' }
  | { kind: 'split' }
  | { kind: 'mask-move'; offsetX: number; offsetY: number }
  | { kind: 'mask-resize' }

function clamp(value: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, value)) * 10) / 10
}

export function VideoCanvasFraming({
  frame,
  onChange,
  onDone,
}: {
  frame?: VideoFrame
  onChange: (next: VideoFrame) => void
  onDone: () => void
}): React.ReactElement {
  const f = frame ?? fullFrame
  const surfaceRef = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<DragMode | null>(null)

  const pointPercent = (clientX: number, clientY: number) => {
    const rect = surfaceRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 50, y: 50 }
    return {
      x: clamp(((clientX - rect.left) / rect.width) * 100, 0, 100),
      y: clamp(((clientY - rect.top) / rect.height) * 100, 0, 100),
    }
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return
    const { x, y } = pointPercent(event.clientX, event.clientY)
    if (drag.kind === 'edge') {
      const box = { ...f.box }
      if (drag.edge === 'left') box.left = clamp(x, 0, box.right - 8)
      if (drag.edge === 'right') box.right = clamp(x, box.left + 8, 100)
      if (drag.edge === 'top') box.top = clamp(y, 0, box.bottom - 8)
      if (drag.edge === 'bottom') box.bottom = clamp(y, box.top + 8, 100)
      const split =
        f.split !== undefined && f.split >= box.left + 5 && f.split <= box.right - 5
          ? f.split
          : undefined
      onChange({ ...f, box, split })
      return
    }
    if (drag.kind === 'split') {
      onChange({
        ...f,
        split: clamp(x, f.box.left + 5, f.box.right - 5),
      })
      return
    }
    if (drag.kind === 'mask-move' && f.mask) {
      const width = f.mask.right - f.mask.left
      const height = f.mask.bottom - f.mask.top
      const left = clamp(x - drag.offsetX, 0, 100 - width)
      const top = clamp(y - drag.offsetY, 0, 100 - height)
      onChange({
        ...f,
        mask: {
          left,
          top,
          right: clamp(left + width, left + 2, 100),
          bottom: clamp(top + height, top + 2, 100),
        },
      })
      return
    }
    if (drag.kind === 'mask-resize' && f.mask) {
      onChange({
        ...f,
        mask: {
          ...f.mask,
          right: clamp(x, f.mask.left + 4, 100),
          bottom: clamp(y, f.mask.top + 4, 100),
        },
      })
    }
  }

  const startDrag = (event: React.PointerEvent, mode: DragMode) => {
    event.stopPropagation()
    try {
      surfaceRef.current?.setPointerCapture(event.pointerId)
    } catch {
      // Fallback if pointer capture is unavailable in synthetic test events
    }
    setDrag(mode)
  }

  return (
    <div
      ref={surfaceRef}
      className="video-framing-overlay"
      onPointerMove={handlePointerMove}
      onPointerUp={() => setDrag(null)}
      onPointerCancel={() => setDrag(null)}
    >
      {/* 裁切外阴影 */}
      <div
        className="vf-shade"
        style={{ left: 0, top: 0, width: `${f.box.left}%`, height: '100%' }}
      />
      <div
        className="vf-shade"
        style={{ left: `${f.box.right}%`, top: 0, right: 0, height: '100%' }}
      />
      <div
        className="vf-shade"
        style={{
          left: `${f.box.left}%`,
          width: `${f.box.right - f.box.left}%`,
          top: 0,
          height: `${f.box.top}%`,
        }}
      />
      <div
        className="vf-shade"
        style={{
          left: `${f.box.left}%`,
          width: `${f.box.right - f.box.left}%`,
          top: `${f.box.bottom}%`,
          bottom: 0,
        }}
      />

      {/* 可拖拽蓝框 */}
      <div
        className="vf-crop-box"
        style={{
          left: `${f.box.left}%`,
          top: `${f.box.top}%`,
          width: `${f.box.right - f.box.left}%`,
          height: `${f.box.bottom - f.box.top}%`,
        }}
      >
        <div
          className="vf-handle vf-handle-left"
          title="拖动调整左裁切"
          onPointerDown={(e) => startDrag(e, { kind: 'edge', edge: 'left' })}
        />
        <div
          className="vf-handle vf-handle-right"
          title="拖动调整右裁切"
          onPointerDown={(e) => startDrag(e, { kind: 'edge', edge: 'right' })}
        />
        <div
          className="vf-handle vf-handle-top"
          title="拖动调整上裁切"
          onPointerDown={(e) => startDrag(e, { kind: 'edge', edge: 'top' })}
        />
        <div
          className="vf-handle vf-handle-bottom"
          title="拖动调整下裁切"
          onPointerDown={(e) => startDrag(e, { kind: 'edge', edge: 'bottom' })}
        />
      </div>

      {/* 竖屏上下分界线 */}
      {f.split !== undefined && (
        <div
          className="vf-split-line"
          style={{
            left: `${f.split}%`,
            top: `${f.box.top}%`,
            height: `${f.box.bottom - f.box.top}%`,
          }}
          title="左右拖动工作区/对话分界线"
          onPointerDown={(e) => startDrag(e, { kind: 'split' })}
        >
          <span className="vf-split-badge">竖屏分界 {f.split}%</span>
        </div>
      )}

      {/* 隐私打码遮挡框 */}
      {f.mask && (
        <div
          className="vf-mask-box"
          style={{
            left: `${f.mask.left}%`,
            top: `${f.mask.top}%`,
            width: `${f.mask.right - f.mask.left}%`,
            height: `${f.mask.bottom - f.mask.top}%`,
          }}
          title="拖动移动隐私打码区域"
          onPointerDown={(e) => {
            const { x, y } = pointPercent(e.clientX, e.clientY)
            startDrag(e, {
              kind: 'mask-move',
              offsetX: x - f.mask!.left,
              offsetY: y - f.mask!.top,
            })
          }}
        >
          <span className="vf-mask-label">隐私打码</span>
          <div
            className="vf-mask-resize"
            title="拖动右下角缩放打码区域"
            onPointerDown={(e) => startDrag(e, { kind: 'mask-resize' })}
          />
        </div>
      )}

      {/* 画布底部极简操作条 */}
      <div className="vf-toolbar" onPointerDown={(e) => e.stopPropagation()}>
        <span className="vf-coords">
          取景 {f.box.left}%–{f.box.right}%{f.split !== undefined ? ` · 分界 ${f.split}%` : ''}
        </span>
        <button type="button" onClick={() => onChange({ ...fullFrame, mask: f.mask })}>
          完整画面
        </button>
        <button
          type="button"
          onClick={() =>
            onChange({
              ...f,
              split:
                f.split !== undefined ? undefined : clamp((f.box.left + f.box.right) / 2, 10, 90),
            })
          }
        >
          {f.split !== undefined ? '取消分屏线' : '添加分屏线'}
        </button>
        <button
          type="button"
          onClick={() =>
            onChange({
              ...f,
              mask: f.mask ? undefined : { left: 68, top: 6, right: 98, bottom: 20 },
            })
          }
        >
          {f.mask ? '移除打码' : '添加隐私打码'}
        </button>
        <button type="button" className="primary" onClick={onDone}>
          完成取景
        </button>
      </div>
    </div>
  )
}
