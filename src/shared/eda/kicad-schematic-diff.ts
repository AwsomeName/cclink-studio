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
