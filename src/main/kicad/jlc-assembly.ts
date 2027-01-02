import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, relative } from 'node:path'
import { jlcField, jlcNumber, type JlcCheck } from '../../shared/kicad-preview'
import { loadSheetProject, pageReference, type SheetProject } from '../eda/kicad-sheet-project'
import { list, str } from '../../shared/eda/sexpr'
import { parseKicadBoard, boardBounds } from '../../shared/eda/kicad-pcb'
import type { KicadRun } from './kicad-cli'

// KiCad quotes text and doubles embedded quotes. Newlines inside a cell are data.
export function readTable(text: string, columns: string[]) {
  const rows: string[][] = []
  let row: string[] = [],
    cell = '',
    quoted = false
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n'
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && (c === ',' || c === '\n' || c === '\r')) {
      row.push(cell.trim())
      cell = ''
      if (c !== ',') {
        if (row.some(Boolean)) rows.push(row)
        row = []
      }
    } else cell += c
  }
  const header = rows.shift()
  if (
    quoted ||
    header?.length !== columns.length ||
    columns.some((name, i) => header[i] !== name) ||
    rows.some((r) => r.length !== columns.length)
  )
    throw Error('KiCad 表格列不完整，请核对 ' + columns.join(', '))
  return rows
}
function csv(rows: string[][]) {
  return (
    rows
      .map((row) =>
        row
          .map((cell) => (/[",\r\n]/.test(cell) ? '"' + cell.replaceAll('"', '""') + '"' : cell))
          .join(','),
      )
      .join('\r\n') + '\r\n'
  )
}

export function partNumber(ref: string, fields: { name: string; value: string }[]) {
  const used = fields.filter((f) => jlcField(f.name) && f.value.trim())
  const values = new Set(used.map((f) => f.value.trim()))
  const issue = used.some((f) => !jlcNumber.test(f.value.trim()))
    ? '编号写法错误，请用大写 C 加数字'
    : values.size > 1
      ? '几个编号互相矛盾'
      : ''
  if (issue)
    throw Error(
      ref +
        ' ' +
        issue +
        '，请先回原理图改正，避免买错。' +
        used.map((f) => f.name + '=' + f.value).join('、'),
    )
  return used[0]?.value.trim() ?? ''
}
export function placement(row: string[]) {
  const [ref, , , x, y, angle, side] = row
  if (
    ![x, y, angle].every((v) => /^[+-]?\d+(?:\.\d+)?$/.test(v) && Number.isFinite(Number(v))) ||
    !['top', 'bottom'].includes(side)
  )
    throw Error(ref + ' 的位置、角度或所在面有误')
  const rot = Math.round((((Number(angle) % 360) + 360) % 360) * 1000) % 360000
  return [ref, x, y, side === 'top' ? 'Top' : 'Bottom', (rot / 1000).toFixed(3)]
}
function indexRows(rows: string[][], col: number, title: string) {
  const result = new Map<string, string[]>(),
    seen = new Set<string>()
  for (const row of rows) {
    const ref = row[col]
    if (!/^[A-Za-z][\w#+.-]*$/.test(ref) || seen.has(ref.toUpperCase()))
      throw Error(title + ' 标记无效、重名或仅大小写不同：' + ref)
    seen.add(ref.toUpperCase())
    result.set(ref, row)
  }
  return result
}

function indexSymbols(project: SheetProject) {
  const identities = new Map<string, Set<string>>()
  const symbols = new Map<
    string,
    {
      sheet: string
      uuid: string
      field: string
      spec: string
      fields: { name: string; value: string }[]
      excluded: boolean
      dnp: boolean
      reason?: string
    }
  >()
  const names = new Set<string>()
  const units = new Map<string, Set<number>>()
  const copies = new Map<string, number>()
  for (const page of project.pages) copies.set(page.file, (copies.get(page.file) ?? 0) + 1)
  for (const page of project.pages) {
    for (const s of page.model.symbols) {
      const ref = pageReference(project.project, page, s)
      if (ref.startsWith('#')) continue
      const fields = s.fields
        .filter((f) => jlcField(f.name))
        .map(({ name, value }) => ({ name, value }))
      for (const f of fields) names.add(f.name)
      const old = symbols.get(ref)
      const seen = units.get(ref) ?? new Set<number>()
      if (seen.has(s.unit)) throw Error(ref + ' 在原理图中重复，请检查标记')
      seen.add(s.unit)
      units.set(ref, seen)
      const refs = identities.get(s.uuid) ?? new Set<string>()
      refs.add(ref)
      identities.set(s.uuid, refs)
      const excluded =
        s.dnp || !s.inBom || !s.onBoard || str(list(s.node, 'in_pos_files'), 1) === 'no'
      if (old && (old.excluded !== excluded || old.dnp !== s.dnp))
        throw Error(ref + ' 多个单元的安装设置不同')
      const spec = s.fields
        .filter(
          (f) =>
            !jlcField(f.name) &&
            !['Reference', 'Value', 'Footprint', 'Datasheet', 'Description'].includes(f.name) &&
            f.value &&
            !f.name.startsWith('ki_'),
        )
        .map((f) => f.name + '=' + f.value)
        .sort()
        .join(' · ')
      const reason =
        old || s.unit !== 1 || (page.model.libSymbols.get(s.libId)?.unitCount ?? 1) > 1
          ? '多单元或重复标记，请逐个核对'
          : copies.get(page.file)! > 1
            ? '子图重复使用，不能唯一定位'
            : fields.length > 1
              ? '存在多个编号字段，请在属性栏选择'
              : undefined
      symbols.set(ref, {
        sheet: relative(dirname(project.root), page.file),
        uuid: s.uuid,
        spec,
        field: fields[0]?.name ?? 'LCSC Part #',
        fields: [...(old?.fields ?? []), ...fields],
        excluded,
        dnp: s.dnp,
        reason,
      })
    }
  }
  for (const item of symbols.values())
    if (!item.uuid || identities.get(item.uuid)?.size !== 1)
      item.reason = '无法唯一定位元件，请在原理图核对'
  return { symbols, names: [...names] }
}

export async function assemblySource(pcb: string) {
  const stem = pcb.slice(0, -'.kicad_pcb'.length)
  const sch = stem + '.kicad_sch'
  const project = await loadSheetProject(sch, (file) =>
    readFile(file, 'utf8').catch(() => {
      throw Error('缺少或无法读取原理图 ' + relative(dirname(pcb), file) + '，请找回配套图纸')
    }),
  )
  const board = await readFile(pcb, 'utf8')
  const pro = stem + '.kicad_pro'
  const config = await readFile(pro, 'utf8').catch((e) => {
    if (e.code === 'ENOENT') return ''
    throw e
  })
  const files = [
    ...[...project.files].map(([file, v]) => [file, v.text]),
    [pcb, board],
    [pro, config],
  ]
  const hash = createHash('sha256')
  for (const [path, content] of files)
    hash.update(JSON.stringify([relative(dirname(pcb), path), content.length])).update(content)
  return { project, board, version: hash.digest('hex') }
}

export async function convertAssembly(
  source: Awaited<ReturnType<typeof assemblySource>>,
  run: KicadRun,
  cli: string,
  bomPath: string,
  posPath: string,
  drc: Pick<JlcCheck, 'warnings'> & { errors: number; unconnected: number },
) {
  const { symbols, names } = indexSymbols(source.project)
  const headers = ['Comment', 'Designator', 'Footprint', ...names.map((_, i) => 'P' + i)]
  await run(cli, [
    'sch',
    'export',
    'bom',
    '--exclude-dnp',
    '--fields',
    ['Value', 'Reference', 'Footprint', ...names].join(','),
    '--labels',
    headers.join(','),
    '-o',
    bomPath,
    source.project.root,
  ])
  const bom = indexRows(readTable(await readFile(bomPath, 'utf8'), headers), 1, '清单')
  const pos = indexRows(
    readTable(await readFile(posPath, 'utf8'), [
      'Ref',
      'Val',
      'Package',
      'PosX',
      'PosY',
      'Rot',
      'Side',
    ]),
    0,
    '坐标',
  )
  const report: JlcCheck = {
    version: source.version,
    errors: [],
    warnings: drc.warnings,
    count: 0,
    missing: [],
    assigned: [],
    unspecified: [],
    excluded: [],
    placementWarnings: [],
  }
  const { errors } = report
  if (drc.errors || drc.unconnected)
    errors.push(
      '板子有 ' + drc.errors + ' 个错误、' + drc.unconnected + ' 处未连接，请打开「检查」修复',
    )
  const parts = [['Comment', 'Designator', 'Footprint', '嘉立创元件编号']]
  const placements = [['Designator', 'Mid X', 'Mid Y', 'Layer', 'Rotation']]
  const boardRefs = new Set<string>()
  const excludedFootprints = new Set<string>()
  const board = parseKicadBoard(source.board)
  for (const footprint of board.footprints) {
    const ref = footprint.reference
    const flags =
      list(footprint.node, 'attr')?.items.map((a) => (a.kind === 'atom' ? a.value : '')) ?? []
    const item = symbols.get(ref)
    if (boardRefs.has(ref)) errors.push(ref + ' 在板子上重复')
    boardRefs.add(ref)
    // Library footprints can opt out independently of their schematic symbols.
    const dnp = flags.includes('dnp')
    if (item && item.dnp !== dnp)
      errors.push(ref + ' 的板子和原理图“不安装”（DNP）设置不同，请核对')
    if (dnp || flags.includes('exclude_from_bom') || flags.includes('exclude_from_pos_files'))
      excludedFootprints.add(ref)
  }
  for (const ref of new Set([
    ...bom.keys(),
    ...pos.keys(),
    ...symbols.keys(),
    ...excludedFootprints,
  ])) {
    const item = symbols.get(ref)
    if (item?.excluded || excludedFootprints.has(ref)) {
      report.excluded.push(ref)
      continue
    }
    const b = bom.get(ref),
      p = pos.get(ref)
    if (!b || !p || !item) {
      errors.push(
        ref +
          (!item ? ' 找不到原理图元件' : !b ? ' 不在清单里' : ' 不在坐标里') +
          '，请核对是否安装、是否更新了板子',
      )
      continue
    }
    const [value, , full, ...numbers] = b
    const footprint = full.replace(/^[^:]+:/, '')
    if (!footprint || footprint !== p[2] || (value && value !== p[1])) {
      errors.push(ref + ' 的规格或封装对不上，请核对原理图和板子')
      continue
    }
    try {
      const number = partNumber(ref, item.fields)
      if (
        partNumber(
          ref,
          names.map((name, i) => ({ name, value: numbers[i] })),
        ) !== number
      )
        throw Error(ref + ' 编号与原理图不一致')
      placements.push(placement(p))
      parts.push([value, ref, footprint, number])
      report.count++
      if (!value) report.unspecified.push(ref)
      if (number) report.assigned.push({ ref, number })
      else {
        const { uuid, field, reason, sheet } = item
        report.missing.push({
          ref,
          value,
          footprint: full,
          uuid,
          field,
          reason,
          sheet,
          spec: item.spec,
        })
      }
    } catch (error) {
      errors.push((error as Error).message)
    }
  }
  const bounds = boardBounds(board)
  if (bounds && report.count) {
    const checkSpan = (col: number, direction: string, limit: number) => {
      let min = placements[1],
        max = min
      for (let i = 2; i < placements.length; i++) {
        const row = placements[i]
        if (Number(row[col]) < Number(min[col])) min = row
        if (Number(row[col]) > Number(max[col])) max = row
      }
      if (Number(max[col]) - Number(min[col]) > limit + 0.001)
        report.placementWarnings.push(
          min[0] +
            ' 到 ' +
            max[0] +
            ' 的' +
            direction +
            '坐标跨度超过板框尺寸。板边连接器的定位点可能在板外，请在下单页核对位置。',
        )
    }
    checkSpan(1, '横向', bounds.maxX - bounds.minX)
    checkSpan(2, '纵向', bounds.maxY - bounds.minY)
  }
  if (!report.count && !errors.length) errors.push('没有要安装的元件，请核对原理图')
  if (!errors.length)
    await Promise.all([writeFile(bomPath, csv(parts)), writeFile(posPath, csv(placements))])
  return report
}
