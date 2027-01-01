import './BoardCheck.css'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AltiumDrawingPreview } from '@shared/altium-preview'
import type {
  HardwareRisk,
  HardwareTablePreview,
  ProductionPackageReport,
} from '@shared/ipc/hardware'
import { AltiumPreview } from '../../components/workbench/AltiumPreview'

/**
 * 板子检查 (W2): the board on top, the production check below, linked by designator. Both sides
 * show facts read from the files (Altium PCB + the existing production package check); nothing
 * here is inferred by the UI or written by it.
 */

const DESIGNATOR = /\b[A-Z]{1,4}\d{1,4}[A-Z]?\b/g

export interface BoardIssue {
  risk: HardwareRisk
  designators: string[]
}

export interface BoardCheck {
  loading: boolean
  error: string | null
  boardDir: string | null
  drawing: AltiumDrawingPreview | null
  report: ProductionPackageReport | null
  issues: BoardIssue[]
  selected: string | null
  focusKey: number
  select: (designator: string, focus?: boolean) => void
  reload: () => void
}

function rowsFor(
  table: HardwareTablePreview | undefined,
  designator: string,
): Record<string, string>[] {
  if (!table || table.unsupported) return []
  return table.rows.filter((row) =>
    Object.values(row).some((value) =>
      String(value)
        .split(/[\s,;，、]+/)
        .includes(designator),
    ),
  )
}

export function useBoardCheck(
  dir: string,
  initial: string | null,
  onSelect: (ref: string) => void,
) {
  const [state, setState] = useState<
    Pick<BoardCheck, 'loading' | 'error' | 'drawing' | 'report'> & { text: string }
  >({ loading: true, error: null, drawing: null, report: null, text: '' })
  const [selected, setSelected] = useState(initial)
  const [focusKey, setFocusKey] = useState(0)
  const [generation, setGeneration] = useState(0)
  useEffect(() => {
    let live = true
    void (async () => {
      setState((s) => ({ ...s, loading: true, error: null }))
      const report = await window.cclinkStudio.hardware.inspectProductionPackage(dir)
      const pcb = report.artifacts.find((a) => a.type === 'pcb-source' && /\.pcbdoc$/i.test(a.path))
      const text = await window.cclinkStudio.fs
        .readTextDocument(dir + '/检查报告.md')
        .then((f) => f.content)
        .catch(() => '')
      let drawing: AltiumDrawingPreview | null = null
      let error: string | null = null
      try {
        if (pcb) {
          const file = await window.cclinkStudio.fs.renderFile(pcb.path)
          if (file.kind !== 'altium-drawing') throw Error('板图解析失败，请核对 PcbDoc 文件')
          drawing = file
        }
      } catch (e) {
        error = String(e)
      }
      if (live) setState({ report, drawing, loading: false, error, text })
    })().catch((e) => {
      if (live) setState((s) => ({ ...s, error: String(e), loading: false }))
    })
    return () => {
      live = false
    }
  }, [dir, generation])
  const known = useMemo(() => {
    const set = new Set<string>()
    for (const item of state.drawing?.board?.components ?? []) set.add(item.designator)
    for (const ref of state.report?.bom?.referenceDesignators ?? []) set.add(ref)

    return set
  }, [state.drawing, state.report])

  const issues = useMemo<BoardIssue[]>(
    () =>
      (state.report?.risks ?? []).map((risk) => ({
        risk,
        designators: [
          ...new Set(
            (`${risk.title} ${risk.detail}`.match(DESIGNATOR) ?? []).filter((ref) =>
              known.has(ref),
            ),
          ),
        ],
      })),
    [state.report, known],
  )

  const select = useCallback(
    (designator: string, focus = false) => {
      onSelect(designator)
      setSelected(designator)
      if (focus) setFocusKey((value) => value + 1)
    },
    [onSelect],
  )

  return {
    known,
    boardDir: dir,
    ...state,
    issues,
    selected,
    focusKey,
    select,
    reload: () => setGeneration((value) => value + 1),
  }
}

export function BoardTop({
  check,
  view,
  save,
}: {
  check: BoardCheck
  view?: { scale: number; x: number; y: number }
  save: (v: { scale: number; x: number; y: number }) => void
}): React.ReactElement {
  const highlighted = useMemo(
    () => [...new Set(check.issues.flatMap((issue) => issue.designators))],
    [check.issues],
  )
  if (check.loading) return <p className="history-empty">正在读取板子…</p>
  if (check.error) return <></>
  if (!check.drawing)
    return (
      <p className="history-empty">
        这个目录里没有找到 Altium PCB（.PcbDoc），只能看下面的生产资料检查。
      </p>
    )
  return (
    <div className="board-check-top" data-testid="board-check-top">
      <AltiumPreview
        result={check.drawing}
        onOpenExternal={() => void window.cclinkStudio.fs.openPath(check.drawing!.path)}
        board={{
          view,
          save,
          selected: check.selected,
          highlighted,
          focusKey: check.focusKey,
          onSelect: (designator) => check.select(designator),
        }}
      />
    </div>
  )
}

const LEVEL_LABEL: Record<HardwareRisk['level'], string> = {
  blocking: '阻塞',
  warning: '注意',
  info: '提示',
}
const CONCLUSION_LABEL: Record<ProductionPackageReport['conclusion'], string> = {
  ready: '可以下单',
  'quote-only': '可以报价，不建议直接下单',
  blocked: '不能下单',
}

function Row({ row }: { row: Record<string, string> }): React.ReactElement {
  return (
    <dl className="board-check-row">
      {Object.entries(row)
        .filter(([, value]) => String(value).trim())
        .slice(0, 12)
        .map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  )
}

/** The production check and the selected component, below the task steps. */
export function BoardCheckResults({ check }: { check: BoardCheck }): React.ReactElement | null {
  if (check.loading || (!check.report && !check.error)) return null
  if (!check.report) return null
  const { report } = check
  const component = check.drawing?.board?.components.find(
    (item) => item.designator === check.selected,
  )
  const related = check.issues.filter(
    (issue) => check.selected && issue.designators.includes(check.selected),
  )
  return (
    <div className="board-check" aria-label="板子检查结果">
      <section className="board-check-issues">
        <h3>
          生产资料检查 ·{' '}
          <span className={`board-check-${report.conclusion}`}>
            {CONCLUSION_LABEL[report.conclusion]}
          </span>
        </h3>
        {check.issues.length === 0 && <p className="muted">没有发现问题。</p>}
        <ul>
          {check.issues.map((issue, index) => (
            <li key={index} className={`board-check-issue ${issue.risk.level}`}>
              <strong>
                <span className="board-check-level">{LEVEL_LABEL[issue.risk.level]}</span>
                {issue.risk.title}
              </strong>
              <p>{issue.risk.detail}</p>
              {issue.designators.length > 0 && (
                <p className="board-check-refs">
                  {issue.designators.slice(0, 40).map((ref) => (
                    <button
                      type="button"
                      key={ref}
                      className={ref === check.selected ? 'active' : ''}
                      onClick={() => check.select(ref, true)}
                    >
                      {ref}
                    </button>
                  ))}
                </p>
              )}
              <p className="muted">下一步：{issue.risk.nextAction}</p>
            </li>
          ))}
        </ul>
      </section>
      <section className="board-check-selected" aria-label="选中的器件">
        {!check.selected ? (
          <p className="muted">在上面的板子上点一个器件，或点左边问题里的位号。</p>
        ) : (
          <>
            <h3>{check.selected}</h3>
            {component ? (
              <dl className="board-check-row">
                {component.comment && (
                  <div>
                    <dt>型号</dt>
                    <dd>{component.comment}</dd>
                  </div>
                )}
                {component.footprint && (
                  <div>
                    <dt>封装</dt>
                    <dd>{component.footprint}</dd>
                  </div>
                )}
                <div>
                  <dt>所在面</dt>
                  <dd>
                    {component.side === 'top'
                      ? '顶层'
                      : component.side === 'bottom'
                        ? '底层'
                        : '未知'}
                  </dd>
                </div>
                <div>
                  <dt>旋转</dt>
                  <dd>{component.rotation}°</dd>
                </div>
              </dl>
            ) : (
              <p className="muted">PCB 里没有这个位号。</p>
            )}
            <h4>BOM</h4>
            {rowsFor(report.bom, check.selected).map((row, index) => (
              <Row key={index} row={row} />
            ))}
            {rowsFor(report.bom, check.selected).length === 0 && (
              <p className="muted">{report.bom ? 'BOM 里没有这个位号' : '没有找到 BOM'}</p>
            )}
            <h4>坐标</h4>
            {rowsFor(report.centroid, check.selected).map((row, index) => (
              <Row key={index} row={row} />
            ))}
            {rowsFor(report.centroid, check.selected).length === 0 && (
              <p className="muted">
                {report.centroid ? '坐标文件里没有这个位号' : '没有找到坐标文件'}
              </p>
            )}
            {related.length > 0 && (
              <>
                <h4>相关问题</h4>
                <ul>
                  {related.map((issue, index) => (
                    <li key={index}>{issue.risk.title}</li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </section>
    </div>
  )
}
