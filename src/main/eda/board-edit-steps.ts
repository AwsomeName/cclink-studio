import type { BoardEditOp, BoardRouteOp } from '../../shared/eda/kicad-pcb-edit'

type Point = { x: number; y: number }
const equal = (a: Point, b: Point) => a.x === b.x && a.y === b.y

/** A route may include several independent connections on the same net. Split
 * at disconnected endpoints, preserving layer changes and the associated vias.
 * Paired routes and tuning are already built by Studio as indivisible actions. */
export function boardEditSteps(ops: BoardEditOp[]): BoardEditOp[][] {
  if (ops.length !== 1 || ops[0].op !== 'add_route') return [ops]
  const route = ops[0]
  if (
    route.runs.length > 64 ||
    route.vias.length > 32 ||
    route.runs.reduce((n, r) => n + r.points.length - 1, 0) > 128
  )
    throw Error('走线过长，请按连续连接分次提交（最多 128 段、32 个过孔）')
  const groups: BoardRouteOp[] = []
  for (const run of route.runs) {
    const group = groups.at(-1)
    const last = group?.runs.at(-1)
    if (
      group &&
      last &&
      equal(last.points.at(-1)!, run.points[0]) &&
      (last.layer === run.layer || route.vias.some((via) => equal(via.at, run.points[0])))
    ) {
      group.runs.push(run)
    } else groups.push({ ...route, runs: [run], vias: [] })
  }
  for (const via of route.vias) {
    const group = groups.find((g) => g.runs.some((r) => r.points.some((p) => equal(p, via.at))))
    if (!group) throw Error('过孔必须位于本次走线的路径点上，请将对应坐标加入路径')
    group.vias.push(via)
  }
  return groups.map((group) => [group])
}
