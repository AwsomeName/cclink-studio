/**
 * Which pins, wires and labels form each net on one schematic sheet, by KiCad's connection
 * rules: items connect where their connection points coincide; a label or junction also
 * connects anywhere along a wire; labels with the same text join (local labels per sheet,
 * global labels and power symbols everywhere); hidden power-input pins join the net named
 * after the pin. Checked against `kicad-cli sch export netlist` on KiCad's own demo projects.
 */
import {
  drawingsFor,
  unitSuffix,
  type KicadSchematic,
  type LibPin,
  type Point,
  type SchSymbol,
} from './kicad-schematic'
import { busMembers, readBusAliases } from './kicad-bus'
import { libToSchematic, onSegment, pointKey } from './kicad-geometry'

export interface PlacedPin {
  symbolUuid: string
  /** Reference without the unit letter (`U1`), as in the netlist. */
  reference: string
  number: string
  name: string
  electricalType: string
  at: Point
  pin: LibPin
}

export interface SchematicNet {
  name: string
  /** True when the name came from a label, power symbol or power pin, not generated. */
  named: boolean
  pins: Array<{ reference: string; number: string; name: string; symbolUuid: string }>
  /** Wires, junctions and labels on this net, for highlighting. */
  itemUuids: string[]
}

export interface SchematicConnectivity {
  nets: SchematicNet[]
  /** `${symbolUuid}:${pinNumber}` → index into `nets`. */
  pinNet: Map<string, number>
  /** Wire/label/junction uuid → index into `nets`. */
  itemNet: Map<string, number>
  sheetPinNet: Map<string, number>
  pins: PlacedPin[]
}

export class UnionFind {
  private readonly parent = new Map<string, string>()

  find(key: string): string {
    let root = this.parent.get(key) ?? key
    if (root !== key) {
      root = this.find(root)
      this.parent.set(key, root)
    } else if (!this.parent.has(key)) this.parent.set(key, key)
    return root
  }

  union(a: string, b: string): void {
    const rootA = this.find(a)
    const rootB = this.find(b)
    if (rootA !== rootB) this.parent.set(rootA, rootB)
  }
}

export function placedPins(schematic: KicadSchematic, symbol: SchSymbol): PlacedPin[] {
  const lib = schematic.libSymbols.get(symbol.libId)
  if (!lib) return []
  const pins: PlacedPin[] = []
  for (const drawing of drawingsFor(lib, symbol.unit, symbol.bodyStyle)) {
    for (const pin of drawing.pins) {
      pins.push({
        symbolUuid: symbol.uuid,
        reference: symbol.reference,
        number: pin.number,
        name: pin.name,
        electricalType: pin.electricalType,
        at: libToSchematic(symbol, pin.at),
        pin,
      })
    }
  }
  return pins
}

export function displayReference(schematic: KicadSchematic, symbol: SchSymbol): string {
  const lib = schematic.libSymbols.get(symbol.libId)
  return lib && lib.unitCount > 1
    ? `${symbol.reference}${unitSuffix(symbol.unit)}`
    : symbol.reference
}

export function busConductorAt(model: KicadSchematic) {
  const buses = model.wires.filter((w) => w.kind === 'bus')
  const copper = new UnionFind()
  for (const bus of buses)
    for (const point of bus.points) copper.union(bus.uuid, 'at:' + pointKey(point))
  const atBus = (point: Point) =>
    buses.filter((b) => b.points.slice(1).some((p, i) => onSegment(point, b.points[i], p)))
  for (const j of model.junctions)
    for (const bus of atBus(j.at)) copper.union(bus.uuid, 'at:' + pointKey(j.at))
  return (point: Point) => {
    const bus = atBus(point)[0]
    return bus ? copper.find(bus.uuid) : 'at:' + pointKey(point)
  }
}

/** A vector maps by position, a group by member. Resolve the driving name
 * before joining scalar labels. A page-local driver /D0 and a global D0
 * can coexist, even when both vectors are drawn on the same bus. */
export function resolveBusMembers(model: KicadSchematic, aliases = readBusAliases(model)) {
  const conductorAt = busConductorAt(model)
  const globals = new Set(model.labels.filter((l) => l.kind === 'global_label').map((l) => l.text))
  const locals = new Set(model.labels.filter((l) => l.kind !== 'global_label').map((l) => l.text))
  const connections = new UnionFind()
  const membersByName = new Map<string, { name: string; global: boolean; rank: number }>()
  for (const label of model.labels) {
    const members = busMembers(label.text, aliases)
    if (!members.length) continue
    const bus = conductorAt(label.at)
    const global = label.kind === 'global_label'
    for (const [i, { name, member }] of members.entries()) {
      const key = JSON.stringify([bus, label.text.endsWith(']') ? i : member])
      connections.union('name:' + name, key)
      const rank = global ? 0 : label.kind === 'label' ? 1 : 2
      if (rank < (membersByName.get(name)?.rank ?? Infinity))
        membersByName.set(name, { name, global, rank })
    }
  }
  const groups = new Map<string, Array<{ name: string; global: boolean; rank: number }>>()
  for (const member of membersByName.values()) {
    const id = connections.find('name:' + member.name)
    const group = groups.get(id) ?? []
    group.push(member)
    groups.set(id, group)
  }
  const drivers = new Map<string, { name: string; global: boolean; direct: boolean }>()
  for (const group of groups.values()) {
    group.sort((a, b) => a.rank - b.rank || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    const driver = group[0]
    // A global scalar on a secondary alias can drive the member. Never
    // short two independent global scalars through their vector aliases.
    const scalar = group.find(
      (m) => globals.has(m.name) && (driver.global || m.name !== driver.name),
    )
    const resolved = scalar ? { name: scalar.name, global: true } : driver
    for (const m of group) {
      // Explicit scalar labels bind to their own same-name global. That
      // binding does not change the identity of the whole vector.
      const direct = globals.has(m.name) && locals.has(m.name)
      drivers.set(m.name, { name: resolved.name, global: resolved.global, direct })
    }
  }
  return drivers
}

export function computeConnectivity(
  schematic: KicadSchematic,
  drivers = resolveBusMembers(schematic),
): SchematicConnectivity {
  const sets = new UnionFind()
  const wires = schematic.wires.filter((wire) => wire.kind === 'wire' && wire.points.length >= 2)
  const wireKey = (uuid: string, index: number): string => `wire:${uuid}:${index}`

  // Wires: each polyline is one conductor.
  for (const wire of wires) {
    wire.points.forEach((point, index) => {
      sets.union(wireKey(wire.uuid, index), pointKey(point))
      if (index > 0) sets.union(wireKey(wire.uuid, 0), wireKey(wire.uuid, index))
    })
  }

  /**
   * Joins a connection point to what sits exactly on it and, for labels and junctions, to any
   * wire passing through it. Pins and wire ends only connect at wire ends or junctions, as in
   * KiCad (a T without a junction stays unconnected).
   */
  const attachToWires = (point: Point, key: string, kind: 'junction' | 'label' | 'end'): void => {
    sets.union(key, pointKey(point))
    if (kind === 'end') return
    for (const wire of wires) {
      for (let index = 1; index < wire.points.length; index += 1) {
        if (onSegment(point, wire.points[index - 1], wire.points[index])) {
          sets.union(key, wireKey(wire.uuid, 0))
          break
        }
      }
    }
  }

  for (const junction of schematic.junctions)
    attachToWires(junction.at, `item:${junction.uuid}`, 'junction')
  for (const wire of wires) {
    attachToWires(wire.points[0], wireKey(wire.uuid, 0), 'end')
    attachToWires(wire.points[wire.points.length - 1], wireKey(wire.uuid, 0), 'end')
  }
  for (const label of schematic.labels) attachToWires(label.at, `item:${label.uuid}`, 'label')

  const pins: PlacedPin[] = []
  const pinKey = (pin: PlacedPin): string => `pin:${pin.symbolUuid}:${pin.number}`
  for (const symbol of schematic.symbols) {
    for (const pin of placedPins(schematic, symbol)) {
      pins.push(pin)
      attachToWires(pin.at, pinKey(pin), 'end')
    }
  }
  const sheetPinKeys: Array<{ key: string; name: string }> = []
  for (const sheet of schematic.sheets) {
    for (const pin of sheet.pins) {
      const key = `sheetpin:${sheet.uuid}:${pin.name}`
      sheetPinKeys.push({ key, name: `/${sheet.name}/${pin.name}` })
      attachToWires(pin.at, key, 'end')
    }
  }

  // Names: labels of one scope join every group that carries them.
  const named = new Map<string, string>()
  const nameRank = new Map<string, number>()
  const join = (key: string, scope: string, rank: number): void => {
    const anchor = `name:${scope}`
    sets.union(anchor, key)
    const root = sets.find(anchor)
    const label = scope.slice(scope.indexOf(':') + 1)
    if ((nameRank.get(root) ?? 99) > rank) {
      nameRank.set(root, rank)
      named.set(root, label)
    }
  }
  for (const symbol of schematic.symbols) {
    const lib = schematic.libSymbols.get(symbol.libId)
    if (!lib) continue
    for (const pin of pins.filter((candidate) => candidate.symbolUuid === symbol.uuid)) {
      // KiCad's SCH_PIN::IsGlobalPower(): a power-input pin that is hidden or on a power
      // symbol. Power symbols name the net by their Value, hidden pins by the pin name.
      // PWR_FLAG's pin is a power output, so it never joins nets by name.
      if (pin.electricalType !== 'power_in') continue
      if (lib.power) join(pinKey(pin), `global:${symbol.value}`, 0)
      else if (pin.pin.hidden) join(pinKey(pin), `global:${pin.name}`, 1)
    }
  }
  for (const label of schematic.labels) {
    if (label.kind === 'global_label') join(`item:${label.uuid}`, `global:${label.text}`, 0)
    else if (label.kind === 'label') join(`item:${label.uuid}`, `local:${label.text}`, 2)
    else join(`item:${label.uuid}`, `hier:${label.text}`, 3)
  }

  for (const [name, driver] of drivers) {
    if (driver.direct) {
      sets.union('name:local:' + name, 'name:global:' + name)
      sets.union('name:hier:' + name, 'name:global:' + name)
      continue
    }
    const conductor = 'bus:' + driver.name
    sets.union('name:local:' + name, conductor)
    sets.union('name:hier:' + name, conductor)
    if (driver.global) sets.union('name:global:' + driver.name, conductor)
    named.set(conductor, driver.name)
    nameRank.set(conductor, 1)
  }

  // Re-resolve names after all unions (roots move as groups merge).
  const nameOf = new Map<string, { name: string; rank: number }>()
  for (const [root, name] of named) {
    const finalRoot = sets.find(root)
    const rank = nameRank.get(root) ?? 99
    const current = nameOf.get(finalRoot)
    if (!current || rank < current.rank) nameOf.set(finalRoot, { name, rank })
  }
  for (const { key, name } of sheetPinKeys) {
    const root = sets.find(key)
    if (!nameOf.has(root)) nameOf.set(root, { name, rank: 4 })
  }

  const netIndex = new Map<string, number>()
  const nets: SchematicNet[] = []
  const netFor = (root: string): number => {
    let index = netIndex.get(root)
    if (index === undefined) {
      index = nets.length
      netIndex.set(root, index)
      const found = nameOf.get(root)
      nets.push({ name: found?.name ?? '', named: found !== undefined, pins: [], itemUuids: [] })
    }
    return index
  }

  const pinNet = new Map<string, number>()
  for (const pin of pins) {
    const index = netFor(sets.find(pinKey(pin)))
    const key = `${pin.symbolUuid}:${pin.number}`
    if (!pinNet.has(key)) {
      pinNet.set(key, index)
      nets[index].pins.push({
        reference: pin.reference,
        number: pin.number,
        name: pin.name,
        symbolUuid: pin.symbolUuid,
      })
    }
  }
  const itemNet = new Map<string, number>()
  for (const wire of wires) {
    const index = netFor(sets.find(wireKey(wire.uuid, 0)))
    itemNet.set(wire.uuid, index)
    nets[index].itemUuids.push(wire.uuid)
  }
  for (const item of [...schematic.junctions, ...schematic.labels]) {
    const index = netFor(sets.find(`item:${item.uuid}`))
    itemNet.set(item.uuid, index)
    nets[index].itemUuids.push(item.uuid)
  }

  for (const net of nets) {
    if (net.name) continue
    const real = net.pins
      .filter((pin) => !pin.reference.startsWith('#'))
      .sort((a, b) => a.reference.localeCompare(b.reference, undefined, { numeric: true }))
    const first = real[0]
    if (!first) {
      net.name = '（未命名）'
      continue
    }
    const pinLabel = first.name && first.name !== '~' ? first.name : `Pad${first.number}`
    net.name =
      real.length + net.itemUuids.length > 1
        ? `Net-(${first.reference}-${pinLabel})`
        : `unconnected-(${first.reference}-${pinLabel})`
  }
  const sheetPinNet = new Map(sheetPinKeys.map(({ key }) => [key, netFor(sets.find(key))]))
  return { nets, pinNet, itemNet, sheetPinNet, pins }
}
