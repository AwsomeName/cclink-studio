/**
 * "Update board from schematic" (ADR 0054, MVP-3): compares KiCad's own netlist of the
 * schematic with the board and plans the changes KiCad's Update PCB would make — add missing
 * footprints from the libraries, update references and values, set every pad's net. Footprints
 * on the board that the schematic no longer has, and changed footprint names, are reported for
 * the user to decide instead of being removed or swapped.
 */
import { parseKicadBoard, boardBounds, type KicadBoard } from './kicad-pcb'
import type { BoardUpdatePlan } from './kicad-pcb-edit'
import type { Point } from './kicad-schematic'
import {
  applyEdits,
  atom,
  deletionRange,
  formatNumber,
  list,
  lists,
  parseSexpr,
  quote,
  str,
  type SList,
  type TextEdit,
} from './sexpr'

export interface NetlistComponent {
  reference: string
  value: string
  footprint: string
  /** Symbol path the footprint links to, e.g. `/2e45…` (sheet tstamps + symbol tstamp). */
  path: string
  sheetName: string
  sheetFile: string
  /** Symbol fields KiCad copies onto the footprint (Datasheet, Description, user fields). */
  fields: Array<{ name: string; value: string }>
}

const NOT_COPIED = new Set(['Reference', 'Value', 'Footprint'])

export interface Netlist {
  components: NetlistComponent[]
  /** `${reference}:${pin}` → net name. */
  pinNets: Map<string, string>
}

/** Reads `kicad-cli sch export netlist` output (KiCad s-expression netlist). */
export function parseNetlist(text: string): Netlist {
  const root = parseSexpr(text)
  const components = lists(list(root, 'components') ?? root, 'comp').map((comp) => {
    const sheetpath = list(comp, 'sheetpath')
    const sheetTstamps = str(list(sheetpath, 'tstamps'), 1, '/')
    const tstamp = str(list(comp, 'tstamps'), 1) || str(list(comp, 'tstamp'), 1)
    const property = (name: string): string =>
      str(
        lists(comp, 'property').find((node) => str(list(node, 'name'), 1) === name),
        2,
      ) ||
      str(
        list(
          lists(comp, 'property').find((node) => str(list(node, 'name'), 1) === name),
          'value',
        ),
        1,
      )
    return {
      reference: str(list(comp, 'ref'), 1),
      value: str(list(comp, 'value'), 1),
      footprint: str(list(comp, 'footprint'), 1),
      path: `${sheetTstamps.endsWith('/') ? sheetTstamps : `${sheetTstamps}/`}${tstamp}`,
      sheetName: str(list(sheetpath, 'names'), 1, '/'),
      sheetFile: property('Sheetfile'),
      fields: lists(list(comp, 'fields') ?? comp, 'field')
        .map((field) => ({ name: str(list(field, 'name'), 1), value: str(field, 2) }))
        .filter((field) => field.name && !NOT_COPIED.has(field.name)),
    }
  })
  const pinNets = new Map<string, string>()
  for (const net of lists(list(root, 'nets') ?? root, 'net')) {
    const name = str(list(net, 'name'), 1)
    for (const node of lists(net, 'node')) {
      pinNets.set(`${str(list(node, 'ref'), 1)}:${str(list(node, 'pin'), 1)}`, name)
    }
  }
  return { components, pinNets }
}

export interface BoardUpdateSummary {
  added: string[]
  updated: string[]
  netChanges: number
  /** Things the user has to decide; nothing is removed or swapped automatically. */
  issues: string[]
}

export interface BoardUpdateResult {
  plan: BoardUpdatePlan
  summary: BoardUpdateSummary
}

/**
 * Builds the plan. `footprintText(libId)` returns a library footprint (`.kicad_mod` text);
 * `schematicFile` is the root sheet's file name, recorded on new footprints like KiCad does.
 */
export async function planBoardUpdate(
  boardText: string,
  netlist: Netlist,
  footprintText: (libId: string) => Promise<string>,
  schematicFile: string,
): Promise<BoardUpdateResult> {
  const board = parseKicadBoard(boardText)
  const plan: BoardUpdatePlan = { add: [], fields: [], padNets: [], links: [] }
  const summary: BoardUpdateSummary = { added: [], updated: [], netChanges: 0, issues: [] }
  const byPath = new Map(board.footprints.filter((fp) => fp.path).map((fp) => [fp.path, fp]))
  const byReference = new Map(board.footprints.map((fp) => [fp.reference, fp]))
  const matched = new Set<string>()
  const netlistPaths = new Set(netlist.components.map((component) => component.path))
  const placement = placementCursor(board)

  for (const component of netlist.components) {
    if (component.reference.startsWith('#')) continue
    const byRef = byReference.get(component.reference)
    // By reference only when that footprint is not linked to another symbol of this schematic
    // and no other symbol took it already.
    const footprint =
      byPath.get(component.path) ??
      (byRef && !matched.has(byRef.uuid) && !(byRef.path && netlistPaths.has(byRef.path))
        ? byRef
        : undefined)
    if (footprint) {
      matched.add(footprint.uuid)
      let changed = false
      if (footprint.path !== component.path) {
        // Found by reference only (unlinked, or linked to an old symbol): link it to this one.
        plan.links!.push({
          uuid: footprint.uuid,
          path: component.path,
          sheetname: component.sheetName || '/',
          sheetfile: component.sheetFile || schematicFile,
        })
        changed = true
      }
      if (footprint.reference !== component.reference) {
        plan.fields.push({ uuid: footprint.uuid, field: 'Reference', value: component.reference })
        changed = true
      }
      if (footprint.value !== component.value) {
        plan.fields.push({ uuid: footprint.uuid, field: 'Value', value: component.value })
        changed = true
      }
      for (const field of component.fields) {
        if ((footprint.properties[field.name] ?? null) !== field.value) {
          plan.fields.push({ uuid: footprint.uuid, field: field.name, value: field.value })
          changed = true
        }
      }
      if (component.footprint && component.footprint !== footprint.libId) {
        summary.issues.push(
          `${component.reference} 的封装在原理图里是 ${component.footprint}，电路板上是 ${footprint.libId}，未自动更换`,
        )
      }
      for (const pad of footprint.pads) {
        if (pad.type === 'np_thru_hole' || !pad.number) continue
        const net = netlist.pinNets.get(`${component.reference}:${pad.number}`) ?? null
        if ((pad.net || null) !== net) {
          plan.padNets.push({ uuid: footprint.uuid, pad: pad.number, net })
          summary.netChanges += 1
          changed = true
        }
      }
      if (changed) summary.updated.push(component.reference)
      continue
    }
    if (!component.footprint) {
      summary.issues.push(
        `${component.reference} 没有指定封装，未加到电路板（在原理图里填写 Footprint 字段）`,
      )
      continue
    }
    let library: string
    try {
      library = await footprintText(component.footprint)
    } catch (error) {
      summary.issues.push(
        `${component.reference}：${error instanceof Error ? error.message : String(error)}`,
      )
      continue
    }
    const at = placement.next(footprintExtent(library))
    plan.add.push(
      footprintForBoard(
        library,
        component,
        at,
        (pin) => netlist.pinNets.get(`${component.reference}:${pin}`),
        schematicFile,
      ),
    )
    summary.added.push(component.reference)
    summary.netChanges += 1
  }
  for (const footprint of board.footprints) {
    if (!matched.has(footprint.uuid) && footprint.path) {
      summary.issues.push(
        `${footprint.reference || footprint.libId} 在原理图里已经没有了，保留在电路板上，可手动删除`,
      )
    }
  }
  return { plan, summary }
}

/** New footprints go in rows below the board outline (or near the page origin without one). */
function placementCursor(board: KicadBoard): { next: (extent: Extent) => Point } {
  const bounds = boardBounds(board)
  const left = bounds ? bounds.minX : 100
  let x = left
  let y = bounds ? bounds.maxY + 10 : 100
  let rowHeight = 0
  const rowWidth = bounds ? Math.max(60, bounds.maxX - bounds.minX) : 120
  return {
    next: (extent) => {
      const width = extent.maxX - extent.minX
      const height = extent.maxY - extent.minY
      if (x + width > left + rowWidth && x > left) {
        x = left
        y += rowHeight + 2
        rowHeight = 0
      }
      // The footprint's origin is wherever its library put it (often pin 1): offset so its
      // whole extent lands in the slot.
      const at = { x: round(x - extent.minX), y: round(y - extent.minY) }
      x += width + 2
      rowHeight = Math.max(rowHeight, height)
      return at
    },
  }
}

function round(value: number): number {
  // Placement grid 0.1 mm.
  return Math.round(value * 10) / 10
}

interface Extent {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/** Extent of a library footprint around its origin: courtyard, pads (with size) and drawings. */
export function footprintExtent(text: string): Extent {
  let minX = 0
  let minY = 0
  let maxX = 0
  let maxY = 0
  const walk = (node: SList): void => {
    for (const child of node.items) {
      if (child.kind !== 'list') continue
      if (child.head === 'pad') {
        const at = list(child, 'at')
        const size = list(child, 'size')
        const x = Number(atom(at, 1)?.value ?? 0)
        const y = Number(atom(at, 2)?.value ?? 0)
        const half =
          Math.max(Number(atom(size, 1)?.value ?? 0), Number(atom(size, 2)?.value ?? 0)) / 2
        minX = Math.min(minX, x - half)
        minY = Math.min(minY, y - half)
        maxX = Math.max(maxX, x + half)
        maxY = Math.max(maxY, y + half)
        continue
      }
      if (child.head === 'property' || child.head === 'fp_text') continue
      if (['at', 'start', 'end', 'center', 'mid', 'xy'].includes(child.head)) {
        const x = Number(atom(child, 1)?.value)
        const y = Number(atom(child, 2)?.value)
        if (Number.isFinite(x) && Number.isFinite(y)) {
          minX = Math.min(minX, x)
          minY = Math.min(minY, y)
          maxX = Math.max(maxX, x)
          maxY = Math.max(maxY, y)
        }
      } else if (child.head !== 'model') walk(child)
    }
  }
  walk(parseSexpr(text))
  // Pads are given by their centre; add their size so neighbours never touch.
  const pad = 0.5
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad }
}

/**
 * A library footprint prepared for the board as KiCad's Update PCB writes it: named
 * `Library:Name`, placed, linked to its symbol, references and values set, pad nets assigned.
 * Returned as a top-level node with children one tab in.
 */
export function footprintForBoard(
  library: string,
  component: NetlistComponent,
  at: Point,
  netOf: (pin: string) => string | undefined,
  schematicFile: string,
): string {
  const root = parseSexpr(library)
  if (root.head !== 'footprint' && root.head !== 'module') throw new Error('不是 KiCad 封装文件')
  const edits: TextEdit[] = []
  const name = atom(root, 1)!
  edits.push({ start: name.start, end: name.end, text: quote(component.footprint) })
  for (const head of ['version', 'generator', 'generator_version']) {
    const node = list(root, head)
    if (node) edits.push(deletionRange(library, node))
  }
  const fieldValues = new Map(component.fields.map((field) => [field.name, field.value]))
  const present = new Set<string>()
  for (const property of lists(root, 'property')) {
    const key = str(property, 1)
    const value = atom(property, 2)
    present.add(key)
    if (!value) continue
    if (key === 'Reference')
      edits.push({ start: value.start, end: value.end, text: quote(component.reference) })
    else if (key === 'Value')
      edits.push({ start: value.start, end: value.end, text: quote(component.value) })
    else if (fieldValues.has(key)) {
      edits.push({ start: value.start, end: value.end, text: quote(fieldValues.get(key)!) })
    }
  }
  // Older library footprints keep reference and value as `(fp_text reference|value "…")`.
  for (const legacy of lists(root, 'fp_text')) {
    const kind = str(legacy, 1)
    const value = atom(legacy, 2)
    if (!value) continue
    if (kind === 'reference')
      edits.push({ start: value.start, end: value.end, text: quote(component.reference) })
    else if (kind === 'value')
      edits.push({ start: value.start, end: value.end, text: quote(component.value) })
  }
  const lastProperty = lists(root, 'property').at(-1)
  const missing = component.fields.filter((field) => !present.has(field.name))
  if (lastProperty && missing.length) {
    edits.push({
      start: lastProperty.end,
      end: lastProperty.end,
      text: missing
        .map(
          (field) =>
            `\n\t(property ${quote(field.name)} ${quote(field.value)}\n\t\t(at 0 0 0)\n\t\t(layer "F.Fab")\n\t\t(hide yes)\n\t\t(uuid ${quote(globalThis.crypto.randomUUID())})\n\t\t(effects\n\t\t\t(font\n\t\t\t\t(size 1.27 1.27)\n\t\t\t\t(thickness 0.15)\n\t\t\t)\n\t\t)\n\t)`,
        )
        .join(''),
    })
  }
  const layer = list(root, 'layer')
  const anchor = layer ?? root.items[1]
  const link = [
    `\n\t(uuid ${quote(globalThis.crypto.randomUUID())})`,
    `\n\t(at ${formatNumber(at.x)} ${formatNumber(at.y)})`,
  ].join('')
  edits.push({ start: anchor.end, end: anchor.end, text: link })
  const attr = list(root, 'attr') ?? lists(root).find((node) => node.head === 'pad')
  const linkInfo = `(path ${quote(component.path)})\n\t(sheetname ${quote(component.sheetName || '/')})\n\t(sheetfile ${quote(component.sheetFile || schematicFile)})\n\t`
  if (attr) edits.push({ start: attr.start, end: attr.start, text: linkInfo })
  for (const pad of lists(root, 'pad')) {
    const net = netOf(str(pad, 1))
    const existing = list(pad, 'net')
    if (existing) edits.push(deletionRange(library, existing))
    if (!net) continue
    const before = list(pad, 'pinfunction') ?? list(pad, 'pintype') ?? list(pad, 'uuid')
    const node = `(net ${quote(net)})`
    if (before) edits.push({ start: before.start, end: before.start, text: `${node}\n\t\t` })
    else {
      const last = pad.items[pad.items.length - 1]
      edits.push({ start: last.end, end: last.end, text: `\n\t\t${node}` })
    }
  }
  return applyEdits(library, edits).trimEnd()
}
