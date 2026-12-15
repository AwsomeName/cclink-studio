import { createHash, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  FOOD_PURCHASE_FILE,
  foodPurchasePatchSchema,
  foodPurchaseValuesSchema,
  withLowest,
  type FoodPurchase,
  type FoodPurchaseList,
  type FoodPurchasePatch,
  type FoodPurchaseValues,
} from '../../shared/diet/food-purchase'

const COLUMNS: Array<[keyof FoodPurchaseValues, string]> = [
  ['date', '采购日期'],
  ['food', '食物'],
  ['price', '价格'],
  ['channel', '渠道'],
  ['note', '备注'],
]
const TEMPLATE = `# 食物采购\n\n| ${COLUMNS.map(([, name]) => name).join(' | ')} |\n| ${COLUMNS.map(() => '---').join(' | ')} |\n`

const splitCells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'))
const joinCells = (cells: string[]): string =>
  `| ${cells.map((cell) => cell.replace(/\|/g, '\\|')).join(' | ')} |`
const isSeparator = (cells: string[]): boolean => cells.every((cell) => /^:?-{3,}:?$/.test(cell))

interface ParsedRow {
  id: string
  line: number
  columns: string[]
  values: FoodPurchaseValues
}
interface ParsedFile {
  lines: string[]
  rows: ParsedRow[]
  unreadable: number
  /** 最后一张采购表的表头和末行，追加写在它后面。 */
  table: { columns: string[]; lastLine: number } | null
}

export function parsePurchaseFile(content: string): ParsedFile {
  const lines = content.split('\n')
  const rows: ParsedRow[] = []
  const seen = new Map<string, number>()
  let unreadable = 0
  let columns: string[] | null = null
  let inOtherTable = false
  let table: ParsedFile['table'] = null
  lines.forEach((line, index) => {
    if (!line.trim().startsWith('|')) {
      columns = null
      inOtherTable = false
      return
    }
    if (inOtherTable) return
    const cells = splitCells(line)
    if (!columns) {
      if (cells.includes('采购日期') && cells.includes('食物')) {
        columns = cells
        table = { columns: cells, lastLine: index }
      } else inOtherTable = true
      return
    }
    const header: string[] = columns
    table = { columns: header, lastLine: index }
    if (isSeparator(cells)) return
    const read = (name: string): string => cells[header.indexOf(name)] ?? ''
    const values = Object.fromEntries(
      COLUMNS.map(([key, name]) => [key, read(name)]),
    ) as FoodPurchaseValues
    if (!/^\d{4}-\d{2}-\d{2}$/.test(values.date) || !values.food) {
      unreadable++
      return
    }
    const hash = createHash('sha256').update(line.trim()).digest('hex').slice(0, 12)
    const count = (seen.get(hash) ?? 0) + 1
    seen.set(hash, count)
    rows.push({ id: count > 1 ? `${hash}-${count}` : hash, line: index, columns: header, values })
  })
  return { lines, rows, unreadable, table }
}

/** 一行的新文本：只改采购字段，用户自己加的列原样保留。 */
function rowText(columns: string[], current: string[], values: FoodPurchaseValues): string {
  return joinCells(
    columns.map((name, index) => {
      const field = COLUMNS.find(([, label]) => label === name)
      return field ? values[field[0]] : (current[index] ?? '')
    }),
  )
}

/** 食物采购.md 的唯一写入者：页面 IPC 和 Agent 工具都走这里，写入排队执行。 */
export class FoodPurchaseService {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly personalRoot: () => string | null) {}

  isPersonalRoot(workspacePath: string): boolean {
    const personal = this.personalRoot()
    if (!personal) return false
    if (resolve(personal) === resolve(workspacePath)) return true
    try {
      return realpathSync(personal) === realpathSync(workspacePath)
    } catch {
      return false
    }
  }

  async list(workspacePath: string): Promise<FoodPurchaseList> {
    const file = parsePurchaseFile(await this.read(this.file(workspacePath)))
    return { purchases: this.project(file), unreadable: file.unreadable }
  }

  add(workspacePath: string, input: FoodPurchaseValues): Promise<FoodPurchase> {
    const values = foodPurchaseValuesSchema.parse(input)
    return this.write(workspacePath, (file) => {
      let table = file.table
      if (!table) {
        while (file.lines.length && !file.lines.at(-1)?.trim()) file.lines.pop()
        const template = TEMPLATE.trimEnd().split('\n')
        file.lines.push(...(file.lines.length ? ['', ...template.slice(2)] : template), '')
        table = { columns: COLUMNS.map(([, name]) => name), lastLine: file.lines.length - 2 }
      }
      const missing = COLUMNS.find(([key, name]) => values[key] && !table.columns.includes(name))
      if (missing) throw new Error(`${FOOD_PURCHASE_FILE} 的表格里没有「${missing[1]}」列`)
      const line = table.lastLine + 1
      file.lines.splice(line, 0, rowText(table.columns, [], values))
      return line
    })
  }

  update(workspacePath: string, id: string, input: FoodPurchasePatch): Promise<FoodPurchase> {
    const patch = foodPurchasePatchSchema.parse(input)
    return this.write(workspacePath, (file) => {
      const row = this.find(file, id)
      const values = foodPurchaseValuesSchema.parse({
        ...row.values,
        ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
      })
      const missing = COLUMNS.find(([key, name]) => values[key] && !row.columns.includes(name))
      if (missing) throw new Error(`${FOOD_PURCHASE_FILE} 的表格里没有「${missing[1]}」列`)
      file.lines[row.line] = rowText(row.columns, splitCells(file.lines[row.line]), values)
      return row.line
    })
  }

  async remove(workspacePath: string, id: string): Promise<void> {
    await this.write(workspacePath, (file) => {
      file.lines.splice(this.find(file, id).line, 1)
      return null
    })
  }

  /** 打开记录文件前调用：还没有文件时建一张空表。 */
  async ensureFile(workspacePath: string): Promise<string> {
    const path = this.file(workspacePath)
    await this.enqueue(async () => {
      if (!(await this.read(path))) await this.save(path, TEMPLATE)
    })
    return path
  }

  private file(workspacePath: string): string {
    const personal = this.personalRoot()
    if (!personal || !this.isPersonalRoot(workspacePath))
      throw new Error('食物采购记录只在“我的空间”中可用')
    return join(personal, FOOD_PURCHASE_FILE)
  }

  private find(file: ParsedFile, id: string): ParsedRow {
    const row = file.rows.find((item) => item.id === id)
    if (!row) throw new Error('这条记录已被改动或删除，请重新读取后再改')
    return row
  }

  private project(file: ParsedFile): FoodPurchase[] {
    // 同一天里后记的排前面。
    return withLowest(file.rows.map((row) => ({ id: row.id, ...row.values })))
      .reverse()
      .sort((a, b) => b.date.localeCompare(a.date))
  }

  private write(workspacePath: string, change: (file: ParsedFile) => number): Promise<FoodPurchase>
  private write(workspacePath: string, change: (file: ParsedFile) => null): Promise<null>
  private write(
    workspacePath: string,
    change: (file: ParsedFile) => number | null,
  ): Promise<FoodPurchase | null> {
    const path = this.file(workspacePath)
    return this.enqueue(async () => {
      const file = parsePurchaseFile(await this.read(path))
      const line = change(file)
      const content = file.lines.join('\n')
      const next = parsePurchaseFile(content)
      const row = line === null ? null : next.rows.find((item) => item.line === line)
      if (row === undefined) throw new Error(`没能写入 ${FOOD_PURCHASE_FILE}`)
      await this.save(path, content)
      return row && (this.project(next).find((item) => item.id === row.id) ?? null)
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.queue.then(operation)
    this.queue = task.catch(() => undefined)
    return task
  }

  private async read(path: string): Promise<string> {
    try {
      const stat = await lstat(path)
      if (!stat.isFile()) throw new Error(`${FOOD_PURCHASE_FILE} 不是普通文件`)
      return await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
      throw error
    }
  }

  private async save(path: string, content: string): Promise<void> {
    const temporary = `${path}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, content)
      await rename(temporary, path)
    } finally {
      await rm(temporary, { force: true })
    }
  }
}
