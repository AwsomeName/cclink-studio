/**
 * Edits to a `.kicad_pcb`, applied as minimal text edits like KiCad would write them (ADR 0054,
 * MVP-3): moving, rotating and flipping footprints (pad and text angles are absolute in the
 * file, footprint children are local), footprint fields, deleting items, a rectangular board
 * outline, and the changes "update from schematic" computes (new footprints, values, pad nets).
 */
import { padContact } from './kicad-copper-geometry'
import {
  insidePad,
  placedPads,
  interiorJoints,
  splitCopperNet,
  copperLayers,
  expandViaLayers,
} from './kicad-pcb-connectivity'
import { replacementsOf, type TextChange } from './text-change'
import {
  parseKicadBoard,
  type KicadBoard,
  type PcbFootprint,
  type PcbTrack,
  type RuleAreaKeepout,
} from './kicad-pcb'
import type { Point } from './kicad-schematic'
import {
  applyEdits,
  atom,
  deletionRange,
  flag,
  formatNumber,
  lineIndent,
  list,
  lists,
  parseSexpr,
  quote,
  str,
  type SList,
  type SNode,
  type TextEdit,
} from './sexpr'

export interface BoardUpdatePlan {
  /** Footprint nodes ready to insert (depth-0 text, children one tab in). */
  add: string[]
  fields: Array<{ uuid: string; field: string; value: string }>
  /** Pad nets to set; `net: null` clears the pad's net. */
  padNets: Array<{ uuid: string; pad: string; net: string | null }>
  /**
   * Footprints matched to their symbol by reference only: link them to the symbol (`path`,
   * `sheetname`, `sheetfile`) as KiCad's Update PCB does, so later updates follow the symbol.
   */
  links?: Array<{ uuid: string; path: string; sheetname: string; sheetfile: string }>
}

export interface CopperChanges {
  tracks: Array<{ uuid: string; points: Point[] }>
  vias: Array<{ uuid: string; at: Point }>
}

export type BoardRouteOp = {
  op: 'add_route'
  net: string
  width: number
  /** Connected runs of track, each on one copper layer. */
  runs: Array<{ layer: string; points: Point[] }>
  vias: Array<{ at: Point; size: number; drill: number }>
}

export type BoardEditOp =
  | ({ op: 'reshape_copper' } & CopperChanges)
  /**
   * Moves footprints. Tracks ending on their pads follow (stretched, or moved whole when both
   * ends are on moving pads) and vias inside those pads move along; `detach` moves only the
   * footprints, as KiCad's plain move.
   */
  | { op: 'move_footprint'; uuids: string[]; dx: number; dy: number; detach?: boolean }
  | { op: 'rotate_footprint'; uuid: string; degrees?: number }
  | { op: 'flip_footprint'; uuid: string }
  | { op: 'set_footprint_field'; uuid: string; field: string; value: string }
  | { op: 'delete_board_items'; uuids: string[] }
  | { op: 'add_board_outline'; x: number; y: number; width: number; height: number }
  | { op: 'update_board'; plan: BoardUpdatePlan }
  | BoardRouteOp
  | { op: 'add_routes'; routes: BoardRouteOp[] }
  | {
      op: 'add_zone'
      /** Copper zones: the zone's net. Ignored for rule areas. */
      net: string
      layer: string
      outline: Point[]
      clearance?: number
      minThickness?: number
      /** A rule area (KiCad keepout) instead of copper: what may not be placed inside. */
      keepout?: RuleAreaKeepout
      /** Rule areas may cover several copper layers (default: `layer`). */
      layers?: string[]
    }
  /** A shape drawn on a board layer (Edge.Cuts by default): KiCad gr_rect/gr_circle/gr_poly/gr_arc. */
  | {
      op: 'add_board_shape'
      shape: 'rect' | 'circle' | 'polygon' | 'arc'
      /** rect: two corners · circle: centre, a point on it · polygon: vertices · arc: start, mid, end */
      points: Point[]
      layer?: string
      width?: number
    }
  /** New geometry for a zone outline or a board shape (vertex editing). */
  | { op: 'set_shape_points'; uuid: string; points: Point[] }
  /** Zone nodes as KiCad filled them (kicad-cli --refill-zones), matched by uuid. */
  | { op: 'set_zone_fills'; zones: Array<{ uuid: string; text: string }> }

export class BoardEditError extends Error {}

const newUuid = (): string => globalThis.crypto.randomUUID()

/**
 * Applies the operations one after another. `parse` reads the board before each one; a
 * document owner passes its `IncrementalBoardParser` so large boards are not read in full.
 */
export function applyBoardEdits(
  text: string,
  ops: BoardEditOp[],
  parse: (text: string) => KicadBoard = parseKicadBoard,
): string {
  return applyBoardEditsWithChange(text, ops, parse).text
}

/** As `applyBoardEdits`, also giving the pieces each operation replaced (`TextChange`). */
export function applyBoardEditsWithChange(
  text: string,
  ops: BoardEditOp[],
  parse: (text: string) => KicadBoard = parseKicadBoard,
): { text: string; change: TextChange } {
  let current = text
  const change: TextChange = []
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]
    const board = parse(current)
    // PNS submits pad movement and the final paths together. Write and check
    // them against the same original geometry, including the original UUIDs.
    const next = ops[i + 1]
    const follow =
      op.op === 'move_footprint' && !op.detach && next?.op === 'reshape_copper' ? next : undefined
    if (follow) i++
    const edits = boardEditsFor(current, board, op, follow)
    change.push(replacementsOf(current, edits))
    current = applyEdits(current, edits)
  }
  return { text: current, change }
}

export function boardItemLocked(board: KicadBoard, item: { node: SList; uuid: string }) {
  return flag(item.node, 'locked') || copperGroupMembership(board).locked(item.uuid)
}

function requireUnlocked<T extends { node: SList; uuid: string }>(board: KicadBoard, item: T): T {
  if (boardItemLocked(board, item)) throw new BoardEditError('对象或所在组已锁定：' + item.uuid)
  return item
}

function requireFootprint(board: KicadBoard, uuid: string): PcbFootprint {
  const footprint = board.footprints.find((candidate) => candidate.uuid === uuid)
  if (!footprint) throw new BoardEditError(`找不到封装 ${uuid}`)
  return footprint
}

function boardEditsFor(
  text: string,
  board: KicadBoard,
  op: BoardEditOp,
  follow?: CopperChanges,
): TextEdit[] {
  switch (op.op) {
    case 'reshape_copper':
      return reshapeCopper(text, board, op)
    case 'move_footprint': {
      const uuids = [...new Set(op.uuids)]
      const edits = uuids.flatMap((uuid) => {
        const footprint = requireFootprint(board, uuid)
        requireUnlocked(board, footprint)
        return setAt(text, list(footprint.node, 'at')!, {
          x: footprint.at.x + op.dx,
          y: footprint.at.y + op.dy,
        })
      })
      if (op.detach) return edits
      const plan = planFootprintMove(board, uuids, op.dx, op.dy)
      const tracks = [...(follow?.tracks ?? [])]
      const vias = [...(follow?.vias ?? [])]
      const arcs = []
      for (const change of plan.tracks) {
        if (tracks.some((t) => t.uuid === change.uuid)) continue
        if (!change.mid) {
          tracks.push({ uuid: change.uuid, points: [change.start, ...change.joints, change.end] })
          continue
        }
        const track = board.tracks.find((candidate) => candidate.uuid === change.uuid)!
        requireUnlocked(board, track)
        edits.push(...setXY(list(track.node, 'start'), change.start))
        edits.push(...setXY(list(track.node, 'end'), change.end))
        edits.push(...setXY(list(track.node, 'mid'), change.mid))
        arcs.push({ uuid: change.uuid, points: [change.start, change.end], mid: change.mid })
      }
      for (const uuid of plan.vias) {
        if (vias.some((v) => v.uuid === uuid)) continue
        const via = board.vias.find((candidate) => candidate.uuid === uuid)!
        vias.push({ uuid, at: { x: via.at.x + op.dx, y: via.at.y + op.dy } })
      }
      edits.push(...reshapeCopper(text, board, { tracks, vias }, op, arcs))
      return edits
    }
    case 'rotate_footprint':
      return rotateFootprint(
        text,
        requireUnlocked(board, requireFootprint(board, op.uuid)),
        op.degrees ?? 90,
      )
    case 'flip_footprint':
      return flipFootprint(text, requireUnlocked(board, requireFootprint(board, op.uuid)))
    case 'set_footprint_field':
      return setFootprintField(text, requireFootprint(board, op.uuid), op.field, op.value)
    case 'delete_board_items':
      return deleteItems(text, board, op.uuids)
    case 'add_board_outline':
      return addOutline(text, board, op)
    case 'update_board':
      return updateBoard(text, board, op.plan)
    case 'add_routes': {
      const nets = netWriter(board),
        at = topLevelInsertion(text, board)
      const insert = op.routes.map((route) => routeInsertion(board, route, nets)).join('')
      return [{ start: at, end: at, text: insert }, ...nets.declarations(text)]
    }
    case 'add_route':
      return addRoute(text, board, op)
    case 'add_zone':
      return addZone(text, board, op)
    case 'set_zone_fills':
      return setZoneFills(text, board, op.zones)
    case 'add_board_shape':
      return addBoardShape(text, board, op)
    case 'set_shape_points':
      return setShapePoints(text, board, op.uuid, op.points)
  }
}

// ---------- placement ----------

function setXY(node: SList | undefined, point: Point): TextEdit[] {
  const x = atom(node, 1)
  const y = atom(node, 2)
  if (!x || !y) throw new BoardEditError('走线结构异常')
  return [
    { start: x.start, end: x.end, text: copperCoordinate(point.x) },
    { start: y.start, end: y.end, text: copperCoordinate(point.y) },
  ]
}

export interface FootprintMovePlan {
  /** Tracks that follow: their new end points (and arc middle). */
  tracks: Array<{ uuid: string; start: Point; end: Point; mid?: Point; joints: Point[] }>
  /** Vias inside the moving pads (via-in-pad). */
  vias: string[]
}

/**
 * What follows when footprints move by (dx, dy): track ends lying on one of their pads (on the
 * track's layer) move with it; vias inside such pads too.
 */
export function planFootprintMove(
  board: KicadBoard,
  uuids: string[],
  dx: number,
  dy: number,
): FootprintMovePlan {
  if (!dx && !dy) return { tracks: [], vias: [] }
  return prepareFootprintMove(board, uuids)(dx, dy)
}

function byNet<T>(items: T[], netOf: (item: T) => string) {
  const result = new Map<string, T[]>()
  for (const item of items) {
    const net = netOf(item)
    // Unassigned copper has no common electrical identity.
    if (!net) continue
    const group = result.get(net)
    if (group) group.push(item)
    else result.set(net, [item])
  }
  return result
}

/** Compute the stationary contacts once per selection and board revision.
 * Pointer movement only translates the endpoints carried by the selection. */
export function prepareFootprintMove(board: KicadBoard, uuids: string[]) {
  const moving = new Set(uuids)
  const allPads = placedPads(board).filter((p) => p.pad.type !== 'np_thru_hole')
  const pads = allPads.filter((placed) => moving.has(placed.footprint.uuid))
  const movingPads = byNet(pads, (p) => p.pad.net)
  const padNets = byNet(allPads, (p) => p.pad.net)
  const tracks = byNet(board.tracks, (t) => t.net)
  const viaNets = byNet(board.vias, (v) => v.net)
  const copper = copperLayers(board)
  // A via touching a moving pad carries endpoints on every layer it spans,
  // even if only its annulus reaches the pad (Jetson C276).
  // Resolve that here so ordinary moves and PNS use the same fanout.
  const vias = board.vias.filter((v) =>
    movingPads
      .get(v.net)
      ?.some(
        (p) =>
          insidePad(p, v.at, v.size / 2) &&
          expandViaLayers(v.layers, copper).some((layer) => p.layers.includes(layer)),
      ),
  )
  const viaIds = vias.map((v) => v.uuid)
  const follows = (point: Point, track: PcbTrack) =>
    movingPads.get(track.net)?.some(
      (p) =>
        p.layers.includes(track.layer) &&
        insidePad(p, point, track.width / 2, !!track.mid) &&
        // A wide trace touching a nearby pad may still terminate at the
        // centre of a stationary pad. Stretch from that fixed endpoint.
        (insidePad(p, point) ||
          !padNets
            .get(track.net)
            ?.some(
              (fixed) =>
                !moving.has(fixed.footprint.uuid) &&
                fixed.pad.net === track.net &&
                fixed.layers.includes(track.layer) &&
                Math.hypot(point.x - fixed.center.x, point.y - fixed.center.y) < 1e-6,
            )),
    ) ||
    vias.some(
      (v) =>
        v.net === track.net &&
        padContact(
          { kind: 'circle', center: v.at, radius: v.size / 2 },
          Math.max(0, Math.hypot(point.x - v.at.x, point.y - v.at.y) - v.size / 2),
          track.width / 2,
          !!track.mid,
        ) &&
        expandViaLayers(v.layers, copper).includes(track.layer),
    )
  // A point travelling with the pad must not leave a fixed kink behind.
  const carried = new Set([...pads.map((p) => p.center), ...vias.map((v) => v.at)])
  const attached: PcbTrack[] = []
  for (const track of board.tracks) {
    const startMoves = follows(track.start, track),
      endMoves = follows(track.end, track)
    if (startMoves) carried.add(track.start)
    if (endMoves) carried.add(track.end)
    if (startMoves || endMoves) attached.push(track)
  }
  const translating = new Set(attached.filter((t) => carried.has(t.start) && carried.has(t.end)))
  // A net carried in its entirety cannot have stationary joints. In
  // particular do not build a quadratic graph for a dense moving fanout.
  const rigid = new Set<string>()
  for (const [net, group] of tracks) {
    if (
      group.every((t) => translating.has(t)) &&
      (padNets.get(net) ?? []).every((p) => carried.has(p.center)) &&
      (viaNets.get(net) ?? []).every((v) => carried.has(v.at))
    )
      rigid.add(net)
  }
  const jointsOf = (track: PcbTrack, pin?: (other: PcbTrack) => void) =>
    interiorJoints(
      { layers: board.layers, tracks: tracks.get(track.net)!, vias: viaNets.get(track.net) ?? [] },
      track,
      padNets.get(track.net) ?? [],
      carried,
      translating,
      pin,
    )
  // Only visit crossings reachable from a fixed joint. Each pinned span
  // discovers its neighbours and retains the crossing positions in one scan.
  const pinned = new Set<PcbTrack>()
  const prepared = new Map<PcbTrack, Point[]>()
  for (const track of attached) {
    const joints = rigid.has(track.net) ? [] : jointsOf(track)
    prepared.set(track, joints)
    if (joints.length && translating.has(track)) pinned.add(track)
  }
  for (const track of pinned)
    prepared.set(
      track,
      jointsOf(track, (other) => {
        if (!other.mid) pinned.add(other)
      }),
    )
  const paths = Array.from(prepared, ([track, joints]) => ({ track, joints }))
  return (dx: number, dy: number): FootprintMovePlan => {
    const shift = (point: Point): Point => ({
      x: Math.round((point.x + dx) * 1e6) / 1e6,
      y: Math.round((point.y + dy) * 1e6) / 1e6,
    })
    return {
      vias: viaIds,
      tracks: paths.map(({ track, joints }) => {
        const startMoves = carried.has(track.start),
          endMoves = carried.has(track.end)
        const mid = track.mid
        return {
          uuid: track.uuid,
          joints,
          start: startMoves ? shift(track.start) : track.start,
          end: endMoves ? shift(track.end) : track.end,
          ...(mid
            ? {
                mid:
                  startMoves && endMoves
                    ? shift(mid)
                    : {
                        x: Math.round((mid.x + dx / 2) * 1e6) / 1e6,
                        y: Math.round((mid.y + dy / 2) * 1e6) / 1e6,
                      },
              }
            : {}),
        }
      }),
    }
  }
}

/** Footprint orientation as KiCad writes it: (-180, 180]. */
function normalizeFootprintAngle(angle: number): number {
  let value = ((angle % 360) + 360) % 360
  if (value > 180) value -= 360
  return Math.round(value * 1000) / 1000
}

/** Pad and text orientation: [0, 360). */
function normalizeAngle(angle: number): number {
  return Math.round((((angle % 360) + 360) % 360) * 1000) / 1000
}

function setAt(text: string, at: SList, point: Point, angle?: number): TextEdit[] {
  const edits: TextEdit[] = []
  const x = atom(at, 1)
  const y = atom(at, 2)
  if (x) edits.push({ start: x.start, end: x.end, text: copperCoordinate(point.x) })
  if (y) edits.push({ start: y.start, end: y.end, text: copperCoordinate(point.y) })
  if (angle !== undefined) edits.push(...setAngle(at, angle))
  return edits
}

/** Replaces or appends the third value of an `(at x y [angle])`; 0 is written as omitted. */
function setAngle(at: SList, angle: number): TextEdit[] {
  const current = atom(at, 3)
  if (current) return [{ start: current.start, end: current.end, text: formatNumber(angle) }]
  if (angle === 0) return []
  const y = atom(at, 2)!
  return [{ start: y.end, end: y.end, text: ` ${formatNumber(angle)}` }]
}

/** Pads and footprint texts store absolute angles: they turn with the footprint. */
function angledChildren(footprint: PcbFootprint): SList[] {
  return lists(footprint.node).filter(
    (child) => child.head === 'pad' || child.head === 'property' || child.head === 'fp_text',
  )
}

function rotateFootprint(text: string, footprint: PcbFootprint, degrees: number): TextEdit[] {
  const at = list(footprint.node, 'at')!
  const edits = setAngle(at, normalizeFootprintAngle(footprint.angle + degrees))
  for (const child of angledChildren(footprint)) {
    const childAt = list(child, 'at')
    if (!childAt) continue
    const angle = Number(atom(childAt, 3)?.value ?? 0)
    edits.push(...setAngle(childAt, normalizeAngle(angle + degrees)))
  }
  return edits
}

const FLIP_LAYER = (name: string): string =>
  name.startsWith('F.') ? `B.${name.slice(2)}` : name.startsWith('B.') ? `F.${name.slice(2)}` : name

/**
 * KiCad's top/bottom flip (FOOTPRINT::Flip): the footprint keeps its position, its orientation
 * is negated, local Y coordinates and absolute child angles are negated, F./B. layers swap and
 * texts become mirrored.
 */
function flipFootprint(text: string, footprint: PcbFootprint): TextEdit[] {
  const edits: TextEdit[] = []
  const at = list(footprint.node, 'at')!
  edits.push(...setAngle(at, normalizeFootprintAngle(-footprint.angle)))
  const negate = (value: string | undefined): string => formatNumber(-Number(value ?? 0))
  const walk = (node: SList, inText: boolean): void => {
    for (const child of node.items) {
      if (child.kind !== 'list') continue
      if (child === at) continue
      switch (child.head) {
        case 'chamfer':
          for (const corner of child.items.slice(1)) {
            if (corner.kind !== 'atom') continue
            const value = corner.value.replace(/^(top|bottom)_/, (_, side) =>
              side === 'top' ? 'bottom_' : 'top_',
            )
            if (value !== corner.value)
              edits.push({ start: corner.start, end: corner.end, text: value })
          }
          continue
        case 'at': {
          const y = atom(child, 2)
          if (y) edits.push({ start: y.start, end: y.end, text: negate(y.value) })
          const angle = atom(child, 3)
          if (angle)
            edits.push({
              start: angle.start,
              end: angle.end,
              text: formatNumber(normalizeAngle(-Number(angle.value))),
            })
          continue
        }
        case 'start':
        case 'end':
        case 'center':
        case 'mid':
        case 'rect_delta':
        case 'xy': {
          const y = atom(child, 2)
          if (y) edits.push({ start: y.start, end: y.end, text: negate(y.value) })
          continue
        }
        case 'layer':
        case 'layers':
          for (const item of child.items.slice(1)) {
            if (item.kind === 'atom' && item.value !== FLIP_LAYER(item.value)) {
              edits.push({ start: item.start, end: item.end, text: quote(FLIP_LAYER(item.value)) })
            }
          }
          continue
        case 'model':
          continue
        case 'effects':
          if (inText) edits.push(...toggleMirror(text, child))
          continue
        default:
          walk(child, inText || child.head === 'property' || child.head === 'fp_text')
      }
    }
  }
  walk(footprint.node, false)
  return edits
}

function toggleMirror(text: string, effects: SList): TextEdit[] {
  const justify = list(effects, 'justify')
  if (!justify) {
    const last = effects.items[effects.items.length - 1]
    return [
      { start: last.end, end: last.end, text: `\n${lineIndent(text, last.start)}(justify mirror)` },
    ]
  }
  const mirror = justify.items.find((item) => item.kind === 'atom' && item.value === 'mirror')
  if (mirror) {
    if (justify.items.length === 2) return [deletionRange(text, justify)]
    let start = mirror.start
    while (start > 0 && text[start - 1] === ' ') start -= 1
    return [{ start, end: mirror.end, text: '' }]
  }
  const last = justify.items[justify.items.length - 1]
  return [{ start: last.end, end: last.end, text: ' mirror' }]
}

// ---------- fields, delete, outline ----------

function setFootprintField(
  text: string,
  footprint: PcbFootprint,
  field: string,
  value: string,
): TextEdit[] {
  if (value.length > 4096 || /[\n\r]/.test(value)) throw new BoardEditError('字段内容不合法')
  const property = lists(footprint.node, 'property').find((node) => atom(node, 1)?.value === field)
  const legacyKind = field === 'Reference' ? 'reference' : field === 'Value' ? 'value' : ''
  const legacy = legacyKind
    ? lists(footprint.node, 'fp_text').find((node) => atom(node, 1)?.value === legacyKind)
    : undefined
  const target = property ?? legacy
  const valueAtom = atom(target, 2)
  if (valueAtom) return [{ start: valueAtom.start, end: valueAtom.end, text: quote(value) }]
  if (legacyKind || !/^[^\n"]{1,64}$/.test(field)) {
    throw new BoardEditError(`封装 ${footprint.reference} 没有字段 ${field}`)
  }
  // Symbol fields KiCad copies onto footprints become hidden Fab-layer properties.
  const last = lists(footprint.node, 'property').at(-1) ?? list(footprint.node, 'at')!
  const indent = lineIndent(text, last.start)
  const node = [
    `(property ${quote(field)} ${quote(value)}`,
    `\t(at 0 0 ${formatNumber(footprint.angle)})`,
    `\t(layer ${quote(footprint.layer === 'B.Cu' ? 'B.Fab' : 'F.Fab')})`,
    '\t(hide yes)',
    `\t(uuid ${quote(newUuid())})`,
    '\t(effects\n\t\t(font\n\t\t\t(size 1.27 1.27)\n\t\t\t(thickness 0.15)\n\t\t)\n\t)',
    ')',
  ]
    .map((line, index) =>
      index === 0
        ? line
        : line
            .split('\n')
            .map((part) => indent + part)
            .join('\n'),
    )
    .join('\n')
  return [{ start: last.end, end: last.end, text: `\n${indent}${node}` }]
}

function deleteItems(text: string, board: KicadBoard, uuids: string[]): TextEdit[] {
  const nodes = new Map<string, SList>()
  for (const item of [
    ...board.footprints,
    ...board.tracks,
    ...board.vias,
    ...board.zones,
    ...board.graphics,
  ]) {
    if (item.uuid) nodes.set(item.uuid, item.node)
  }
  const removed = new Set(uuids)
  const edits = [...removed].map((uuid) => {
    const node = nodes.get(uuid)
    if (!node) throw new BoardEditError(`找不到要删除的对象 ${uuid}`)
    requireUnlocked(board, { uuid, node })
    return deletionRange(text, node)
  })
  // Keep the project free of dangling member references, also in parent
  // groups whose last subgroup is being removed.
  const { parentOf } = copperGroupMembership(board)
  const removedIds = new Set([...removed].map(groupKey))
  const remaining = new Map<SList, number>()
  // Set iteration also visits a newly emptied group, pruning its parent.
  for (const uuid of removedIds) {
    const group = parentOf(uuid)
    if (!group) continue
    const count = (remaining.get(group) ?? list(group, 'members')!.items.length - 1) - 1
    remaining.set(group, count)
    if (!count) removedIds.add(groupKey(str(list(group, 'uuid') ?? list(group, 'id'), 1)))
  }
  for (const [group, count] of remaining) {
    if (!count) edits.push(deletionRange(text, group))
    else
      for (const id of list(group, 'members')!.items.slice(1)) {
        if (id.kind === 'atom' && removedIds.has(groupKey(id.value)))
          edits.push({ start: id.start, end: id.end, text: '' })
      }
  }
  return edits
}

/** Where top-level items go: before `(embedded_fonts`, or before the closing paren. */
function topLevelInsertion(text: string, board: KicadBoard): number {
  const anchor = list(board.root, 'embedded_fonts')
  const target = anchor ? anchor.start : board.root.end - 1
  let at = target
  while (at > 0 && text[at - 1] !== '\n') at -= 1
  // Only whitespace before the anchor on its line: insert whole lines there. Otherwise (a file
  // not written line by line) the anchor shares its line with other items.
  return text.slice(at, target).trim() === '' ? at : target
}

const indentBlock = (node: string, indent: string): string =>
  node
    .split('\n')
    .map((line) => indent + line)
    .join('\n')

function addOutline(
  text: string,
  board: KicadBoard,
  op: { x: number; y: number; width: number; height: number },
): TextEdit[] {
  if (!(op.width > 0 && op.height > 0) || op.width > 2000 || op.height > 2000) {
    throw new BoardEditError('板框尺寸应在 0–2000 mm 之间')
  }
  const corners = [
    { x: op.x, y: op.y },
    { x: op.x + op.width, y: op.y },
    { x: op.x + op.width, y: op.y + op.height },
    { x: op.x, y: op.y + op.height },
  ]
  const lines = corners.map((start, index) => {
    const end = corners[(index + 1) % 4]
    return [
      '(gr_line',
      `\t(start ${formatNumber(start.x)} ${formatNumber(start.y)})`,
      `\t(end ${formatNumber(end.x)} ${formatNumber(end.y)})`,
      '\t(stroke\n\t\t(width 0.05)\n\t\t(type default)\n\t)',
      '\t(layer "Edge.Cuts")',
      `\t(uuid ${quote(newUuid())})`,
      ')',
    ].join('\n')
  })
  const at = topLevelInsertion(text, board)
  return [
    { start: at, end: at, text: lines.map((line) => `${indentBlock(line, '\t')}\n`).join('') },
  ]
}

// ---------- update from schematic ----------

function updateBoard(text: string, board: KicadBoard, plan: BoardUpdatePlan): TextEdit[] {
  const nets = netWriter(board)
  const edits: TextEdit[] = []
  for (const field of plan.fields) {
    edits.push(
      ...setFootprintField(text, requireFootprint(board, field.uuid), field.field, field.value),
    )
  }
  for (const change of plan.padNets) {
    const footprint = requireFootprint(board, change.uuid)
    for (const pad of footprint.pads.filter((candidate) => candidate.number === change.pad)) {
      const net = list(pad.node, 'net')
      if (change.net === null) {
        if (net) edits.push(deletionRange(text, net))
        continue
      }
      const node = nets.pad(change.net)
      if (net) {
        edits.push({ start: net.start, end: net.end, text: node })
      } else {
        const anchor: SNode =
          list(pad.node, 'pintype') ??
          list(pad.node, 'uuid') ??
          pad.node.items[pad.node.items.length - 1]
        edits.push({
          start: anchor.start,
          end: anchor.start,
          text: `${node}\n${lineIndent(text, anchor.start)}`,
        })
      }
    }
  }
  for (const link of plan.links ?? []) {
    const footprint = requireFootprint(board, link.uuid)
    const values: Array<[string, string]> = [
      ['path', link.path],
      ['sheetname', link.sheetname],
      ['sheetfile', link.sheetfile],
    ]
    const missing: string[] = []
    for (const [head, value] of values) {
      const node = list(footprint.node, head)
      const current = atom(node, 1)
      if (current) edits.push({ start: current.start, end: current.end, text: quote(value) })
      else missing.push(`(${head} ${quote(value)})`)
    }
    if (missing.length) {
      // KiCad writes the link right before `(attr …)` (or the first pad).
      const anchor =
        list(footprint.node, 'attr') ??
        lists(footprint.node).find((node) => node.head === 'pad') ??
        footprint.node.items[footprint.node.items.length - 1]
      const indent = lineIndent(text, anchor.start)
      edits.push({
        start: anchor.start,
        end: anchor.start,
        text: missing.map((node) => `${node}\n${indent}`).join(''),
      })
    }
  }
  if (plan.add.length) {
    const at = topLevelInsertion(text, board)
    edits.push({
      start: at,
      end: at,
      text: plan.add.map((node) => `${indentBlock(renumberPadNets(node, nets), '\t')}\n`).join(''),
    })
  }
  edits.push(...nets.declarations(text))
  return edits
}

/** A blank two-layer KiCad 10 board (A4), with KiCad's default layer table and setup. */
export function blankBoard(): string {
  const layer = (ordinal: number, name: string, type: string, label?: string): string =>
    `\t\t(${ordinal} ${quote(name)} ${type}${label ? ` ${quote(label)}` : ''})`
  return [
    '(kicad_pcb',
    '\t(version 20260206)',
    '\t(generator "pcbnew")',
    '\t(generator_version "10.0")',
    '\t(general',
    '\t\t(thickness 1.6)',
    '\t\t(legacy_teardrops no)',
    '\t)',
    '\t(paper "A4")',
    '\t(layers',
    layer(0, 'F.Cu', 'signal'),
    layer(2, 'B.Cu', 'signal'),
    layer(9, 'F.Adhes', 'user', 'F.Adhesive'),
    layer(11, 'B.Adhes', 'user', 'B.Adhesive'),
    layer(13, 'F.Paste', 'user'),
    layer(15, 'B.Paste', 'user'),
    layer(5, 'F.SilkS', 'user', 'F.Silkscreen'),
    layer(7, 'B.SilkS', 'user', 'B.Silkscreen'),
    layer(1, 'F.Mask', 'user'),
    layer(3, 'B.Mask', 'user'),
    layer(17, 'Dwgs.User', 'user', 'User.Drawings'),
    layer(19, 'Cmts.User', 'user', 'User.Comments'),
    layer(21, 'Eco1.User', 'user', 'User.Eco1'),
    layer(23, 'Eco2.User', 'user', 'User.Eco2'),
    layer(25, 'Edge.Cuts', 'user'),
    layer(27, 'Margin', 'user'),
    layer(31, 'F.CrtYd', 'user', 'F.Courtyard'),
    layer(29, 'B.CrtYd', 'user', 'B.Courtyard'),
    layer(35, 'F.Fab', 'user'),
    layer(33, 'B.Fab', 'user'),
    '\t)',
    '\t(setup',
    '\t\t(pad_to_mask_clearance 0)',
    '\t\t(allow_soldermask_bridges_in_footprints no)',
    '\t\t(tenting front back)',
    '\t)',
    '\t(embedded_fonts no)',
    ')',
    '',
  ].join('\n')
}

// ---------- routing and zones ----------

/**
 * Writes nets the way this board's file does: KiCad 10 by name (`(net "GND")`), or the older
 * numbered table (`(net 3 "GND")` declared at the top, pads `(net 3 "GND")`, tracks and vias
 * `(net 3)`, zones `(net 3)` + `(net_name "GND")`). New names get the next free number and a
 * declaration after the last one, so the file keeps its format.
 */
export interface NetWriter {
  pad(name: string): string
  item(name: string): string
  zone(name: string): string[]
  /** Table entries for names first used by this edit (none for KiCad 10 boards). */
  declarations(text: string): TextEdit[]
}

export function netWriter(board: KicadBoard): NetWriter {
  if (board.namedNets) {
    return {
      pad: (name) => `(net ${quote(name)})`,
      item: (name) => `(net ${quote(name)})`,
      zone: (name) => [`(net ${quote(name)})`],
      declarations: () => [],
    }
  }
  const declared = lists(board.root, 'net')
  const numbers = new Map<string, number>()
  let next = 0
  for (const node of declared) {
    const number = Number(atom(node, 1)?.value)
    if (!Number.isFinite(number)) continue
    numbers.set(atom(node, 2)?.value ?? '', number)
    next = Math.max(next, number + 1)
  }
  const added: Array<[string, number]> = []
  const numberOf = (name: string): number => {
    let number = numbers.get(name)
    if (number === undefined) {
      number = next++
      numbers.set(name, number)
      added.push([name, number])
    }
    return number
  }
  return {
    pad: (name) => `(net ${numberOf(name)} ${quote(name)})`,
    item: (name) => `(net ${numberOf(name)})`,
    zone: (name) => [`(net ${numberOf(name)})`, `(net_name ${quote(name)})`],
    declarations: (text) => {
      if (!added.length) return []
      const last = declared.at(-1)
      const anchor = last ?? list(board.root, 'layers') ?? board.root.items[0]
      const indent = last ? lineIndent(text, last.start) : '\t'
      return [
        {
          start: anchor.end,
          end: anchor.end,
          text: added.map(([name, number]) => `\n${indent}(net ${number} ${quote(name)})`).join(''),
        },
      ]
    },
  }
}

/** `(net "name")` nodes in text Studio wrote (library footprints) rewritten for `nets`. */
function renumberPadNets(node: string, nets: NetWriter): string {
  return node.replace(/\(net ("(?:[^"\\]|\\.)*")\)/g, (_match, quoted: string) =>
    nets.pad(JSON.parse(quoted) as string),
  )
}

/** KiCad groups can themselves be members of a locked group. */
const groupCache = new WeakMap<KicadBoard, ReturnType<typeof indexCopperGroups>>()
export function copperGroupMembership(board: KicadBoard) {
  let membership = groupCache.get(board)
  if (!membership) {
    membership = indexCopperGroups(board)
    groupCache.set(board, membership)
  }
  return membership
}

// KiCad resolves UUIDs by value. Keep the original spelling in untouched text.
const groupKey = (id: string) => id.toLowerCase()

function indexCopperGroups(board: KicadBoard) {
  const parents = new Map<string, SList>()
  for (const group of lists(board.root, 'group')) {
    const members = list(group, 'members')
    for (const id of members?.items.slice(1) ?? [])
      if (id.kind === 'atom') parents.set(groupKey(id.value), group)
  }
  const parentOf = (id: string) => parents.get(groupKey(id))
  return {
    parentOf,
    locked(uuid: string) {
      const seen = new Set<SList>()
      for (
        let group = parentOf(uuid);
        group;
        group = parentOf(str(list(group, 'uuid') ?? list(group, 'id'), 1))
      ) {
        if (flag(group, 'locked') || seen.has(group)) return true
        seen.add(group)
      }
      return false
    },
  }
}

/** Retain each original UUID and all its width, layer, net and other fields.
 * New segments copy their source syntax, including legacy numeric net IDs. */
function reshapeCopper(
  text: string,
  board: KicadBoard,
  changes: CopperChanges,
  move?: Extract<BoardEditOp, { op: 'move_footprint' }>,
  arcs: Array<{ uuid: string; points: Point[]; mid: Point }> = [],
): TextEdit[] {
  const edits: TextEdit[] = []
  const extra: string[] = []
  const groups = copperGroupMembership(board)
  const newMembers = new Map<SList, string[]>()
  const checked = new Set<string>()
  const check = (uuid: string, node: SList | undefined) => {
    if (!node || checked.has(uuid)) throw new BoardEditError('铜线或过孔已变化：' + uuid)
    requireUnlocked(board, { uuid, node })
    checked.add(uuid)
  }
  for (const { uuid, points } of changes.tracks) {
    const track = board.tracks.find((t) => t.uuid === uuid)
    check(uuid, track?.node)
    if (!track || track.kind !== 'segment' || points.length < 2)
      throw new BoardEditError('只能推挤直线段')
    const node = track.node
    const identifier = atom(list(node, 'uuid') ?? list(node, 'tstamp'), 1)
    if (!identifier) throw new BoardEditError('走线缺少标识')
    const original = text.slice(node.start, node.end)
    for (let i = 1; i < points.length; i++) {
      const part = [
        ...setAt(text, list(node, 'start')!, points[i - 1]),
        ...setAt(text, list(node, 'end')!, points[i]),
      ]
      if (i === 1) edits.push(...part.filter((e) => text.slice(e.start, e.end) !== e.text))
      else {
        const id = quote(newUuid())
        const group = groups.parentOf(uuid)
        if (group) {
          const members = newMembers.get(group) ?? []
          members.push(id)
          newMembers.set(group, members)
        }
        part.push({ start: identifier.start, end: identifier.end, text: id })
        extra.push(
          applyEdits(
            original,
            part.map((e) => ({ ...e, start: e.start - node.start, end: e.end - node.start })),
          ),
        )
      }
    }
  }
  for (const { uuid, at } of changes.vias) {
    const via = board.vias.find((v) => v.uuid === uuid)
    check(uuid, via?.node)
    edits.push(...setAt(text, list(via!.node, 'at')!, at))
  }
  const split = splitCopperNet(
    board,
    { tracks: [...changes.tracks, ...arcs], vias: changes.vias },
    move,
  )
  if (split) throw new BoardEditError('会断开网络 ' + split + ' 的已有连接，请调整位置')
  for (const [group, ids] of newMembers) {
    const at = list(group, 'members')!.end - 1
    edits.push({ start: at, end: at, text: ' ' + ids.join(' ') })
  }
  if (extra.length) {
    const at = topLevelInsertion(text, board)
    edits.push({ start: at, end: at, text: extra.map((n) => '\t' + n + '\n').join('') })
  }
  return edits
}

function requireCopper(board: KicadBoard, layer: string): void {
  const copper = board.layers.filter((item) => item.name.endsWith('.Cu')).map((item) => item.name)
  if (!(copper.length ? copper : ['F.Cu', 'B.Cu']).includes(layer)) {
    throw new BoardEditError(`电路板没有铜层 ${layer}`)
  }
}

// KiCad stores board coordinates in integer nanometres.
const copperCoordinate = (mm: number) => String(Math.round(mm * 1e6) / 1e6)
const xy = (point: Point): string => `${copperCoordinate(point.x)} ${copperCoordinate(point.y)}`

/** Tracks as KiCad writes them: one `(segment …)` per straight piece, vias through all copper. */
function addRoute(
  text: string,
  board: KicadBoard,
  op: Extract<BoardEditOp, { op: 'add_route' }>,
): TextEdit[] {
  const nets = netWriter(board),
    at = topLevelInsertion(text, board)
  return [{ start: at, end: at, text: routeInsertion(board, op, nets) }, ...nets.declarations(text)]
}
function routeInsertion(board: KicadBoard, op: BoardRouteOp, nets: NetWriter): string {
  if (!(op.width > 0 && op.width <= 20)) throw new BoardEditError('线宽应在 0–20 mm 之间')
  const nodes: string[] = []
  for (const run of op.runs) {
    requireCopper(board, run.layer)
    for (let index = 1; index < run.points.length; index += 1) {
      const start = run.points[index - 1]
      const end = run.points[index]
      if (start.x === end.x && start.y === end.y) continue
      nodes.push(
        [
          '(segment',
          `\t(start ${xy(start)})`,
          `\t(end ${xy(end)})`,
          `\t(width ${formatNumber(op.width)})`,
          `\t(layer ${quote(run.layer)})`,
          ...(op.net ? [`\t${nets.item(op.net)}`] : []),
          `\t(uuid ${quote(newUuid())})`,
          ')',
        ].join('\n'),
      )
    }
  }
  const copper = board.layers.filter((item) => item.name.endsWith('.Cu')).map((item) => item.name)
  const outer = [
    copper.includes('F.Cu') ? 'F.Cu' : copper[0],
    copper.includes('B.Cu') ? 'B.Cu' : copper.at(-1),
  ]
  for (const via of op.vias) {
    if (!(via.size > via.drill && via.drill > 0)) throw new BoardEditError('过孔外径应大于孔径')
    nodes.push(
      [
        '(via',
        `\t(at ${xy(via.at)})`,
        `\t(size ${formatNumber(via.size)})`,
        `\t(drill ${formatNumber(via.drill)})`,
        `\t(layers ${quote(outer[0] ?? 'F.Cu')} ${quote(outer[1] ?? 'B.Cu')})`,
        ...(op.net ? [`\t${nets.item(op.net)}`] : []),
        `\t(uuid ${quote(newUuid())})`,
        ')',
      ].join('\n'),
    )
  }
  if (nodes.length === 0) throw new BoardEditError('走线至少需要两个不同的点')
  return nodes.map((node) => indentBlock(node, '\t') + '\n').join('')
}

/** An unfilled copper zone; KiCad computes the fill (`set_zone_fills`). */
function addZone(
  text: string,
  board: KicadBoard,
  op: Extract<BoardEditOp, { op: 'add_zone' }>,
): TextEdit[] {
  const layers = op.keepout && op.layers?.length ? op.layers : [op.layer]
  for (const layer of layers) requireCopper(board, layer)
  const nets = netWriter(board)
  if (op.outline.length < 3 || op.outline.length > 2000)
    throw new BoardEditError(op.keepout ? '禁布区至少需要三个点' : '覆铜区域至少需要三个点')
  if (!op.keepout && !op.net) throw new BoardEditError('覆铜需要指定网络')
  const clearance = op.keepout ? 0 : (op.clearance ?? 0.3)
  const allowed = (denied: boolean): string => (denied ? 'not_allowed' : 'allowed')
  const node = [
    '(zone',
    ...nets.zone(op.keepout ? '' : op.net).map((node) => `\t${node}`),
    layers.length === 1
      ? `\t(layer ${quote(layers[0])})`
      : `\t(layers ${layers.map((layer) => quote(layer)).join(' ')})`,
    `\t(uuid ${quote(newUuid())})`,
    '\t(hatch edge 0.5)',
    '\t(connect_pads',
    `\t\t(clearance ${formatNumber(clearance)})`,
    '\t)',
    `\t(min_thickness ${formatNumber(op.minThickness ?? 0.25)})`,
    '\t(filled_areas_thickness no)',
    ...(op.keepout
      ? [
          '\t(keepout',
          `\t\t(tracks ${allowed(op.keepout.tracks)})`,
          `\t\t(vias ${allowed(op.keepout.vias)})`,
          `\t\t(pads ${allowed(op.keepout.pads)})`,
          `\t\t(copperpour ${allowed(op.keepout.copperpour)})`,
          `\t\t(footprints ${allowed(op.keepout.footprints)})`,
          '\t)',
          '\t(placement',
          '\t\t(enabled no)',
          '\t\t(sheetname "")',
          '\t)',
        ]
      : []),
    '\t(fill',
    '\t\t(thermal_gap 0.5)',
    '\t\t(thermal_bridge_width 0.5)',
    '\t)',
    '\t(polygon',
    '\t\t(pts',
    ...ptsLines(op.outline, '\t\t\t'),
    '\t\t)',
    '\t)',
    ')',
  ].join('\n')
  const at = topLevelInsertion(text, board)
  return [{ start: at, end: at, text: `${indentBlock(node, '\t')}\n` }, ...nets.declarations(text)]
}

function setZoneFills(
  text: string,
  board: KicadBoard,
  zones: Array<{ uuid: string; text: string }>,
): TextEdit[] {
  const byUuid = new Map(board.zones.map((zone) => [zone.uuid, zone.node]))
  const edits: TextEdit[] = []
  for (const zone of zones) {
    const node = byUuid.get(zone.uuid)
    if (!node) continue
    if (!zone.text.startsWith('(zone')) throw new BoardEditError('覆铜填充结果格式不对')
    edits.push({ start: node.start, end: node.end, text: zoneInBoardStyle(zone.text, board) })
  }
  return edits
}

/** `(xy …)` entries six to a line, as KiCad writes polygon points. */
function ptsLines(points: Point[], indent: string): string[] {
  const pts = points.map((point) => `(xy ${xy(point)})`)
  const lines: string[] = []
  for (let index = 0; index < pts.length; index += 6)
    lines.push(`${indent}${pts.slice(index, index + 6).join(' ')}`)
  return lines
}

const SHAPE_POINTS = { rect: 2, circle: 2, arc: 3 } as const

function requireFinite(points: Point[]): void {
  if (!points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)))
    throw new BoardEditError('坐标不合法')
}

function addBoardShape(
  text: string,
  board: KicadBoard,
  op: Extract<BoardEditOp, { op: 'add_board_shape' }>,
): TextEdit[] {
  requireFinite(op.points)
  const layer = op.layer ?? 'Edge.Cuts'
  const width = op.width ?? (layer === 'Edge.Cuts' ? 0.05 : 0.1)
  if (!(width > 0 && width <= 10)) throw new BoardEditError('线宽应在 0–10 mm 之间')
  const expected = op.shape === 'polygon' ? null : SHAPE_POINTS[op.shape]
  if (expected ? op.points.length !== expected : op.points.length < 3 || op.points.length > 2000)
    throw new BoardEditError('形状的点数不对')
  const [a, b, c] = op.points
  if (op.shape === 'rect' && (a.x === b.x || a.y === b.y))
    throw new BoardEditError('矩形宽高不能为 0')
  if (op.shape === 'circle' && a.x === b.x && a.y === b.y)
    throw new BoardEditError('圆的半径不能为 0')
  const stroke = [`\t(stroke`, `\t\t(width ${formatNumber(width)})`, '\t\t(type default)', '\t)']
  const geometry =
    op.shape === 'rect'
      ? [`\t(start ${xy(a)})`, `\t(end ${xy(b)})`]
      : op.shape === 'circle'
        ? [`\t(center ${xy(a)})`, `\t(end ${xy(b)})`]
        : op.shape === 'arc'
          ? [`\t(start ${xy(a)})`, `\t(mid ${xy(b)})`, `\t(end ${xy(c)})`]
          : ['\t(pts', ...ptsLines(op.points, '\t\t'), '\t)']
  const head = { rect: 'gr_rect', circle: 'gr_circle', polygon: 'gr_poly', arc: 'gr_arc' }[op.shape]
  const node = [
    `(${head}`,
    ...geometry,
    ...stroke,
    ...(op.shape === 'arc' ? [] : ['\t(fill no)']),
    `\t(layer ${quote(layer)})`,
    `\t(uuid ${quote(newUuid())})`,
    ')',
  ].join('\n')
  const at = topLevelInsertion(text, board)
  return [{ start: at, end: at, text: `${indentBlock(node, '\t')}\n` }]
}

/** Replaces the points of a `(pts …)` list in place, keeping its indentation. */
function replacePts(text: string, pts: SList, points: Point[]): TextEdit {
  const indent = lineIndent(text, pts.start)
  return {
    start: pts.start,
    end: pts.end,
    text: ['(pts', ...ptsLines(points, `${indent}\t`), `${indent})`].join('\n'),
  }
}

function setPoint(node: SList | undefined, point: Point): TextEdit[] {
  const x = atom(node, 1)
  const y = atom(node, 2)
  if (!x || !y) throw new BoardEditError('形状结构异常')
  return [
    { start: x.start, end: x.end, text: copperCoordinate(point.x) },
    { start: y.start, end: y.end, text: copperCoordinate(point.y) },
  ]
}

/**
 * Vertex editing. A zone gets its new outline and loses its old fill (KiCad refills it); board
 * shapes get new defining points for their kind.
 */
function setShapePoints(
  text: string,
  board: KicadBoard,
  uuid: string,
  points: Point[],
): TextEdit[] {
  requireFinite(points)
  const zone = board.zones.find((candidate) => candidate.uuid === uuid)
  if (zone) {
    requireUnlocked(board, zone)
    if (points.length < 3 || points.length > 2000) throw new BoardEditError('区域至少需要三个点')
    const pts = list(list(zone.node, 'polygon'), 'pts')
    if (!pts) throw new BoardEditError('覆铜结构异常')
    return [
      replacePts(text, pts, points),
      ...lists(zone.node, 'filled_polygon').map((node) => deletionRange(text, node)),
    ]
  }
  const graphic = board.graphics.find((candidate) => candidate.uuid === uuid)
  if (!graphic) throw new BoardEditError(`找不到要修改的形状 ${uuid}`)
  const node = requireUnlocked(board, graphic).node
  switch (graphic.kind) {
    case 'poly': {
      if (points.length < 3 || points.length > 2000)
        throw new BoardEditError('多边形至少需要三个点')
      const pts = list(node, 'pts')
      if (!pts) throw new BoardEditError('多边形结构异常')
      return [replacePts(text, pts, points)]
    }
    case 'line':
    case 'rect':
      if (points.length !== 2) throw new BoardEditError('需要两个点')
      return [
        ...setPoint(list(node, 'start'), points[0]),
        ...setPoint(list(node, 'end'), points[1]),
      ]
    case 'circle':
      if (points.length !== 2) throw new BoardEditError('需要圆心和圆上一点')
      return [
        ...setPoint(list(node, 'center'), points[0]),
        ...setPoint(list(node, 'end'), points[1]),
      ]
    case 'arc':
      if (points.length !== 3) throw new BoardEditError('圆弧需要起点、中点、终点')
      return [
        ...setPoint(list(node, 'start'), points[0]),
        ...setPoint(list(node, 'mid'), points[1]),
        ...setPoint(list(node, 'end'), points[2]),
      ]
    default:
      throw new BoardEditError('文字不能按顶点编辑')
  }
}

/**
 * KiCad writes refilled zones in the current format; an older board gets the zone's net back
 * in its own style (`(net N)` + `(net_name …)`), so the file keeps one format.
 */
function zoneInBoardStyle(zoneText: string, board: KicadBoard): string {
  if (board.namedNets) return zoneText
  const zone = parseSexpr(zoneText)
  const net = list(zone, 'net')
  const name = atom(net, net && net.items.length > 2 ? 2 : 1)
  if (!net || !name?.quoted) return zoneText
  const nets = netWriter(board)
  const [numbered, named] = nets.zone(name.value)
  const edits: TextEdit[] = [
    {
      start: net.start,
      end: net.end,
      text: `${numbered}\n${lineIndent(zoneText, net.start)}${named}`,
    },
  ]
  const existing = list(zone, 'net_name')
  if (existing) edits.push(deletionRange(zoneText, existing))
  return applyEdits(zoneText, edits)
}

/**
 * Zone nodes of a board KiCad has refilled, keyed by uuid, re-indented for a top-level slot.
 * Used with `set_zone_fills` so only the zones change in the user's file.
 */
export function zoneFillsFrom(filledText: string): Array<{ uuid: string; text: string }> {
  const filled = parseKicadBoard(filledText)
  return filled.zones
    .filter((zone) => zone.uuid)
    .map((zone) => ({ uuid: zone.uuid, text: filledText.slice(zone.node.start, zone.node.end) }))
}
