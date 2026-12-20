/**
 * KiRouter — a push-and-(sometimes-)shove PCB router.
 * Copyright (C) 2013-2014 CERN. Copyright The KiCad Developers.
 * Original author: Tomasz Wlostowski. SPDX-License-Identifier: GPL-3.0-or-later
 * Port of the hull-walking and ranked obstacle displacement in KiCad 10.0.8
 * pcbnew/router/{pns_walkaround,pns_line,pns_shove,pns_dragger}.cpp.
 * Preview branches hold only proposed geometry. The document service commits
 * the chosen branch and the new route as one history step.
 */
import {
  ClearanceIndex,
  expandViaLayers,
  type Violation,
  type NewCopper,
  type ClearanceShape,
} from './kicad-clearance'
import { clearanceHull, lineLength, samePoint, simplifyLine, walkHull } from './kicad-pns-geometry'
import { trackWidthFor, type BoardRules } from './kicad-rules'
import type { KicadBoard, PcbTrack, PcbVia } from './kicad-pcb'
import { boardItemLocked, copperGroupMembership, type CopperChanges } from './kicad-pcb-edit'
import {
  copperLayers,
  insidePad,
  placedPads,
  interiorJoints,
  splitCopperNet,
} from './kicad-pcb-connectivity'
import { distanceTo, walkSections } from './kicad-copper-geometry'
import { segmentDistance } from './kicad-pcb-shapes'
import type { Point } from './kicad-schematic'

export type RoutingMode = 'highlight' | 'walk' | 'shove'
export const emptyCopper = (): CopperChanges => ({ tracks: [], vias: [] })
export interface RoutingLine {
  net: string
  layer: string
  width: number
  points: Point[]
}
interface SearchBudget {
  end: number
  steps: number
  visited?: WeakMap<CopperChanges, Set<string>>
}
type Guard = RoutingLine
interface Collision {
  problem: Violation
  copper: NewCopper
  shapes: ClearanceShape[]
}
export interface RoutingResult {
  points: Point[]
  changes: CopperChanges
  problems: Violation[]
}
const key = (p: Point) => Math.round(p.x * 1e6) + ',' + Math.round(p.y * 1e6)
const trackCopper = (line: RoutingLine, i: number): NewCopper => ({
  type: 'track',
  net: line.net,
  layers: [line.layer],
  a: line.points[i - 1],
  b: line.points[i],
  radius: line.width / 2,
})
const guardsFrom = (guards: Guard[], node: KicadBoard['root']): PcbTrack[] =>
  guards.flatMap((g, i) =>
    g.points.slice(1).map((end, j) => ({
      node,
      kind: 'segment',
      mid: undefined,
      uuid: '@guard' + i,
      net: g.net,
      layer: g.layer,
      width: g.width,
      start: g.points[j],
      end,
    })),
  )

export function posture(from: Point, to: Point): Point[] {
  const dx = to.x - from.x,
    dy = to.y - from.y,
    ax = Math.abs(dx),
    ay = Math.abs(dy)
  const corner =
    ax > ay
      ? { x: from.x + Math.sign(dx) * (ax - ay), y: from.y }
      : { x: from.x, y: from.y + Math.sign(dy) * (ay - ax) }
  return simplifyLine([from, corner, to])
}

const replaceTrack = (changes: CopperChanges, uuid: string, points: Point[]): CopperChanges => ({
  ...changes,
  tracks: [...changes.tracks.filter((c) => c.uuid !== uuid), { uuid, points }],
})
const replaceVia = (changes: CopperChanges, uuid: string, at: Point): CopperChanges => ({
  ...changes,
  vias: [...changes.vias.filter((c) => c.uuid !== uuid), { uuid, at }],
})
function exits(p: Point, hull: Point[]): Point[] {
  const candidates = hull.map((a, i) => {
    const b = hull[(i + 1) % hull.length],
      dx = b.x - a.x,
      dy = b.y - a.y
    const t = Math.max(
      0,
      Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
    )
    return { x: a.x + t * dx, y: a.y + t * dy }
  })
  return candidates.sort(
    (a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y),
  )
}

export class PnsRouter {
  private readonly tracks: Map<string, PcbTrack>
  private readonly vias: Map<string, PcbVia>
  private readonly pads: ReturnType<typeof placedPads>
  private readonly dragJoints = new Map<string, Point[]>()
  private readonly parentOf: ReturnType<typeof copperGroupMembership>['parentOf']
  private readonly layers: string[]
  private readonly index: ClearanceIndex
  constructor(
    private readonly board: KicadBoard,
    private readonly rules: BoardRules,
    index?: ClearanceIndex,
  ) {
    this.tracks = new Map(board.tracks.map((t) => [t.uuid, t]))
    this.vias = new Map(board.vias.map((v) => [v.uuid, v]))
    this.layers = copperLayers(board)
    this.pads = placedPads(board)
    this.index = index ?? new ClearanceIndex(board, rules)
    this.parentOf = copperGroupMembership(board).parentOf
  }
  private movable(item: PcbTrack | PcbVia) {
    return (
      !boardItemLocked(this.board, item) &&
      !this.parentOf(item.uuid) &&
      (!('kind' in item) || item.kind === 'segment')
    )
  }
  private pathOf(t: PcbTrack, changes: CopperChanges) {
    return changes.tracks.find((c) => c.uuid === t.uuid)?.points ?? [t.start, t.end]
  }
  private atOf(v: PcbVia, changes: CopperChanges) {
    return changes.vias.find((c) => c.uuid === v.uuid)?.at ?? v.at
  }
  private world(changes: CopperChanges, guards: Guard[], self?: string) {
    const skip = new Set([...changes.tracks, ...changes.vias].map((c) => c.uuid))
    if (self) skip.add(self)
    const tracks = changes.tracks.flatMap((c) => {
      const t = this.tracks.get(c.uuid)!
      return c.uuid === self
        ? []
        : c.points.slice(1).map((end, i) => ({ ...t, start: c.points[i], end }))
    })
    tracks.push(...guardsFrom(guards, this.board.root))
    const vias = changes.vias
      .filter((c) => c.uuid !== self)
      .map((c) => ({ ...this.vias.get(c.uuid)!, at: c.at }))
    const overlay =
      tracks.length || vias.length
        ? new ClearanceIndex(
            { ...this.board, tracks, vias, footprints: [], graphics: [], zones: [] },
            this.rules,
          )
        : null
    return (copper: NewCopper): Collision[] => {
      const hits: Collision[] = []
      for (const [index, ignores] of [
        [this.index, skip],
        [overlay, undefined],
      ] as const) {
        if (index)
          for (const problem of index.check(copper, ignores))
            hits.push({ problem, copper, shapes: index.obstacleShapes(copper, problem) })
      }
      return hits
    }
  }
  /** A KiCad segment may have electrical joints in its middle without being split. */
  jointsOf(t: PcbTrack): Point[] {
    const cached = this.dragJoints.get(t.uuid)
    if (cached) return cached
    const joints = [t.start, ...interiorJoints(this.board, t, this.pads), t.end]
    this.dragJoints.set(t.uuid, joints)
    return joints
  }
  dragSegment(uuid: string, cursor: Point, mode: RoutingMode): RoutingResult | null {
    const t = this.tracks.get(uuid)
    if (!t || !this.movable(t)) return null
    const dx = t.end.x - t.start.x,
      dy = t.end.y - t.start.y,
      length = Math.hypot(dx, dy)
    if (length < 1e-6) return null
    const ux = dx / length,
      uy = dy / length
    const distance =
      Math.round((-(cursor.x - t.start.x) * uy + (cursor.y - t.start.y) * ux) * 1e6) / 1e6
    if (distance === 0) return { points: [t.start, t.end], changes: emptyCopper(), problems: [] }
    const inset = Math.abs(distance)
    if (inset * 2 >= length) return null
    const joints = this.jointsOf(t)
    const points: Point[] = [t.start]
    let changes = emptyCopper()
    const guards: Guard[] = []
    const budget = { steps: 0, end: performance.now() + 120 }
    for (let i = 1; i < joints.length; i++) {
      const a = joints[i - 1],
        b = joints[i]
      const span = Math.hypot(b.x - a.x, b.y - a.y)
      const offset = Math.min(inset, span / 2)
      const side = Math.sign(distance) * offset
      const path = simplifyLine([
        a,
        { x: a.x + offset * ux - side * uy, y: a.y + offset * uy + side * ux },
        { x: b.x - offset * ux - side * uy, y: b.y - offset * uy + side * ux },
        b,
      ])
      const line = { ...t, points: path }
      const branch = this.resolve(line, mode, changes, guards, new Set([uuid]), uuid, budget)
      if (!branch) return null
      changes = branch.changes
      points.push(...branch.points.slice(1))
      guards.push({ ...line, points: branch.points })
    }
    changes = replaceTrack(changes, uuid, points)
    if (splitCopperNet(this.board, changes)) return null
    return { points, changes, problems: [] }
  }

  /** Validate or shove each trace following moved pads in the destination board.
   * Arcs have fixed geometry; refuse a change that would require straightening one. */
  followPads(
    moved: Array<{ uuid: string; start: Point; end: Point; mid?: Point; joints?: Point[] }>,
    vias: Array<{ uuid: string; at: Point }>,
    mode: RoutingMode,
  ): CopperChanges | null {
    // A via-in-pad can carry an endpoint on an inner layer that the pad itself
    // doesn't reach. Move that endpoint with the via, too.
    const byId = new Map(moved.map((t) => [t.uuid, { ...t }]))
    for (const v of vias) {
      const via = this.vias.get(v.uuid)
      if (!via || boardItemLocked(this.board, via)) return null
      const layers = expandViaLayers(via.layers, this.layers)
      for (const track of this.board.tracks) {
        if (track.net !== via.net || !layers.includes(track.layer)) continue
        const start = samePoint(track.start, via.at),
          end = samePoint(track.end, via.at)
        if (!start && !end) continue
        const candidate = byId.get(track.uuid) ?? {
          uuid: track.uuid,
          start: track.start,
          end: track.end,
          mid: track.mid,
        }
        if (track.mid && !byId.has(track.uuid)) return null
        if (start) candidate.start = v.at
        if (end) candidate.end = v.at
        byId.set(track.uuid, candidate)
      }
    }
    moved = [...byId.values()]
    let branch: CopperChanges = { tracks: [], vias }
    const fixed = new Set([...moved, ...vias].map((c) => c.uuid))
    const guards: Guard[] = []
    for (const move of moved) {
      const track = this.tracks.get(move.uuid)
      if (!track || boardItemLocked(this.board, track)) return null
      if (move.mid) continue
      const anchors = [move.start, ...(move.joints ?? this.jointsOf(track).slice(1, -1)), move.end]
      const points = [move.start]
      for (let i = 1; i < anchors.length; i++)
        points.push(...posture(anchors[i - 1], anchors[i]).slice(1))
      if (points.length < 2) return null
      branch = replaceTrack(branch, move.uuid, points)
    }
    const budget = { steps: 0, end: performance.now() + 250 }
    for (const move of moved) {
      const track = this.tracks.get(move.uuid)!
      if (move.mid) {
        // The destination index already includes the moved arcs. Check the
        // exact sweep, excluding only this arc. Later moves see it there too.
        const check = this.world(branch, guards, track.uuid)
        if (
          check({
            type: 'track',
            net: track.net,
            layers: [track.layer],
            a: move.start,
            b: move.end,
            mid: move.mid,
            radius: track.width / 2,
          }).length
        )
          return null
        continue
      }
      const line = { ...track, points: this.pathOf(track, branch) }
      const result = this.resolve(line, mode, branch, guards, fixed, track.uuid, budget)
      if (!result) return null
      branch = replaceTrack(result.changes, track.uuid, result.points)
      guards.push({ ...line, points: result.points })
    }
    for (const v of vias) {
      const via = this.vias.get(v.uuid)
      if (
        !via ||
        !this.movable(via) ||
        this.checkVia(via.net, v.at, via.size, via.drill, branch).length
      )
        return null
    }
    return branch
  }

  /** Validate a multi-net proposal in its final speculative world, including
   * the plated holes and copper of every newly placed via on each layer. */
  checkCoupled(
    lines: RoutingLine[],
    vias: Array<{ net: string; at: Point; size: number; drill: number }>,
    changes: CopperChanges,
  ): Violation | null {
    const copper = this.world(changes, lines)
    const added = new ClearanceIndex(
      {
        ...this.board,
        footprints: [],
        zones: [],
        graphics: [],
        tracks: [],
        vias: vias.map((v, i) => ({
          ...v,
          uuid: '@pair-via' + i,
          layers: [this.layers[0], this.layers.at(-1)!],
          node: this.board.root,
        })),
      },
      this.rules,
    )
    for (const line of lines) {
      for (let i = 1; i < line.points.length; i++) {
        const piece = trackCopper(line, i)
        const hit = copper(piece)[0]?.problem ?? added.check(piece)[0]
        if (hit) return hit
      }
    }
    for (const [i, v] of vias.entries()) {
      const piece: NewCopper = {
        type: 'via',
        net: v.net,
        layers: this.layers,
        a: v.at,
        b: v.at,
        radius: v.size / 2,
        drill: v.drill / 2,
      }
      const hit = copper(piece)[0]?.problem ?? added.check(piece, new Set(['@pair-via' + i]))[0]
      if (hit) return hit
    }
    return null
  }

  checkVia(
    net: string,
    at: Point,
    size: number,
    drill: number,
    changes: CopperChanges,
  ): Violation[] {
    return this.world(
      changes,
      [],
    )({
      type: 'via',
      net,
      layers: this.layers,
      a: at,
      b: at,
      radius: size / 2,
      drill: drill / 2,
    }).map((h) => h.problem)
  }
  /** Resolve a new head against the immutable board plus a speculative branch.
   * Fixed pads, board edges, holes and locked copper always use walkaround. */
  route(
    line: RoutingLine,
    mode: RoutingMode,
    prior = emptyCopper(),
    guards: Guard[] = [],
  ): RoutingResult {
    const limits = trackWidthFor(this.rules, line.net, line.layer)
    const narrow = line.width < limits.min - 1e-9
    if (line.points.length > 1 && (narrow || line.width > limits.max + 1e-9))
      return {
        points: line.points,
        changes: prior,
        problems: [
          {
            kind: 'width',
            other: '线宽',
            actual: line.width,
            required: narrow ? limits.min : limits.max,
            at: line.points[0],
            uuid: '',
            source: narrow ? limits.minSource : limits.maxSource,
          },
        ],
      }
    const first = this.first(line, this.world(prior, guards))
    if (!first) return { points: line.points, changes: prior, problems: [] }
    if (mode === 'highlight')
      return { points: line.points, changes: prior, problems: [first.problem] }
    const result = this.resolve(line, mode, prior, guards, new Set(), undefined, {
      steps: 0,
      end: performance.now() + 120,
    })
    if (result) {
      if (
        mode === 'shove' &&
        result.changes !== prior &&
        splitCopperNet(this.board, result.changes)
      )
        return this.route(line, 'walk', prior, guards)
      return result
    }
    // Try the other valid 45° posture before stopping. Only a fresh
    // two-leg head may change posture, never discard user waypoints.
    if (line.points.length === 3) {
      const [start, corner, end] = line.points
      const normal = posture(start, end)
      if (normal.length === 3 && samePoint(normal[1], corner)) {
        const points = posture(end, start).reverse()
        if (!this.first({ ...line, points }, this.world(prior, guards)))
          return { points, changes: prior, problems: [] }
      }
    }
    const safe: Point[] = [line.points[0]]
    const check = this.world(prior, guards)
    for (let i = 1; i < line.points.length; i++) {
      const copper = trackCopper(line, i)
      if (!check(copper).length) {
        safe.push(copper.b)
        continue
      }
      let lo = 0,
        hi = 1
      const at = (t: number) => ({
        x: copper.a.x + t * (copper.b.x - copper.a.x),
        y: copper.a.y + t * (copper.b.y - copper.a.y),
      })
      for (let n = 0; n < 20; n++) {
        const mid = (lo + hi) / 2
        if (check({ ...copper, b: at(mid) }).length) hi = mid
        else lo = mid
      }
      if (lo > 0) safe.push(at(lo))
      break
    }
    return { points: safe, changes: prior, problems: [first.problem] }
  }
  private first(line: RoutingLine, check: (c: NewCopper) => Collision[]) {
    for (let i = 1; i < line.points.length; i++) {
      const hit = check(trackCopper(line, i))[0]
      if (hit) return hit
    }
    return null
  }
  private resolve(
    line: RoutingLine,
    mode: RoutingMode,
    changes: CopperChanges,
    guards: Guard[],
    fixed: Set<string>,
    self: string | undefined,
    budget: SearchBudget,
  ): RoutingResult | null {
    if (++budget.steps > 150 || performance.now() > budget.end || fixed.size > 12) return null
    // Adjacent hulls can send a line back to the same vertices. Exploring
    // that branch again starves the other direction and the next via position.
    budget.visited ??= new WeakMap()
    const visited = budget.visited.get(changes) ?? new Set<string>()
    const signature = JSON.stringify([
      self,
      line.net,
      line.layer,
      line.width,
      line.points.map(key),
      [...fixed],
      guards.map((g) => [g.net, g.layer, g.width, g.points.map(key)]),
    ])
    if (visited.has(signature)) return null
    visited.add(signature)
    budget.visited.set(changes, visited)
    const check = this.world(changes, guards, self)
    const hit = this.first(line, check)
    if (!hit) return { points: line.points, changes, problems: [] }
    if (mode === 'highlight') return null
    const id = hit.problem.uuid
    if (mode === 'shove' && !fixed.has(id)) {
      const protectedIds = new Set(fixed).add(id)
      if (self) protectedIds.add(self)
      const branch = this.shove(line, hit, changes, guards, protectedIds, budget)
      if (branch) {
        const result = this.resolve(line, mode, branch, guards, protectedIds, self, budget)
        if (result) return result
      }
    }
    const options: Point[][] = []
    const walk = (shape: ClearanceShape) => {
      const hull = clearanceHull(shape, line.width / 2 + hit.problem.required)
      for (const cw of [true, false]) {
        const points = walkHull(line.points, hull, cw)
        if (
          points &&
          points.length <= 500 &&
          points.map(key).join('/') !== line.points.map(key).join('/')
        )
          options.push(points)
      }
    }
    // Keep both ways around an arc. The enclosing hull can clear both
    // crossings at once, but its chord can close a corridor near an end.
    // Only split the obstacle being walked, never speculative cost probes.
    for (const shape of hit.shapes) {
      walk(shape)
      if (shape.kind === 'arc') {
        for (const part of walkSections(shape))
          if (
            distanceTo(part, hit.copper.a, hit.copper.b) <=
            hit.copper.radius + hit.problem.required + 1e-6
          )
            walk(part)
      }
    }
    // Walk past a T's free end first. Crossing the trunk can consume the
    // entire search budget repeatedly pushing the trunk against this head.
    const cost = (points: Point[]) => {
      let shorts = 0
      const candidate = { ...line, points }
      for (let i = 1; i < points.length; i++)
        if (check(trackCopper(candidate, i)).some((hit) => hit.problem.kind === 'short')) shorts++
      return shorts
    }
    const ranked = options.map((points) => ({ points, cost: cost(points) }))
    for (const { points } of ranked.sort(
      (a, b) => a.cost - b.cost || lineLength(a.points) - lineLength(b.points),
    )) {
      const result = this.resolve({ ...line, points }, mode, changes, guards, fixed, self, budget)
      if (result) return result
    }
    return null
  }
  private shove(
    line: RoutingLine,
    hit: Collision,
    changes: CopperChanges,
    guards: Guard[],
    fixed: Set<string>,
    budget: SearchBudget,
  ): CopperChanges | null {
    const track = this.tracks.get(hit.problem.uuid),
      via = this.vias.get(hit.problem.uuid)
    const item = via ?? track
    if (!item || !this.movable(item)) return null
    const shape: ClearanceShape = {
      kind: 'capsule',
      a: hit.copper.a,
      b: hit.copper.b,
      radius: hit.copper.radius,
    }
    const hull = clearanceHull(shape, (via ? via.size : track!.width) / 2 + hit.problem.required)
    const protectedLines = [...guards, line]
    if (track) {
      const old = this.pathOf(track, changes)
      const candidates = [walkHull(old, hull, true), walkHull(old, hull, false)].filter(
        (p): p is Point[] => !!p && p.map(key).join('/') !== old.map(key).join('/'),
      )
      for (const points of candidates.sort((a, b) => lineLength(a) - lineLength(b))) {
        const resolved = this.resolve(
          { ...track, points },
          'shove',
          changes,
          protectedLines,
          fixed,
          track.uuid,
          budget,
        )
        if (resolved) return replaceTrack(resolved.changes, track.uuid, resolved.points)
      }
    }
    // A via or a free track corner inside the head hull must move as one joint,
    // carrying all connected track ends on the layers reached by that joint.
    const endpoints = via
      ? [this.atOf(via, changes)]
      : [this.pathOf(track!, changes)[0], this.pathOf(track!, changes).at(-1)!]
    for (const at of endpoints) {
      if (
        !hull.every((p, i) => {
          const q = hull[(i + 1) % hull.length]
          return (q.x - p.x) * (at.y - p.y) - (q.y - p.y) * (at.x - p.x) > 0
        })
      )
        continue
      const jointVia =
        via ??
        this.board.vias.find(
          (v) =>
            v.net === item.net &&
            samePoint(this.atOf(v, changes), at) &&
            expandViaLayers(v.layers, this.layers).includes(line.layer),
        )
      if (jointVia && !this.movable(jointVia)) continue
      const layers = jointVia ? expandViaLayers(jointVia.layers, this.layers) : [track!.layer]
      if (this.pads.some((p) => p.layers.some((l) => layers.includes(l)) && insidePad(p, at)))
        continue
      const connected = this.board.tracks.filter(
        (t) =>
          t.net === item.net &&
          layers.includes(t.layer) &&
          [this.pathOf(t, changes)[0], this.pathOf(t, changes).at(-1)!].some((p) =>
            samePoint(p, at),
          ),
      )
      if (connected.some((t) => !this.movable(t) || (t.uuid !== item.uuid && fixed.has(t.uuid))))
        continue
      // The endpoint of a T cannot be moved as a free corner. A trace
      // through the joint is absent from the endpoint fanout above.
      if (
        this.board.tracks.some(
          (t) =>
            t.net === item.net &&
            layers.includes(t.layer) &&
            !connected.includes(t) &&
            segmentDistance(at, t.start, t.end) <=
              t.width / 2 + (via?.size ?? track!.width) / 2 + 1e-6,
        )
      )
        continue
      const jointHull = jointVia
        ? clearanceHull(shape, jointVia.size / 2 + hit.problem.required)
        : hull
      const side = (p: Point) =>
        (hit.copper.b.x - hit.copper.a.x) * (p.y - hit.copper.a.y) -
        (hit.copper.b.y - hit.copper.a.y) * (p.x - hit.copper.a.x)
      const fanout = connected
        .filter((t) => t.layer === line.layer)
        .map((t) => {
          const points = this.pathOf(t, changes)
          return side(samePoint(points[0], at) ? points[1] : points[points.length - 2])
        })
      const crossings = (p: Point) => fanout.filter((v) => v * side(p) < 0).length
      const targets = exits(at, jointHull).sort((a, b) => crossings(a) - crossings(b))
      for (const target of targets) {
        if (performance.now() > budget.end) return null
        let branch = jointVia ? replaceVia(changes, jointVia.uuid, target) : changes
        if (
          jointVia &&
          this.world(
            branch,
            protectedLines,
            jointVia.uuid,
          )({
            type: 'via',
            net: item.net,
            layers,
            a: target,
            b: target,
            radius: jointVia.size / 2,
            drill: jointVia.drill / 2,
          }).length
        )
          continue
        let valid = true
        for (const t of connected) {
          const old = this.pathOf(t, branch),
            start = samePoint(old[0], at)
          const points = start
            ? [...posture(target, old[1]), ...old.slice(2)]
            : [...old.slice(0, -2), ...posture(old[old.length - 2], target)]
          const result = this.resolve(
            { ...t, points },
            'shove',
            branch,
            protectedLines,
            new Set([...fixed, ...connected.map((c) => c.uuid)]),
            t.uuid,
            budget,
          )
          if (!result) {
            valid = false
            break
          }
          branch = replaceTrack(result.changes, t.uuid, result.points)
        }
        if (valid) return branch
      }
    }
    return null
  }
}
