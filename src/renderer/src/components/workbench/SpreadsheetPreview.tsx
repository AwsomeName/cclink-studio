import { useMemo, useState } from 'react'
import type { FsRenderResult, FsSpreadsheetSheet } from '@shared/ipc/fs'
import './spreadsheet-preview.css'

type SpreadsheetResult = Extract<FsRenderResult, { kind: 'spreadsheet-preview' }>

interface SpreadsheetPreviewProps {
  result: SpreadsheetResult
  onOpenExternal: () => void
}

export function SpreadsheetPreview({
  result,
  onOpenExternal,
}: SpreadsheetPreviewProps): React.ReactElement {
  const firstVisible = Math.max(
    0,
    result.sheets.findIndex((sheet) => !sheet.hidden),
  )
  const [activeIndex, setActiveIndex] = useState(firstVisible)
  const sheet = result.sheets[activeIndex] ?? result.sheets[0]

  return (
    <div className="file-preview spreadsheet">
      <div className="file-preview-toolbar">
        <div>
          <div className="file-preview-title">{result.fileName}</div>
          <div className="file-preview-path">{result.path}</div>
        </div>
        <button type="button" onClick={onOpenExternal}>
          系统打开
        </button>
      </div>
      {result.warning && <div className="spreadsheet-preview-notice">{result.warning}</div>}
      <div className="spreadsheet-preview-stage">
        {sheet ? <SheetGrid key={activeIndex} sheet={sheet} /> : null}
      </div>
      <div className="spreadsheet-preview-tabs" role="tablist" aria-label="工作表">
        {result.sheets.map((item, index) => (
          <button
            key={`${index}-${item.name}`}
            type="button"
            role="tab"
            aria-selected={index === activeIndex}
            className={`spreadsheet-preview-tab${index === activeIndex ? ' active' : ''}${
              item.hidden ? ' hidden-sheet' : ''
            }`}
            title={item.hidden ? `${item.name}（隐藏工作表）` : item.name}
            onClick={() => setActiveIndex(index)}
          >
            {item.name}
          </button>
        ))}
        {result.sheetsTruncated && (
          <span className="spreadsheet-preview-tabs-note">更多工作表未显示</span>
        )}
      </div>
    </div>
  )
}

function SheetGrid({ sheet }: { sheet: FsSpreadsheetSheet }): React.ReactElement {
  const layout = useMemo(() => buildMergeLayout(sheet), [sheet])
  const columnCount = sheet.rows[0]?.length ?? 0

  if (sheet.error && sheet.rows.length === 0) {
    return <div className="spreadsheet-preview-empty">{sheet.error}</div>
  }
  if (sheet.rows.length === 0 || columnCount === 0) {
    return <div className="spreadsheet-preview-empty">该工作表没有数据。</div>
  }

  return (
    <>
      {(sheet.error || sheet.truncated) && (
        <div className="spreadsheet-preview-sheet-note">
          {sheet.error ??
            `内容较大，仅显示前 ${sheet.rows.length} 行 × ${columnCount} 列（共 ${sheet.totalRows} 行 × ${sheet.totalColumns} 列）。`}
        </div>
      )}
      <div className="spreadsheet-preview-scroll">
        <table className="spreadsheet-preview-grid">
          <thead>
            <tr>
              <th className="spreadsheet-preview-corner" />
              {Array.from({ length: columnCount }, (_, column) => (
                <th key={column} className="spreadsheet-preview-col-head">
                  {columnName(column)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                <th className="spreadsheet-preview-row-head">{rowIndex + 1}</th>
                {row.map((cell, columnIndex) => {
                  const key = rowIndex * columnCount + columnIndex
                  if (layout.covered.has(key)) return null
                  const span = layout.spans.get(key)
                  return (
                    <td
                      key={columnIndex}
                      rowSpan={span?.rowSpan}
                      colSpan={span?.columnSpan}
                      className={cell?.numeric ? 'numeric' : undefined}
                      title={cell && cell.text.length > 24 ? cell.text : undefined}
                    >
                      {cell?.text ?? ''}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

interface MergeLayout {
  spans: Map<number, { rowSpan: number; columnSpan: number }>
  covered: Set<number>
}

function buildMergeLayout(sheet: FsSpreadsheetSheet): MergeLayout {
  const rowCount = sheet.rows.length
  const columnCount = sheet.rows[0]?.length ?? 0
  const spans = new Map<number, { rowSpan: number; columnSpan: number }>()
  const covered = new Set<number>()

  for (const merge of sheet.merges) {
    if (merge.row >= rowCount || merge.column >= columnCount) continue
    const rowSpan = Math.min(merge.rowSpan, rowCount - merge.row)
    const columnSpan = Math.min(merge.columnSpan, columnCount - merge.column)
    if (rowSpan <= 1 && columnSpan <= 1) continue
    const anchor = merge.row * columnCount + merge.column
    // 与已有合并区域重叠的异常数据直接忽略，避免表格错位。
    if (covered.has(anchor) || spans.has(anchor)) continue
    spans.set(anchor, { rowSpan, columnSpan })
    for (let r = merge.row; r < merge.row + rowSpan; r += 1) {
      for (let c = merge.column; c < merge.column + columnSpan; c += 1) {
        const key = r * columnCount + c
        if (key !== anchor) covered.add(key)
      }
    }
  }

  return { spans, covered }
}

export function columnName(index: number): string {
  let name = ''
  let value = index + 1
  while (value > 0) {
    const remainder = (value - 1) % 26
    name = String.fromCharCode(65 + remainder) + name
    value = Math.floor((value - 1) / 26)
  }
  return name
}
