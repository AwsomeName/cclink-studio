import type { KicadSchematic } from './kicad-schematic'
import { list, lists, str } from './sexpr'

// KiCad 10 Schematic Editor manual, "Buses". An entry is graphical. Electrical
// membership is established by the member label, in the scope of the bus label.
export interface BusMember {
  name: string
  member: string
}

export function busMembers(
  text: string,
  aliases: ReadonlyMap<string, string[]> = new Map(),
): BusMember[] {
  const vector = (token: string): string[] => {
    const match = /^(.+)\[(\d+)\.\.(\d+)\]$/.exec(token)
    if (!match) return []
    const lo = Math.min(+match[2], +match[3]),
      hi = Math.max(+match[2], +match[3])
    if (!Number.isSafeInteger(hi) || hi - lo >= 65536) return []
    return Array.from({ length: hi - lo + 1 }, (_, i) => match[1] + (lo + i))
  }
  const group = /^([^{}]*)\{([^{}]+)\}$/.exec(text)
  if (!group) return vector(text).map((name) => ({ name, member: name }))
  const prefix = group[1] ? group[1] + '.' : ''
  const tokens = group[2].match(/(?:\\.|"[^"]*"|[^\s\\"])+/g) ?? []
  const members = tokens
    .flatMap((word) => aliases.get(word) ?? [word])
    .flatMap((word) => {
      const token = word.replace(/\\ /g, ' ').replace(/^"(.*)"$/, '$1')
      const expanded = vector(token)
      return expanded.length ? expanded : [token]
    })
  return members.map((member) => ({ name: prefix + member, member }))
}

export function readBusAliases(model: KicadSchematic, aliases = new Map<string, string[]>()) {
  for (const alias of lists(model.root, 'bus_alias')) {
    const members = list(alias, 'members')
    if (members)
      aliases.set(
        str(alias, 1),
        members.items.slice(1).map((_, i) => str(members, i + 1)),
      )
  }
  return aliases
}
