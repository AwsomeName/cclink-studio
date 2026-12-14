import { computeConnectivity, UnionFind } from '../../shared/eda/kicad-connectivity'
import { onSegment, pointKey } from '../../shared/eda/kicad-geometry'
import { busMembers } from '../../shared/eda/kicad-bus'
import type { KicadSchematic, Point } from '../../shared/eda/kicad-schematic'
import { list, lists, str } from '../../shared/eda/sexpr'
import { pageReference, type ProjectPage, type SheetProject } from './kicad-sheet-project'

export interface ProjectNet {
  name: string
  pins: string[]
}

/** Each local scalar net gets an instance-qualified ID. Hierarchical pins, bus
 * members and global labels are the only bridges between those local graphs. */
export function projectConnectivity(project: SheetProject) {
  const sets = new UnionFind()
  const pins = new Map<string, string[]>()
  const names = new Map<string, { name: string; rank: number }>()
  const localGraphs = new Map<KicadSchematic, ReturnType<typeof computeConnectivity>>()
  const aliases = new Map<string, string[]>()
  for (const { model } of project.files.values()) {
    for (const alias of lists(model.root, 'bus_alias')) {
      const members = list(alias, 'members')
      if (members)
        aliases.set(
          str(alias, 1),
          members.items.slice(1).map((_, i) => str(members, i + 1)),
        )
    }
  }
  const key = (...parts: (string | number)[]) => JSON.stringify(parts)
  for (const page of project.pages) {
    let local = localGraphs.get(page.model)
    if (!local) {
      local = computeConnectivity(page.model)
      localGraphs.set(page.model, local)
    }
    const scope = (name: string) => key(page.path, 'name', name.replace(/\//g, '{slash}'))
    const net = (index: number) => key(page.path, 'net', index)
    const symbols = new Map(page.model.symbols.map((s) => [s.uuid, s]))
    const pathNames: string[] = []
    for (let p: ProjectPage | null = page; p?.parent; p = p.parent) pathNames.unshift(p.name)
    const prefix = '/' + (pathNames.length ? pathNames.join('/') + '/' : '')
    const setName = (id: string, name: string, rank: number) => {
      if (rank < (names.get(id)?.rank ?? Infinity)) names.set(id, { name, rank })
    }
    local.nets.forEach((n, i) => {
      pins.set(
        net(i),
        n.pins.flatMap((pin) => {
          const ref = pageReference(project.project, page, symbols.get(pin.symbolUuid)!)
          return ref.startsWith('#') ? [] : [ref + '.' + pin.number]
        }),
      )
      setName(net(i), n.name, 10000)
    })
    for (const pin of local.pins) {
      const symbol = symbols.get(pin.symbolUuid)!
      const power = page.model.libSymbols.get(symbol.libId)?.power
      if (pin.electricalType !== 'power_in' || (!power && !pin.pin.hidden)) continue
      const name = power ? symbol.value : pin.name
      const id = net(local.pinNet.get(pin.symbolUuid + ':' + pin.number)!)
      sets.union(id, key('global', name))
      sets.union(id, scope(name))
      setName(id, name, 0)
    }
    // Bus strokes carry distinct member nets, even where an entry touches a stroke.
    const buses = page.model.wires.filter((w) => w.kind === 'bus')
    const copper = new UnionFind()
    for (const bus of buses)
      for (const point of bus.points) copper.union(bus.uuid, 'at:' + pointKey(point))
    const atBus = (point: Point) =>
      buses.filter((b) => b.points.slice(1).some((p, i) => onSegment(point, b.points[i], p)))
    for (const j of page.model.junctions)
      for (const bus of atBus(j.at)) copper.union(bus.uuid, 'at:' + pointKey(j.at))
    const busKey = (point: Point) => {
      const bus = atBus(point)[0]
      return bus ? copper.find(bus.uuid) : 'at:' + pointKey(point)
    }
    for (const label of page.model.labels) {
      const members = busMembers(label.text, aliases)
      const exported = label.kind === 'hierarchical_label'
      const global = label.kind === 'global_label'
      if (members.length) {
        const bus = busKey(label.at)
        for (const [index, { name, member }] of members.entries()) {
          const id = scope(name)
          sets.union(id, key(page.path, bus, label.text.endsWith(']') ? index : member))
          if (exported) sets.union(id, key(page.path, 'port', label.text, member))
          if (global) sets.union(id, key('global', name))
          setName(id, global ? name : prefix + name, global ? 0 : pathNames.length + 1)
        }
      } else {
        const id = net(local.itemNet.get(label.uuid)!)
        sets.union(id, scope(label.text))
        if (exported) sets.union(id, key(page.path, 'port', label.text))
        if (global) sets.union(id, key('global', label.text))
        setName(id, global ? label.text : prefix + label.text, global ? 0 : pathNames.length + 1)
      }
    }
    for (const sheet of page.model.sheets)
      for (const pin of sheet.pins) {
        const child = page.path + '/' + sheet.uuid
        const members = busMembers(pin.name, aliases)
        if (members.length) {
          const bus = busKey(pin.at)
          for (const [index, { member }] of members.entries())
            sets.union(
              key(page.path, bus, pin.name.endsWith(']') ? index : member),
              key(child, 'port', pin.name, member),
            )
        } else {
          const index = local.sheetPinNet.get('sheetpin:' + sheet.uuid + ':' + pin.name)!
          sets.union(net(index), key(child, 'port', pin.name))
        }
      }
  }
  const groups = new Map<string, { pins: Set<string>; name: string; rank: number }>()
  for (const [id, info] of names) {
    const root = sets.find(id)
    const group = groups.get(root) ?? { pins: new Set<string>(), name: '', rank: Infinity }
    if (info.rank < group.rank) {
      group.name = info.name
      group.rank = info.rank
    }
    for (const pin of pins.get(id) ?? []) group.pins.add(pin)
    groups.set(root, group)
  }
  const result = new Map<string, ProjectNet[]>()
  for (const page of project.pages) {
    result.set(
      page.path,
      localGraphs.get(page.model)!.nets.map((_, i) => {
        const group = groups.get(sets.find(key(page.path, 'net', i)))!
        return { name: group.name, pins: [...group.pins].sort() }
      }),
    )
  }
  return result
}
