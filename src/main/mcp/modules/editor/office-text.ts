import { extname } from 'node:path'
import type { FsRenderResult } from '../../../../shared/ipc/fs'

/** Office 文件由 FileService 的只读解析器转成文本，供 Agent 读取。 */
const OFFICE_TEXT_EXTENSIONS = new Set(['.xlsx', '.xlsm', '.docx', '.pptx'])

export function isOfficeTextExtractable(filePath: string): boolean {
  return OFFICE_TEXT_EXTENSIONS.has(extname(filePath).toLowerCase())
}

function cleanCell(text: string): string {
  return text.replace(/[\t\r\n]+/g, ' ').trim()
}

/**
 * 把 FileService 的预览结果转成 Agent 可读的纯文本。
 * 返回 null 表示该结果不是可提取文本的 Office 预览（例如解析失败返回的 unsupported）。
 */
export function officeRenderResultToText(result: FsRenderResult): string | null {
  if (result.kind === 'spreadsheet-preview') {
    const parts: string[] = [`# ${result.fileName}（xlsx 只读文本提取，单元格以 Tab 分隔）`]
    if (result.warning) parts.push(`注意：${result.warning}`)
    if (result.sheetsTruncated) parts.push('注意：工作表数量超出上限，仅提取了前面的工作表。')
    for (const sheet of result.sheets) {
      const header = [
        `## 工作表：${sheet.name}`,
        sheet.hidden ? '（隐藏）' : '',
        `（共 ${sheet.totalRows} 行 × ${sheet.totalColumns} 列`,
        sheet.truncated ? `，仅提取前 ${sheet.rows.length} 行/部分列）` : '）',
      ].join('')
      parts.push('', header)
      if (sheet.error) {
        parts.push(`该工作表解析失败：${sheet.error}`)
        continue
      }
      const lines = sheet.rows
        .map((row, index) => {
          const cells = row.map((cell) => (cell ? cleanCell(cell.text) : ''))
          while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop()
          return cells.length > 0 ? `${index + 1}\t${cells.join('\t')}` : ''
        })
        .filter((line) => line.length > 0)
      parts.push(lines.length > 0 ? lines.join('\n') : '（空表）')
    }
    return parts.join('\n')
  }

  if (result.kind === 'office-preview' || result.kind === 'presentation') {
    const label = result.kind === 'office-preview' && result.officeKind === 'word' ? 'docx' : 'pptx'
    const parts: string[] = [`# ${result.fileName}（${label} 只读文本提取）`]
    if (result.truncated) parts.push('注意：内容超出上限，仅提取了前面部分。')
    for (const block of result.blocks) {
      if (block.type === 'table') {
        parts.push(block.rows.map((row) => row.map(cleanCell).join('\t')).join('\n'))
      } else if (block.type === 'slide') {
        parts.push(`## 第 ${block.index} 页：${block.title}`, ...block.lines)
      } else if (block.type === 'heading') {
        parts.push(`${'#'.repeat(Math.min(Math.max(block.level ?? 1, 1), 6))} ${block.text}`)
      } else if (block.type === 'list-item') {
        parts.push(`- ${block.text}`)
      } else {
        parts.push(block.text)
      }
    }
    return parts.join('\n')
  }

  return null
}
