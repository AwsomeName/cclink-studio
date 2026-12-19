import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  KicadDrawingPreview,
  KicadExportResult,
  KicadPreview as KicadPreviewResult,
} from '@shared/kicad-preview'
import { useTabStore } from '../../stores/tab-store'
import { ExternalToolCard } from '../external-tools/ExternalToolCard'
import { DrawingStatusBar, DrawingToolbar } from './DrawingToolbar'
import { loadZoomSensitivity, saveZoomSensitivity, wheelZoomFactor } from './altium-zoom'
import './altium-preview.css'
import './kicad-preview.css'

interface KicadPreviewProps {
  result: KicadPreviewResult
}

/**
 * KiCad board / schematic, drawn by KiCad's own `kicad-cli` in the main process. Read-only: the
 * only thing written is a new export folder beside the board, when the user asks for one.
 * Nothing here sends the user to the KiCad application (ADR 0054); schematics open in
 * Studio's own editor and this view is their fallback.
 */
export function KicadPreview({ result }: KicadPreviewProps): React.ReactElement {
  const openTab = useTabStore((state) => state.openTab)
  if (result.kind === 'kicad-project') {
    return (
      <div className="file-preview altium-preview" data-testid="kicad-drawing">
        <DrawingToolbar
          docKind="project"
          fileName={result.fileName}
          filePath={result.path}
          badgeTypeLabel="KiCad 工程"
        />
        <div className="altium-project-documents">
          <p>原理图和电路板都在 Studio 中查看和编辑；KiCad 只在后台做检查、导出和保存校验。</p>
          {result.documents.length === 0 && (
            <p>工程目录里还没有原理图或电路板。可以让 Agent 画原理图，画好后会在 Studio 中打开。</p>
          )}
          {result.documents.map((entry) => (
            <div className="altium-project-document" key={entry.path}>
              <div>
                <strong>{entry.name}</strong>
                <span>{entry.documentKind === 'pcb' ? '电路板 · 可编辑' : '原理图 · 可编辑'}</span>
              </div>
              <button
                type="button"
                onClick={() =>
                  openTab({
                    type: 'file-preview',
                    icon: entry.documentKind === 'pcb' ? '▧' : '⌁',
                    title: entry.name,
                    filePath: entry.path,
                  })
                }
              >
                打开
              </button>
            </div>
          ))}
          <NewSchematicForm
            projectPath={result.path}
            hasSchematic={result.documents.some((entry) => entry.documentKind === 'schematic')}
            onCreated={(path) =>
              openTab({
                type: 'file-preview',
                icon: '⌁',
                title: path.slice(path.lastIndexOf('/') + 1),
                filePath: path,
              })
            }
          />
          <NewSchematicForm
            kind="board"
            projectPath={result.path}
            hasSchematic={result.documents.some((entry) => entry.documentKind === 'pcb')}
            onCreated={(path) =>
              openTab({
                type: 'file-preview',
                icon: '▧',
                title: path.slice(path.lastIndexOf('/') + 1),
                filePath: path,
              })
            }
          />
          <div className="kicad-engine-card">
            <p>后台引擎</p>
            <ExternalToolCard toolId="kicad" />
          </div>
        </div>
      </div>
    )
  }
  return <KicadDrawing key={result.path} initial={result} />
}

type ExportState =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'done'; result: KicadExportResult }
  | { status: 'error'; message: string }

function KicadDrawing({ initial }: { initial: KicadDrawingPreview }): React.ReactElement {
  const [drawing, setDrawing] = useState(initial)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 })
  const [exporting, setExporting] = useState<ExportState>({ status: 'idle' })
  const request = useRef(0)
  const stage = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; offsetX: number; offsetY: number } | null>(null)
  const isPcb = drawing.documentKind === 'pcb'
  const docKind = isPcb ? 'pcb' : 'schematic'
  const [sensitivity, setSensitivity] = useState(() => loadZoomSensitivity(docKind))
  const sensitivityRef = useRef(sensitivity)
  sensitivityRef.current = sensitivity
  const changeSensitivity = (value: number): void => {
    setSensitivity(value)
    saveZoomSensitivity(docKind, value)
  }

  useEffect(
    () => () => {
      request.current++
    },
    [],
  )

  const load = async (options: { kicadLayer?: string; kicadSheet?: number }): Promise<void> => {
    const generation = ++request.current
    setLoading(true)
    setError(null)
    try {
      const next = await window.cclinkStudio.fs.renderFile(initial.path, options)
      if (request.current !== generation) return
      if (next.kind !== 'kicad-drawing') throw new Error('文件类型已变化，请重新打开')
      setDrawing(next)
    } catch (reason) {
      if (request.current === generation)
        setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (request.current === generation) setLoading(false)
    }
  }
  const reload = (): Promise<void> =>
    load(
      isPcb
        ? { kicadLayer: drawing.selectedLayer ?? undefined }
        : { kicadSheet: drawing.selectedSheet },
    )

  const zoom = useCallback((factor: number, x = 0, y = 0): void => {
    setView((current) => {
      const scale = Math.max(0.25, Math.min(32, current.scale * factor))
      const ratio = scale / current.scale
      return { scale, x: x - (x - current.x) * ratio, y: y - (y - current.y) * ratio }
    })
  }, [])
  const fit = (): void => setView({ scale: 1, x: 0, y: 0 })

  useEffect(() => {
    const element = stage.current
    if (!element) return
    // React delegates wheel events passively; a native listener can stop page/pinch scrolling.
    const onWheel = (event: WheelEvent): void => {
      if (!event.deltaY) return
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      zoom(
        wheelZoomFactor(event.deltaY, event.deltaMode, sensitivityRef.current, event.ctrlKey),
        event.clientX - rect.left - rect.width / 2,
        event.clientY - rect.top - rect.height / 2,
      )
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [zoom, drawing.missingKicad])

  const exportFiles = async (): Promise<void> => {
    setExporting({ status: 'running' })
    try {
      const result = await window.cclinkStudio.fs.exportKicadManufacturing(initial.path)
      setExporting({ status: 'done', result })
    } catch (reason) {
      setExporting({
        status: 'error',
        message: reason instanceof Error ? reason.message : String(reason),
      })
    }
  }

  const kindLabel = isPcb ? '电路板' : '原理图'
  const transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`
  const showing = isPcb
    ? (drawing.layers.find((layer) => layer.name === drawing.selectedLayer)?.label ?? '板子总览')
    : (drawing.sheets[drawing.selectedSheet] ?? '原理图')
  const statusSummary = [
    drawing.kicadVersion ? `由 KiCad ${drawing.kicadVersion} 出图` : `KiCad ${kindLabel}`,
    isPcb
      ? showing
      : drawing.sheets.length > 1
        ? `图页 ${drawing.selectedSheet + 1}/${drawing.sheets.length}`
        : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="file-preview altium-preview kicad-preview" data-testid="kicad-drawing">
      <DrawingToolbar
        docKind={isPcb ? 'pcb' : 'schematic'}
        fileName={initial.fileName}
        filePath={initial.path}
        badgeTypeLabel={isPcb ? 'KiCad PCB' : 'KiCad 原理图'}
        contextSelect={
          drawing.missingKicad
            ? undefined
            : isPcb
              ? {
                  prefixLabel: '层',
                  ariaLabel: 'PCB 层',
                  value: drawing.selectedLayer ?? '',
                  disabled: loading,
                  options: [
                    { value: '', label: '板子总览' },
                    ...drawing.layers.map((layer) => ({
                      value: layer.name,
                      label:
                        layer.label === layer.name ? layer.name : `${layer.label}（${layer.name}）`,
                    })),
                  ],
                  onChange: (value) => void load({ kicadLayer: value || undefined }),
                }
              : drawing.sheets.length > 1
                ? {
                    prefixLabel: '图页',
                    ariaLabel: '原理图图页',
                    value: String(drawing.selectedSheet),
                    disabled: loading,
                    options: drawing.sheets.map((sheet, index) => ({
                      value: String(index),
                      label: `${index + 1}. ${sheet}`,
                    })),
                    onChange: (value) => void load({ kicadSheet: Number(value) }),
                  }
                : undefined
        }
        zoom={
          drawing.missingKicad
            ? undefined
            : {
                scale: view.scale,
                onZoomIn: () => zoom(1.25),
                onZoomOut: () => zoom(1 / 1.25),
                onFit: fit,
              }
        }
        primaryAction={
          isPcb && !drawing.missingKicad
            ? {
                label: exporting.status === 'running' ? '正在导出…' : '导出生产文件',
                title:
                  'Gerber 与钻孔（打包成 zip）、BOM、坐标文件和 DRC 报告，放进板子旁边的新文件夹',
                variant: 'teal',
                icon: 'export',
                disabled: exporting.status === 'running',
                onClick: () => void exportFiles(),
              }
            : undefined
        }
        onReload={() => void reload()}
        reloadDisabled={loading}
        sensitivityOption={
          drawing.missingKicad
            ? undefined
            : {
                value: sensitivity,
                hint: `滚轮与触控板缩放快慢，与${isPcb ? ' PCB ' : '原理图'}共享记住`,
                onChange: changeSensitivity,
              }
        }
        metaSummary={drawing.missingKicad ? undefined : statusSummary}
      />

      {exporting.status !== 'idle' && exporting.status !== 'running' && (
        <KicadExportSummary state={exporting} onClose={() => setExporting({ status: 'idle' })} />
      )}

      {drawing.missingKicad ? (
        <div className="kicad-missing">
          <p>
            KiCad 的图纸由 KiCad 自己出图，
            {drawing.kicadProblem
              ? '这台电脑上的 KiCad 无法运行，可能没装完整。'
              : '这台电脑还没有 KiCad。'}
            装好后这里会自动显示{kindLabel}。
          </p>
          {drawing.kicadProblem && <p className="kicad-problem">{drawing.kicadProblem}</p>}
          <ExternalToolCard toolId="kicad" onReady={() => void reload()} />
        </div>
      ) : (
        <>
          <div
            className={`altium-stage${isPcb ? '' : ' kicad-paper'}`}
            ref={stage}
            data-image-stage
            tabIndex={0}
            aria-label={`KiCad ${kindLabel}，滚轮缩放，拖动平移`}
            aria-busy={loading}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              event.currentTarget.focus()
              event.currentTarget.setPointerCapture(event.pointerId)
              drag.current = {
                x: event.clientX,
                y: event.clientY,
                offsetX: view.x,
                offsetY: view.y,
              }
            }}
            onPointerMove={(event) => {
              const origin = drag.current
              if (origin)
                setView((current) => ({
                  ...current,
                  x: origin.offsetX + event.clientX - origin.x,
                  y: origin.offsetY + event.clientY - origin.y,
                }))
            }}
            onPointerUp={() => {
              drag.current = null
            }}
            onPointerCancel={() => {
              drag.current = null
            }}
            onKeyDown={(event) => {
              if (['+', '=', '-', '0'].includes(event.key) || event.key.startsWith('Arrow'))
                event.preventDefault()
              if (event.key === '+' || event.key === '=') zoom(1.25)
              if (event.key === '-') zoom(1 / 1.25)
              if (event.key === '0') fit()
              if (event.key.startsWith('Arrow'))
                setView((current) => ({
                  ...current,
                  x:
                    current.x +
                    (event.key === 'ArrowLeft' ? 40 : event.key === 'ArrowRight' ? -40 : 0),
                  y:
                    current.y +
                    (event.key === 'ArrowUp' ? 40 : event.key === 'ArrowDown' ? -40 : 0),
                }))
            }}
          >
            {loading ? (
              <div className="altium-stage-message" role="status">
                KiCad 正在出图：{showing}…
              </div>
            ) : error ? (
              <div className="altium-stage-message" role="alert">
                <strong>无法预览</strong>
                <p>{error}</p>
                <button type="button" onClick={() => void reload()}>
                  重试
                </button>
              </div>
            ) : (
              <img
                alt={`${initial.fileName} ${showing} 只读图纸`}
                draggable={false}
                src={`data:image/svg+xml;base64,${drawing.content}`}
                onError={() => setError('图纸图像无法显示，请重新加载')}
                style={{ transform }}
              />
            )}
          </div>
          <DrawingStatusBar
            leftText={statusSummary}
            rightText="0 适合窗口 · 只读预览，不执行电气规则或制造检查"
          />
        </>
      )}
    </div>
  )
}

function KicadExportSummary({
  state,
  onClose,
}: {
  state: Extract<ExportState, { status: 'done' } | { status: 'error' }>
  onClose: () => void
}): React.ReactElement {
  if (state.status === 'error') {
    return (
      <div className="kicad-export-summary error" role="alert">
        <strong>导出失败</strong>
        <p>{state.message}</p>
        <button type="button" onClick={onClose}>
          关闭
        </button>
      </div>
    )
  }
  const { result } = state
  const folderName = result.folder.split('/').pop()
  const gerbers = result.files.filter((file) => file.name.startsWith('gerber/')).length
  const { errors, warnings, unconnected } = result.drc
  return (
    <div className="kicad-export-summary" role="status">
      <strong>已导出到 {folderName}</strong>
      <ul>
        <li>
          {result.zipPath.split('/').pop()}：{gerbers} 个 Gerber/钻孔文件，可直接上传板厂
        </li>
        <li>
          {result.bomPath
            ? `BOM：${result.bomPath.split('/').pop()}`
            : 'BOM：板子旁没有同名原理图，未生成'}
        </li>
        <li>坐标文件：{result.positionsPath.split('/').pop()}（不含 DNP 器件）</li>
        <li className={errors > 0 ? 'kicad-drc-bad' : undefined}>
          DRC：{errors} 个错误、{warnings} 个警告、{unconnected} 处未连接
          {errors + unconnected > 0 ? '。下单前请先处理这些问题' : ''}
        </li>
      </ul>
      <div className="kicad-export-actions">
        <button type="button" onClick={() => void window.cclinkStudio.fs.openPath(result.folder)}>
          在访达中打开
        </button>
        <button type="button" onClick={onClose}>
          收起
        </button>
      </div>
    </div>
  )
}

/** Creates a blank schematic beside the project file (named after the project when it is the first). */
function NewSchematicForm({
  kind = 'schematic',
  projectPath,
  hasSchematic,
  onCreated,
}: {
  kind?: 'schematic' | 'board'
  projectPath: string
  hasSchematic: boolean
  onCreated: (path: string) => void
}): React.ReactElement {
  const dir = projectPath.slice(0, projectPath.lastIndexOf('/'))
  const base = projectPath.slice(projectPath.lastIndexOf('/') + 1).replace(/\.kicad_pro$/i, '')
  const extension = kind === 'board' ? '.kicad_pcb' : '.kicad_sch'
  const [name, setName] = useState(
    hasSchematic ? (kind === 'board' ? 'new_board' : 'new_sheet') : base,
  )
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const create = async (): Promise<void> => {
    const clean = name.trim().replace(/\.kicad_(sch|pcb)$/i, '')
    if (!clean || /[\\/:]/.test(clean)) {
      setError('文件名不能为空，也不能包含 / \\ :')
      return
    }
    setBusy(true)
    try {
      const snapshot = await window.cclinkStudio.eda.createDocument(`${dir}/${clean}${extension}`)
      setError(null)
      onCreated(snapshot.path)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message.replace(/^.*?: /, '') : String(reason))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="kicad-new-schematic"
      onSubmit={(event) => {
        event.preventDefault()
        void create()
      }}
    >
      <span>{kind === 'board' ? '新建电路板' : '新建原理图'}</span>
      <input
        value={name}
        onChange={(event) => setName(event.target.value)}
        aria-label={kind === 'board' ? '新电路板文件名' : '新原理图文件名'}
      />
      <span className="muted">{extension}</span>
      <button type="submit" disabled={busy}>
        {busy ? '创建中…' : '新建并打开'}
      </button>
      {error && <span className="kicad-new-schematic-error">{error}</span>}
    </form>
  )
}
