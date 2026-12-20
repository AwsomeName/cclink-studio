/**
 * KiCad's design rules for a board (ADR 0054, P2), read from the same files KiCad uses: the
 * board setup in `<project>.kicad_pro` (`board.design_settings.rules`), its net classes and how
 * nets are assigned to them (`net_settings`), and custom rules in `<project>.kicad_dru`.
 *
 * Only what Studio can evaluate while routing is turned into rules here: clearance and track
 * width, with conditions on net class, net name, item type and layer. Everything else in a
 * `.kicad_dru` is listed in `unsupported`, so the view can say which rules only KiCad's DRC
 * checks (after saving) instead of silently ignoring them.
 */
import { list, lists, parseSexpr, str, type SList } from './sexpr'

export interface NetClassRules {
  name: string
  /** Lower number wins when a net matches several classes (Default is the last resort). */
  priority: number
  clearance: number
  trackWidth: number
  viaDiameter: number
  viaDrill: number
  diffPairWidth: number
  diffPairGap: number
  tuningProfile?: string
  diffPairViaGap: number
}

export interface BoardMinimums {
  clearance: number
  trackWidth: number
  copperEdgeClearance: number
  holeClearance: number
  holeToHole: number
  viaDiameter: number
  throughHoleDiameter: number
}

export type RuleItemType = 'track' | 'via' | 'pad' | 'zone' | 'edge' | 'hole'

/** One side of a rule check: the item being placed (A) or what it comes near (B). */
export interface RuleItem {
  type: RuleItemType
  net: string
  layer: string
}

type Condition = (a: RuleItem, b: RuleItem | null) => boolean

interface Constraint {
  kind: 'clearance' | 'track_width' | 'diff_pair_gap' | 'length' | 'diff_pair_uncoupled' | 'skew'
  min?: number
  opt?: number
  max?: number
}

export interface CustomRule {
  name: string
  layer: 'outer' | 'inner' | string | null
  condition: Condition
  constraints: Constraint[]
}

export interface BoardRules {
  explicitTrackMinimum?: number
  board: BoardMinimums
  useViaHeight?: boolean
  profiles?: Array<{
    name: string
    type: number
    layers: Array<{ layer: string; width: number; gap: number; delay: number }>
  }>
  classes: NetClassRules[]
  /** Explicit net → class assignments (written by KiCad from schematic directives). */
  assignments: Record<string, string>
  patterns: Array<{ netclass: string; pattern: string }>
  custom: CustomRule[]
  /** Custom rules (or parts of them) Studio does not check live, with the reason. */
  unsupported: string[]
}

const DEFAULT_CLASS: NetClassRules = {
  name: 'Default',
  priority: Number.MAX_SAFE_INTEGER,
  clearance: 0.2,
  trackWidth: 0.2,
  viaDiameter: 0.6,
  viaDrill: 0.3,
  diffPairWidth: 0.2,
  diffPairGap: 0.25,
  diffPairViaGap: 0.25,
}

const DEFAULT_MINIMUMS: BoardMinimums = {
  clearance: 0,
  trackWidth: 0.2,
  // KiCad 10's board setup without a project. An explicit zero overrides it.
  copperEdgeClearance: 0.5,
  holeClearance: 0.25,
  holeToHole: 0,
  viaDiameter: 0,
  throughHoleDiameter: 0,
}

const numberOr = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

/** Rules for a board whose project files are `projectJson` / `druText` (either may be null). */
export function parseBoardRules(projectJson: string | null, druText: string | null): BoardRules {
  let project: Record<string, unknown> = {}
  try {
    project = projectJson ? (JSON.parse(projectJson) as Record<string, unknown>) : {}
  } catch {
    project = {}
  }
  const settings = ((project.board as Record<string, unknown> | undefined)?.design_settings ??
    {}) as Record<string, unknown>
  const rules = (settings.rules ?? {}) as Record<string, unknown>
  const board: BoardMinimums = {
    clearance: numberOr(rules.min_clearance, DEFAULT_MINIMUMS.clearance),
    trackWidth: numberOr(rules.min_track_width, DEFAULT_MINIMUMS.trackWidth),
    copperEdgeClearance: numberOr(
      rules.min_copper_edge_clearance,
      DEFAULT_MINIMUMS.copperEdgeClearance,
    ),
    holeClearance: numberOr(rules.min_hole_clearance, DEFAULT_MINIMUMS.holeClearance),
    holeToHole: numberOr(rules.min_hole_to_hole, DEFAULT_MINIMUMS.holeToHole),
    viaDiameter: numberOr(rules.min_via_diameter, DEFAULT_MINIMUMS.viaDiameter),
    throughHoleDiameter: numberOr(
      rules.min_through_hole_diameter,
      DEFAULT_MINIMUMS.throughHoleDiameter,
    ),
  }
  const netSettings = (project.net_settings ?? {}) as Record<string, unknown>
  const classes: NetClassRules[] = (
    Array.isArray(netSettings.classes) ? netSettings.classes : []
  ).map((raw: Record<string, unknown>) => ({
    name: String(raw.name ?? 'Default'),
    priority: numberOr(raw.priority, raw.name === 'Default' ? DEFAULT_CLASS.priority : 0),
    clearance: numberOr(raw.clearance, DEFAULT_CLASS.clearance),
    trackWidth: numberOr(raw.track_width, DEFAULT_CLASS.trackWidth),
    viaDiameter: numberOr(raw.via_diameter, DEFAULT_CLASS.viaDiameter),
    viaDrill: numberOr(raw.via_drill, DEFAULT_CLASS.viaDrill),
    tuningProfile: typeof raw.tuning_profile === 'string' ? raw.tuning_profile : undefined,
    diffPairWidth: numberOr(raw.diff_pair_width, DEFAULT_CLASS.diffPairWidth),
    diffPairGap: numberOr(raw.diff_pair_gap, DEFAULT_CLASS.diffPairGap),
    diffPairViaGap: numberOr(raw.diff_pair_via_gap, DEFAULT_CLASS.diffPairViaGap),
  }))
  if (!classes.some((item) => item.name === 'Default')) classes.push({ ...DEFAULT_CLASS })
  const assignments: Record<string, string> = {}
  const rawAssignments = netSettings.netclass_assignments
  if (rawAssignments && typeof rawAssignments === 'object') {
    for (const [net, value] of Object.entries(rawAssignments as Record<string, unknown>)) {
      // KiCad 8+ writes a list (a net may have several classes); older files a string.
      const first = Array.isArray(value) ? value[0] : value
      if (typeof first === 'string') assignments[net] = first
    }
  }
  const patterns = (
    Array.isArray(netSettings.netclass_patterns) ? netSettings.netclass_patterns : []
  )
    .filter((item: Record<string, unknown>) => typeof item.pattern === 'string')
    .map((item: Record<string, unknown>) => ({
      netclass: String(item.netclass),
      pattern: String(item.pattern),
    }))
  const { custom, unsupported } = druText
    ? parseCustomRules(druText)
    : { custom: [], unsupported: [] }
  const tuning = (project.tuning_profiles ?? {}) as Record<string, unknown>
  const entries = tuning.tuning_profiles_impedance_geometric
  const profiles: BoardRules['profiles'] = Array.isArray(entries)
    ? entries
        .filter((p) => p && typeof p.profile_name === 'string' && Array.isArray(p.layer_entries))
        .map((p) => ({
          name: p.profile_name,
          type: p.type,
          layers: p.layer_entries
            .filter((e: Record<string, unknown>) => e && typeof e.signal_layer === 'string')
            .map((e: Record<string, unknown>) => ({
              layer: String(e.signal_layer),
              width: numberOr(e.width, 0) / 1e6,
              gap: numberOr(e.diff_pair_gap, 0) / 1e6,
              delay: numberOr(e.delay, 0),
            })),
        }))
    : []
  return bindRules({
    board,
    explicitTrackMinimum: numberOr(rules.min_track_width, 0),
    classes,
    assignments,
    patterns,
    custom,
    unsupported,
    profiles,
    useViaHeight: rules.use_height_for_length_calcs !== false,
  })
}

/** KiCad wildcard match (`*`, `?`), case-insensitive as KiCad's net class patterns are. */
export function wildcardMatch(pattern: string, value: string): boolean {
  const expression = new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.')}$`,
    'i',
  )
  return expression.test(value)
}

/**
 * The classes a net belongs to, best first: explicit assignment, then matching patterns, by
 * class priority; Default last. KiCad combines them field by field in this order.
 */
export function netClassesOf(rules: BoardRules, net: string): NetClassRules[] {
  const names = new Set<string>()
  if (rules.assignments[net]) names.add(rules.assignments[net])
  for (const { netclass, pattern } of rules.patterns) {
    if (wildcardMatch(pattern, net)) names.add(netclass)
  }
  const found = rules.classes
    .filter((item) => names.has(item.name) && item.name !== 'Default')
    .sort((a, b) => a.priority - b.priority)
  const fallback = rules.classes.find((item) => item.name === 'Default') ?? DEFAULT_CLASS
  return [...found, fallback]
}

/** The net's effective class: its best matching class (Default when none). */
export function netClassOf(rules: BoardRules, net: string): NetClassRules {
  return net
    ? netClassesOf(rules, net)[0]
    : (rules.classes.find((c) => c.name === 'Default') ?? DEFAULT_CLASS)
}

const isOuter = (layer: string): boolean => layer === 'F.Cu' || layer === 'B.Cu'

function layerMatches(rule: CustomRule, layer: string): boolean {
  if (!rule.layer) return true
  if (rule.layer === 'outer') return isOuter(layer)
  if (rule.layer === 'inner') return /^In\d+\.Cu$/.test(layer)
  return rule.layer === layer
}

/** The last matching custom rule with this constraint (later rules in the file win, as in KiCad). */
function customConstraint(
  rules: BoardRules,
  kind: Constraint['kind'],
  a: RuleItem,
  b: RuleItem | null,
): { rule: CustomRule; constraint: Constraint } | null {
  for (let index = rules.custom.length - 1; index >= 0; index -= 1) {
    const rule = rules.custom[index]
    const constraint = rule.constraints.find((item) => item.kind === kind)
    if (!constraint || !layerMatches(rule, a.layer)) continue
    // A rule may be written from either item's point of view.
    if (rule.condition(a, b) || (b && rule.condition(b, a))) return { rule, constraint }
  }
  return null
}

export interface RuleValue {
  value: number
  /** Where the value comes from, for the user ("网络类 POWER", "规则 hv_clearance"). */
  source: string
}

/** BOARD::MatchDpSuffix allows trailing bus indices and underscores. */
export function otherPolarity(net: string): string | null {
  const m = /^(.*?)([PN+-])([0-9_]*)$/.exec(net)
  return m ? m[1] + { P: 'N', N: 'P', '+': '-', '-': '+' }[m[2]] + m[3] : null
}

/** Required copper clearance between `a` and `b` (KiCad: the larger of both sides' rules). */
export function clearanceBetween(rules: BoardRules, a: RuleItem, b: RuleItem): RuleValue {
  if (b.type === 'edge') {
    return { value: rules.board.copperEdgeClearance, source: '板设置：铜到板边' }
  }
  if (b.type === 'hole') {
    return { value: rules.board.holeClearance, source: '板设置：铜到孔' }
  }
  const custom = customConstraint(rules, 'clearance', a, b)
  if (custom?.constraint.min !== undefined) {
    const value = Math.max(custom.constraint.min, rules.board.clearance)
    return { value, source: `规则 ${custom.rule.name}` }
  }
  const classA = netClassOf(rules, a.net)
  const classB = netClassOf(rules, b.net)
  const best = classA.clearance >= classB.clearance ? classA : classB
  if (a.net && otherPolarity(a.net) === b.net && classA.name === classB.name) {
    const entry = rules.profiles
      ?.find((p) => p.type === 1 && p.name === classA.tuningProfile)
      ?.layers.find((l) => l.layer === a.layer && l.gap > 0)
    const gap = entry?.gap ?? classA.diffPairGap
    if (gap < best.clearance)
      return { value: Math.max(rules.board.clearance, gap), source: `差分对 ${classA.name}` }
  }
  if (best.clearance >= rules.board.clearance) {
    return { value: best.clearance, source: `网络类 ${best.name}` }
  }
  return { value: rules.board.clearance, source: '板设置：最小间距' }
}

/** Track width for a net on a layer: the width to use, and the allowed range. */
export function trackWidthFor(
  rules: BoardRules,
  net: string,
  layer: string,
): {
  width: number
  min: number
  max: number
  source: string
  minSource: string
  maxSource: string
} {
  const item: RuleItem = { type: 'track', net, layer }
  const custom = customConstraint(rules, 'track_width', item, null)
  const netclass = netClassOf(rules, net)
  const min = custom?.constraint.min ?? rules.board.trackWidth
  const max = custom?.constraint.max ?? Number.POSITIVE_INFINITY
  const width = custom?.constraint.opt ?? netclass.trackWidth
  return {
    width: Math.min(Math.max(width, min, rules.explicitTrackMinimum ?? 0), max),
    min,
    max,
    minSource:
      custom?.constraint.min !== undefined ? `规则 ${custom.rule.name}` : '板设置：最小线宽',
    maxSource: custom ? `规则 ${custom.rule.name}` : '板设置：最大线宽',
    source:
      custom?.constraint.opt !== undefined ? `规则 ${custom.rule.name}` : `网络类 ${netclass.name}`,
  }
}

/** Native DRC length, skew and differential coupling limits. A missing rule
 * leaves the target unset. In particular target_impedance is never a length. */
export function netConstraint(
  rules: BoardRules,
  net: string,
  layer: string,
  kind: 'length' | 'skew' | 'diff_pair_uncoupled' | 'diff_pair_gap',
) {
  const match = customConstraint(rules, kind, { type: 'track', net, layer }, null)
  return match ? { ...match.constraint, source: match.rule.name } : null
}

export function pairDimensions(rules: BoardRules, net: string, layer: string) {
  const nc = netClassOf(rules, net)
  const profile = rules.profiles?.find((p) => p.type === 1 && p.name === nc.tuningProfile)
  const entry = profile?.layers.find((l) => l.layer === layer && l.gap > 0 && l.width > 0)
  const width = customConstraint(
    rules,
    'track_width',
    { type: 'track', net, layer },
    null,
  )?.constraint
  const gap = netConstraint(rules, net, layer, 'diff_pair_gap')
  const bounded = (
    value: number,
    limits: { min?: number; max?: number } | null | undefined,
    min: number,
  ) => Math.min(limits?.max ?? Infinity, Math.max(min, limits?.min ?? 0, value))
  return {
    width: bounded(
      width?.opt ?? entry?.width ?? nc.diffPairWidth,
      width,
      entry || width?.min !== undefined
        ? (rules.explicitTrackMinimum ?? 0)
        : rules.board.trackWidth,
    ),
    gap: bounded(gap?.opt ?? entry?.gap ?? nc.diffPairGap, gap, rules.board.clearance),
    viaSize: nc.viaDiameter,
    viaDrill: nc.viaDrill,
    viaGap: nc.diffPairViaGap,
    profile: entry ? profile?.name : undefined,
  }
}

// ---------- .kicad_dru ----------

/** Millimetres from a KiCad rule value (`0.2mm`, `8mil`, `0.2`). */
function lengthOf(value: string): number | undefined {
  const match = /^(-?[\d.]+)\s*(mm|mil|in|um)?$/i.exec(value.trim())
  if (!match) return undefined
  const number = Number(match[1])
  const unit = (match[2] ?? 'mm').toLowerCase()
  return unit === 'mil'
    ? number * 0.0254
    : unit === 'in'
      ? number * 25.4
      : unit === 'um'
        ? number / 1000
        : number
}

const SUPPORTED_CONSTRAINTS = new Set([
  'clearance',
  'track_width',
  'diff_pair_gap',
  'length',
  'diff_pair_uncoupled',
  'skew',
])

export function parseCustomRules(text: string): { custom: CustomRule[]; unsupported: string[] } {
  const custom: CustomRule[] = []
  const unsupported: string[] = []
  let root: SList
  try {
    // A .kicad_dru is a sequence of top-level lists; wrap it to read them together.
    root = parseSexpr(`(rules\n${text.replace(/^\s*#.*$/gm, '')}\n)`)
  } catch {
    return { custom, unsupported: ['自定义规则文件（.kicad_dru）无法读取，全部由 KiCad DRC 检查'] }
  }
  for (const node of lists(root, 'rule')) {
    const name = str(node, 1)
    const conditionText = lists(node, 'condition')
      .map((item) => str(item, 1))
      .join(' && ')
    const constraints: Constraint[] = []
    const skipped: string[] = []
    for (const item of lists(node, 'constraint')) {
      const kind = str(item, 1)
      if (!SUPPORTED_CONSTRAINTS.has(kind)) {
        skipped.push(kind)
        continue
      }
      const read = (key: string): number | undefined => {
        const value = list(item, key)
        return value ? lengthOf(str(value, 1)) : undefined
      }
      constraints.push({
        kind: kind as Constraint['kind'],
        min: read('min'),
        opt: read('opt'),
        max: read('max'),
      })
    }
    const condition = conditionText ? compileCondition(conditionText) : () => true
    if (!condition) {
      unsupported.push(`规则 ${name}：条件“${conditionText}”Studio 无法实时判断`)
      continue
    }
    if (skipped.length) unsupported.push(`规则 ${name}：${skipped.join('、')} 不实时检查`)
    if (constraints.length) {
      const layer = list(node, 'layer')
      custom.push({ name, layer: layer ? str(layer, 1) : null, condition, constraints })
    }
  }
  return { custom, unsupported }
}

/**
 * Compiles the subset of KiCad's rule condition language Studio evaluates:
 * `A.NetClass`, `A.NetName`, `A.Type`, `A.Layer` (and `B.`) compared with `==` / `!=` to a quoted
 * wildcard or to the other item's property, joined by `&&`, `||`, `!` and parentheses.
 * Returns null for anything else (function calls such as `intersectsArea`, other properties).
 */
export function compileCondition(text: string): Condition | null {
  const tokens = text.match(/\s*(&&|\|\||!=|==|!|\(|\)|'[^']*'|[AB]\.\w+)\s*/g)
  if (!tokens || tokens.join('').replace(/\s+/g, '') !== text.replace(/\s+/g, '')) return null
  const items = tokens.map((token) => token.trim())
  let index = 0
  type Node = (a: RuleItem, b: RuleItem | null) => boolean
  const TYPES: Record<string, RuleItemType[]> = {
    track: ['track'],
    via: ['via'],
    pad: ['pad'],
    zone: ['zone'],
  }
  const property = (token: string): ((a: RuleItem, b: RuleItem | null) => string | null) | null => {
    const [side, name] = token.split('.')
    const pick = (a: RuleItem, b: RuleItem | null): RuleItem | null => (side === 'A' ? a : b)
    const read = (item: RuleItem): string | null => {
      switch (name) {
        case 'NetName':
          return item.net
        case 'Layer':
          return item.layer
        case 'Type':
          return item.type === 'track'
            ? 'Track'
            : item.type === 'via'
              ? 'Via'
              : item.type === 'pad'
                ? 'Pad'
                : item.type === 'zone'
                  ? 'Zone'
                  : item.type
        default:
          return null
      }
    }
    if (name === 'NetClass') return null // resolved per comparison below
    if (!['NetName', 'Layer', 'Type'].includes(name)) return null
    return (a, b) => {
      const item = pick(a, b)
      return item ? read(item) : null
    }
  }
  // NetClass comparisons need the rules; conditions get them through a closure set at check time.
  let classesOf: (net: string) => string[] = () => []
  const comparison = (): Node | null => {
    const left = items[index++]
    const operator = items[index++]
    const right = items[index++]
    if (!left || !/^[AB]\.\w+$/.test(left) || (operator !== '==' && operator !== '!=') || !right)
      return null
    const negate = operator === '!='
    const [side, name] = left.split('.')
    if (name === 'NetClass') {
      if (!right.startsWith("'")) return null
      const pattern = right.slice(1, -1)
      return (a, b) => {
        const item = side === 'A' ? a : b
        if (!item) return false
        const match = classesOf(item.net).some((value) => wildcardMatch(pattern, value))
        return negate ? !match : match
      }
    }
    const readLeft = property(left)
    if (!readLeft) return null
    if (right.startsWith("'")) {
      const pattern = right.slice(1, -1)
      if (name === 'Type' && !TYPES[pattern.toLowerCase()]) return null
      return (a, b) => {
        const value = readLeft(a, b)
        if (value === null) return false
        const match = wildcardMatch(pattern, value)
        return negate ? !match : match
      }
    }
    const readRight = property(right)
    if (!readRight) return null
    return (a, b) => {
      const l = readLeft(a, b)
      const r = readRight(a, b)
      if (l === null || r === null) return false
      return negate ? l !== r : l === r
    }
  }
  const primary = (): Node | null => {
    if (items[index] === '!') {
      index += 1
      const inner = primary()
      return inner ? (a, b) => !inner(a, b) : null
    }
    if (items[index] === '(') {
      index += 1
      const inner = or()
      if (items[index++] !== ')') return null
      return inner
    }
    return comparison()
  }
  const and = (): Node | null => {
    let left = primary()
    while (left && items[index] === '&&') {
      index += 1
      const right = primary()
      if (!right) return null
      const l = left
      left = (a, b) => l(a, b) && right(a, b)
    }
    return left
  }
  const or = (): Node | null => {
    let left = and()
    while (left && items[index] === '||') {
      index += 1
      const right = and()
      if (!right) return null
      const l = left
      left = (a, b) => l(a, b) || right(a, b)
    }
    return left
  }
  const compiled = or()
  if (!compiled || index !== items.length) return null
  const condition = compiled as Condition & {
    bindClasses?: (fn: (net: string) => string[]) => void
  }
  condition.bindClasses = (fn) => {
    classesOf = fn
  }
  return condition
}

/** Lets custom rule conditions see net classes (`A.NetClass`) of these rules. */
export function bindRules(rules: BoardRules): BoardRules {
  for (const rule of rules.custom) {
    const condition = rule.condition as Condition & {
      bindClasses?: (fn: (net: string) => string[]) => void
    }
    condition.bindClasses?.((net) => netClassesOf(rules, net).map((item) => item.name))
  }
  return rules
}
