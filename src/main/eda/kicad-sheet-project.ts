// File paths identify documents. KiCad UUID paths identify occurrences of the same document.
import type { FileAccessContext } from '../fs/file-service'
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import {
  parseKicadSchematic,
  type KicadSchematic,
  type SchSymbol,
} from '../../shared/eda/kicad-schematic'
import { list, lists, num, str } from '../../shared/eda/sexpr'
import { instanceNode, type SetInstanceOp } from '../../shared/eda/kicad-schematic-hierarchy'

export interface SheetFileAccess extends FileAccessContext {
  listSheetFiles?: (dir: string) => Promise<string[]>
}

export function sheetAccess(
  files: {
    withAccess<T>(access: FileAccessContext, fn: () => T): T
    readDir?: (dir: string) => Promise<{ name: string }[]>
  },
  access: FileAccessContext,
): SheetFileAccess {
  if (!files.readDir) return access
  return {
    ...access,
    listSheetFiles: async (dir) =>
      (await files.withAccess(access, () => files.readDir!(dir)))
        .map((entry) => entry.name)
        .filter((name) => /\.kicad_(sch|pro)$/i.test(name)),
  }
}

export interface ProjectPage {
  file: string
  path: string
  name: string
  sheetUuid: string
  parent: ProjectPage | null
  model: KicadSchematic
}

export function childSheetFile(root: string, parent: string, file: string): string {
  const child = resolve(dirname(parent), file)
  const rel = relative(dirname(root), child)
  if (
    isAbsolute(file) ||
    extname(child).toLowerCase() !== '.kicad_sch' ||
    rel === '..' ||
    rel.startsWith('..' + sep) ||
    isAbsolute(rel)
  )
    throw new Error('子图必须是工程目录内的 .kicad_sch 文件')
  return child
}

export async function loadSheetProject(root: string, read: (file: string) => Promise<string>) {
  const project = basename(root, extname(root))
  const files = new Map<string, { text: string; model: KicadSchematic }>()
  const pages: ProjectPage[] = []
  const walk = async (
    file: string,
    name: string,
    parent: ProjectPage | null,
    uuid: string,
    ancestors: Set<string>,
  ) => {
    if (ancestors.has(file)) throw new Error('子图循环引用：' + file)
    if (pages.length >= 4096 || ancestors.size >= 128)
      throw new Error('层级工程超过可读取的页数或深度')
    let source = files.get(file)
    if (!source) {
      const text = await read(file)
      source = { text, model: parseKicadSchematic(text) }
      files.set(file, source)
    }
    const path = parent ? parent.path + '/' + uuid : '/' + source.model.uuid
    const instance = { project, path }
    const differentUnit = source.model.symbols.some(
      (symbol) =>
        num(list(instanceNode(symbol.node, instance), 'unit'), 1, symbol.unit) !== symbol.unit,
    )
    const model = differentUnit ? parseKicadSchematic(source.text, instance) : source.model
    const page = { file, path, name, parent, model, sheetUuid: uuid }
    pages.push(page)
    const next = new Set(ancestors).add(file)
    for (const sheet of model.sheets)
      await walk(childSheetFile(root, file, sheet.file), sheet.name, page, sheet.uuid, next)
  }
  await walk(root, project, null, '', new Set())
  return { root, project, pages, files }
}

export type SheetProject = Awaited<ReturnType<typeof loadSheetProject>>

export function pageReference(project: string, page: ProjectPage, symbol: SchSymbol): string {
  return (
    str(list(instanceNode(symbol.node, { project, path: page.path }), 'reference'), 1) ||
    symbol.fields.find((f) => f.name === 'Reference')?.value ||
    symbol.reference
  )
}

export function referenceAllocator(project: SheetProject, reset = false) {
  const used = new Map<string, Array<{ libId: string; unit: number }>>()
  const max = new Map<string, bigint>()
  const reserve = (ref: string, libId = '', unit = 1) => {
    const match = /^(.*?)(\d+)$/.exec(ref)
    if (match && BigInt(match[2]) > (max.get(match[1]) ?? 0n)) max.set(match[1], BigInt(match[2]))
    const occupants = used.get(ref) ?? []
    occupants.push({ libId, unit })
    used.set(ref, occupants)
  }
  if (!reset)
    for (const page of project.pages)
      for (const symbol of page.model.symbols)
        reserve(pageReference(project.project, page, symbol), symbol.libId, symbol.unit)
  return {
    reserve,
    has: (ref: string) => used.has(ref),
    conflicts(ref: string, libId: string, unit: number) {
      return used.get(ref)?.some((o) => o.libId !== libId || o.unit === unit) ?? false
    },
    next(prefix: string, libId = '', unit = 1) {
      const ref = prefix + String((max.get(prefix) ?? 0n) + 1n)
      reserve(ref, libId, unit)
      return ref
    },
  }
}

export function annotation(
  project: SheetProject,
  reset: boolean,
  existingPages?: ReadonlySet<string>,
): Map<string, SetInstanceOp[]> {
  const allocator = referenceAllocator(project, reset)
  const edits = new Map<string, SetInstanceOp[]>()
  const first = new Set<string>()
  const packages = new Map<string, Array<{ units: Set<number>; reference: string }>>()
  for (const page of project.pages) {
    const primary = !first.has(page.file)
    first.add(page.file)
    for (const symbol of page.model.symbols) {
      const instance = { project: project.project, path: page.path }
      if (!reset && instanceNode(symbol.node, instance)) continue
      const old = pageReference(project.project, page, symbol)
      const prefix = old.replace(/[\d?]+$/, '') || 'U'
      // Existing instance references identify a package even if its units span pages.
      // A newly referenced subtree inherits properties from a different instance.
      const scope = instanceNode(symbol.node, instance) ? '' : page.path
      const key = [scope, symbol.libId, old].join('\n')
      const groups = packages.get(key) ?? []
      let group = groups.find((g) => !g.units.has(symbol.unit) && !old.endsWith('?'))
      if (!group) {
        const preserve = !reset && existingPages?.has(page.path) && /\d$/.test(old)
        group = { units: new Set(), reference: preserve ? old : allocator.next(prefix) }
        groups.push(group)
        packages.set(key, groups)
      }
      group.units.add(symbol.unit)
      const ops = edits.get(page.file) ?? []
      ops.push({
        op: 'set_instance_reference',
        uuid: symbol.uuid,
        reference: group.reference,
        primary,
        ...instance,
      })
      edits.set(page.file, ops)
    }
  }
  return edits
}

export function nextPageNumber(project: SheetProject): number {
  let highest = 1
  for (const page of project.pages)
    for (const sheet of page.model.sheets) {
      const n = Number(
        str(
          list(instanceNode(sheet.node, { project: project.project, path: page.path }), 'page'),
          1,
        ),
      )
      if (Number.isSafeInteger(n)) highest = Math.max(highest, n)
    }
  return highest + 1
}

export function inferredRoot(file: string, model: KicadSchematic): string {
  for (const item of [...model.symbols, ...model.sheets]) {
    for (const project of lists(list(item.node, 'instances') ?? item.node, 'project')) {
      const name = str(project, 1)
      if (basename(name) !== name || !name || name === '.' || name === '..') continue
      if (lists(project, 'path').some((p) => str(p, 1).split('/').length > 2))
        return resolve(dirname(file), name + '.kicad_sch')
    }
  }
  return file
}
