import { describe, expect, it } from 'vitest'
import {
  buildXlsxPreview,
  classifyNumberFormat,
  formatNumber,
  MAX_XLSX_PREVIEW_ROWS,
  parseCellRef,
} from './xlsx-preview'

describe('xlsx preview', () => {
  it('parses cell references', () => {
    expect(parseCellRef('A1')).toEqual({ row: 1, column: 1 })
    expect(parseCellRef('$AB$12')).toEqual({ row: 12, column: 28 })
    expect(parseCellRef('bad')).toBeNull()
  })

  it('classifies common number formats', () => {
    expect(classifyNumberFormat('General')).toEqual({ kind: 'general' })
    expect(classifyNumberFormat('yyyy"年"m"月"d"日"')).toMatchObject({ kind: 'date', date: true })
    expect(classifyNumberFormat('h:mm:ss')).toEqual({
      kind: 'date',
      date: false,
      time: true,
      seconds: true,
    })
    expect(classifyNumberFormat('#,##0.00_);[Red](#,##0.00)')).toEqual({
      kind: 'fixed',
      decimals: 2,
      grouping: true,
    })
    expect(classifyNumberFormat('0.0%')).toEqual({ kind: 'percent', decimals: 1 })
    expect(classifyNumberFormat('0.00E+00')).toMatchObject({ kind: 'fixed' })
  })

  it('formats numbers by kind', () => {
    expect(formatNumber(1234567.891, { kind: 'fixed', decimals: 2, grouping: true }, false)).toBe(
      '1,234,567.89',
    )
    expect(
      formatNumber(45627.5, { kind: 'date', date: true, time: true, seconds: false }, false),
    ).toBe('2024-12-01 12:00')
    expect(formatNumber(0, { kind: 'date', date: true, time: false, seconds: false }, true)).toBe(
      '1904-01-01',
    )
  })

  it('caps rows and reports truncation and oversized sheets', () => {
    const rows = Array.from(
      { length: MAX_XLSX_PREVIEW_ROWS + 5 },
      (_, index) => `<row r="${index + 1}"><c r="A${index + 1}"><v>${index}</v></c></row>`,
    ).join('')
    const preview = buildXlsxPreview(
      new Map([
        [
          'xl/workbook.xml',
          '<workbook><sheets><sheet name="大表" r:id="rId1"/><sheet name="超大" r:id="rId2"/></sheets></workbook>',
        ],
        [
          'xl/_rels/workbook.xml.rels',
          '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
        ],
        ['xl/worksheets/sheet1.xml', `<worksheet><sheetData>${rows}</sheetData></worksheet>`],
      ]),
      new Set(['xl/worksheets/sheet2.xml']),
    )

    expect(preview.sheets[0]).toMatchObject({
      name: '大表',
      totalRows: MAX_XLSX_PREVIEW_ROWS + 5,
      truncated: true,
    })
    expect(preview.sheets[0].rows).toHaveLength(MAX_XLSX_PREVIEW_ROWS)
    expect(preview.sheets[1]).toMatchObject({ name: '超大', rows: [] })
    expect(preview.sheets[1].error).toContain('过大')
  })

  it('reports workbooks without sheets', () => {
    expect(buildXlsxPreview(new Map()).error).toContain('没有找到工作表')
  })
})
