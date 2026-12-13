/**
 * What changed between two versions of a schematic, by item uuid: used to highlight the
 * Agent's (or another program's) edits for review. An item counts as modified when the text of
 * its node differs.
 */
import type { KicadSchematic } from './kicad-schematic'
import type { SList } from './sexpr'

export interface SchematicDiff {
  added: string[]
  modified: string[]
  removed: string[]
}

function nodesByUuid(schematic: KicadSchematic, text: string): Map<string, string> {
  const map = new Map<string, string>()
  const add = (uuid: string, node: SList): void => {
    if (uuid) map.set(uuid, text.slice(node.start, node.end))
  }
  for (const item of [
    ...schematic.symbols,
    ...schematic.wires,
    ...schematic.busEntries,
    ...schematic.junctions,
    ...schematic.noConnects,
    ...schematic.labels,
    ...schematic.texts,
    ...schematic.sheets,
    ...schematic.graphics,
  ]) {
    add(item.uuid, item.node)
  }
  return map
}

export function diffSchematics(
  before: KicadSchematic,
  beforeText: string,
  after: KicadSchematic,
  afterText: string,
): SchematicDiff {
  const old = nodesByUuid(before, beforeText)
  const next = nodesByUuid(after, afterText)
  const diff: SchematicDiff = { added: [], modified: [], removed: [] }
  for (const [uuid, text] of next) {
    const previous = old.get(uuid)
    if (previous === undefined) diff.added.push(uuid)
    else if (previous !== text) diff.modified.push(uuid)
  }
  for (const uuid of old.keys()) if (!next.has(uuid)) diff.removed.push(uuid)
  return diff
}

/** The same comparison for boards: footprints, tracks, vias, zones and board graphics. */
export function diffBoards(
  before: import('./kicad-pcb').KicadBoard,
  beforeText: string,
  after: import('./kicad-pcb').KicadBoard,
  afterText: string,
): SchematicDiff {
  const map = (board: import('./kicad-pcb').KicadBoard, text: string): Map<string, string> => {
    const result = new Map<string, string>()
    for (const item of [
      ...board.footprints,
      ...board.tracks,
      ...board.vias,
      ...board.zones,
      ...board.graphics,
    ]) {
      if (item.uuid) result.set(item.uuid, text.slice(item.node.start, item.node.end))
    }
    return result
  }
  const old = map(before, beforeText)
  const next = map(after, afterText)
  const diff: SchematicDiff = { added: [], modified: [], removed: [] }
  for (const [uuid, text] of next) {
    const previous = old.get(uuid)
    if (previous === undefined) diff.added.push(uuid)
    else if (previous !== text) diff.modified.push(uuid)
  }
  for (const uuid of old.keys()) if (!next.has(uuid)) diff.removed.push(uuid)
  return diff
}
