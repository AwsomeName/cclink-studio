export const MAX_PART_LINKS_PER_MESSAGE = 200

export interface IndexedDrawingSource {
  path: string
  fileName: string
  documentKind: 'schematic' | 'pcb'
  isOpenTab: boolean
  /** 0 is most recent / primary open tab; undefined if not open. */
  openTabRank?: number
  isDirectlyMountedFile: boolean
  projectPath?: string
  projectOrder?: number
}

export interface PartCandidate {
  designator: string
  comment?: string
  footprint?: string
  side: 'top' | 'bottom' | 'unknown'
  partId?: number
  partCount?: number
  path: string
  fileName: string
  documentKind: 'schematic' | 'pcb'
  isOpenTab: boolean
  openTabRank?: number
  isDirectlyMountedFile: boolean
  projectPath?: string
  projectOrder?: number
}

export interface ResolvedPartMatch {
  /** Normalized lookup key (e.g. "U6", "LW2"). */
  normalizedKey: string
  /** Deterministically ordered candidates (highest priority first). */
  candidates: PartCandidate[]
  /**
   * Decision D-1: true only when the active drawing tab does NOT contain this part AND the top two
   * candidates share the exact same priority bucket (e.g. two unopened .SchDoc files from different folders).
   */
  requiresDisambiguation: boolean
}

export interface DrawingPartCatalog {
  /** Case-insensitive lookup for standard designators containing digits (e.g. "U6" -> entries). */
  byUpperKey: ReadonlyMap<string, readonly PartCandidate[]>
  /** Case-sensitive lookup for pure-letter designators (if any non-stopword ones exist). */
  byExactAlphaKey: ReadonlyMap<string, readonly PartCandidate[]>
  /** Normalized uppercase pin names across indexed schematics (for FB1/SW1 pin-vs-part collision guard). */
  pinNamesUpper: ReadonlySet<string>
  totalDocuments: number
  totalParts: number
}

export const EMPTY_DRAWING_PART_CATALOG: DrawingPartCatalog = {
  byUpperKey: new Map(),
  byExactAlphaKey: new Map(),
  pinNamesUpper: new Set(),
  totalDocuments: 0,
  totalParts: 0,
}

const PURE_LETTER_STOPWORDS = new Set([
  'A',
  'I',
  'IN',
  'ON',
  'OR',
  'AT',
  'TO',
  'BY',
  'OF',
  'AS',
  'IS',
  'IT',
  'IF',
  'NO',
  'DO',
  'GO',
  'SO',
  'UP',
  'OK',
  'ID',
  'UI',
  'AI',
  'OS',
  'IC',
  'IO',
  'DC',
  'AC',
  'EN',
  'FB',
  'LX',
  'SW',
  'NC',
  'TX',
  'RX',
  'CS',
  'CK',
  'DP',
  'DM',
  'CC',
  'GND',
  'AGND',
  'PGND',
  'DGND',
  'VCC',
  'VDD',
  'VSS',
  'VEE',
  'VBUS',
  'VBAT',
  'VIN',
  'VOUT',
  'VREF',
  'USB',
  'LED',
  'PWR',
  'KEY',
  'RST',
  'CLK',
  'SDA',
  'SCL',
  'MOSI',
  'MISO',
  'SCLK',
  'UART',
  'GPIO',
  'PWM',
  'ADC',
  'DAC',
  'I2C',
  'SPI',
  'PMIC',
  'LDO',
  'BUCK',
  'MCU',
  'CPU',
  'GPU',
  'PCB',
  'SCH',
  'BOM',
  'CAD',
  'PDF',
  'SVG',
  'PNG',
  'JPG',
  'LCD',
  'OLED',
  'MIPI',
  'HDMI',
  'TYPEC',
  'AUDIO',
  'POWER',
  'TOP',
  'BOTTOM',
])

/** Converts full-width ASCII digits/letters (U+FF10..FF5A) to half-width ASCII. */
export function toHalfWidthAscii(raw: string): string {
  let changed = false
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (
      (code >= 0xff10 && code <= 0xff19) ||
      (code >= 0xff21 && code <= 0xff3a) ||
      (code >= 0xff41 && code <= 0xff5a)
    ) {
      out += String.fromCharCode(code - 0xfee0)
      changed = true
    } else {
      out += raw[i]
    }
  }
  return changed ? out : raw
}

const STANDARD_ALNUM_DESIGNATOR = /^[A-Za-z]+\d+[A-Za-z]?$/
const EXTENDED_ALNUM_DESIGNATOR = /^[A-Za-z]+[A-Za-z0-9]*\d+[A-Za-z0-9]*$/
const PURE_ALPHA_DESIGNATOR = /^[A-Za-z]{2,8}$/

export function classifyDesignatorKey(
  raw: string,
): { kind: 'alnum'; key: string } | { kind: 'alpha'; key: string } | null {
  const half = toHalfWidthAscii(raw.trim())
  if (!half || half.length > 32) return null
  if (STANDARD_ALNUM_DESIGNATOR.test(half) || EXTENDED_ALNUM_DESIGNATOR.test(half)) {
    return { kind: 'alnum', key: half.toUpperCase() }
  }
  if (PURE_ALPHA_DESIGNATOR.test(half)) {
    if (PURE_LETTER_STOPWORDS.has(half.toUpperCase())) return null
    return { kind: 'alpha', key: half }
  }
  return null
}

function multiPartLetterSuffix(partId: number | undefined): string | null {
  if (!partId || partId < 1 || partId > 26) return null
  return String.fromCharCode(64 + partId)
}

export function buildDrawingPartCatalog(
  documents: ReadonlyArray<{
    source: IndexedDrawingSource
    parts: ReadonlyArray<{
      designator: string
      comment?: string
      footprint?: string
      side: 'top' | 'bottom' | 'unknown'
      partId?: number
      partCount?: number
    }>
    pinNames?: readonly string[]
  }>,
): DrawingPartCatalog {
  if (documents.length === 0) return EMPTY_DRAWING_PART_CATALOG

  const byUpper = new Map<string, PartCandidate[]>()
  const byExactAlpha = new Map<string, PartCandidate[]>()
  const pinNamesUpper = new Set<string>()
  let totalParts = 0

  const addEntry = (map: Map<string, PartCandidate[]>, key: string, entry: PartCandidate): void => {
    const bucket = map.get(key)
    if (!bucket) {
      map.set(key, [entry])
      return
    }
    if (
      bucket.some(
        (existing) =>
          existing.path === entry.path &&
          existing.designator === entry.designator &&
          existing.partId === entry.partId,
      )
    ) {
      return
    }
    bucket.push(entry)
  }

  for (const doc of documents) {
    for (const pin of doc.pinNames ?? []) {
      const normalized = toHalfWidthAscii(pin.trim()).toUpperCase()
      if (normalized) pinNamesUpper.add(normalized)
    }
    for (const part of doc.parts) {
      const classified = classifyDesignatorKey(part.designator)
      if (!classified) continue
      totalParts++
      const candidate: PartCandidate = {
        designator: part.designator,
        ...(part.comment ? { comment: part.comment } : {}),
        ...(part.footprint ? { footprint: part.footprint } : {}),
        side: part.side,
        ...(part.partId ? { partId: part.partId } : {}),
        ...(part.partCount ? { partCount: part.partCount } : {}),
        path: doc.source.path,
        fileName: doc.source.fileName,
        documentKind: doc.source.documentKind,
        isOpenTab: doc.source.isOpenTab,
        ...(doc.source.openTabRank !== undefined ? { openTabRank: doc.source.openTabRank } : {}),
        isDirectlyMountedFile: doc.source.isDirectlyMountedFile,
        ...(doc.source.projectPath ? { projectPath: doc.source.projectPath } : {}),
        ...(doc.source.projectOrder !== undefined
          ? { projectOrder: doc.source.projectOrder }
          : {}),
      }

      if (classified.kind === 'alnum') {
        addEntry(byUpper, classified.key, candidate)
        // Multi-part symbols: support both U3A -> exact sub-part and U3 -> base designator.
        if (part.partCount && part.partCount > 1) {
          const suffix = multiPartLetterSuffix(part.partId)
          if (suffix && /\d$/.test(classified.key)) {
            addEntry(byUpper, `${classified.key}${suffix}`, candidate)
          } else {
            const stripped = classified.key.match(/^([A-Z]+\d+)([A-Z])$/)
            if (stripped) {
              addEntry(byUpper, stripped[1], candidate)
            }
          }
        } else {
          const stripped = classified.key.match(/^([A-Z]+\d+)([A-Z])$/)
          if (stripped && part.partId && part.partId > 1) {
            addEntry(byUpper, stripped[1], candidate)
          }
        }
      } else {
        addEntry(byExactAlpha, classified.key, candidate)
      }
    }
  }

  return {
    byUpperKey: byUpper,
    byExactAlphaKey: byExactAlpha,
    pinNamesUpper,
    totalDocuments: documents.length,
    totalParts,
  }
}

export interface PartRankingContext {
  /** Currently visible drawing path in the active editor group, if it is an Altium drawing. */
  activeDrawingPath?: string | null
  /** All open Altium drawing tab paths in the current workspace (for sibling directory affinity). */
  openDrawingPaths?: readonly string[]
  /** File or directory paths attached to the specific message turn (`message.resources`). */
  messageResourcePaths?: readonly string[]
}

function sharedDirectoryDepth(pathA: string, pathB: string): number {
  const segA = pathA.replace(/\\/g, '/').split('/').slice(0, -1)
  const segB = pathB.replace(/\\/g, '/').split('/').slice(0, -1)
  const len = Math.min(segA.length, segB.length)
  let shared = 0
  for (let i = 0; i < len; i++) {
    if (segA[i] !== segB[i]) break
    shared++
  }
  return shared
}

function matchesResourceScope(filePath: string, resourcePaths: readonly string[]): number {
  let best = 0
  for (const res of resourcePaths) {
    if (filePath === res) return 2
    if (filePath.startsWith(`${res.replace(/\/+$/, '')}/`)) best = Math.max(best, 1)
  }
  return best
}

interface CandidatePriorityScore {
  tier: number
  kindRank: number
  affinityDepth: number
  inProjectRank: number
  openRank: number
  projectOrder: number
}

function scoreCandidate(
  candidate: PartCandidate,
  context: PartRankingContext,
): CandidatePriorityScore {
  const activePath = context.activeDrawingPath ?? null
  const kindRank = candidate.documentKind === 'schematic' ? 0 : 1
  const msgMatch = matchesResourceScope(candidate.path, context.messageResourcePaths ?? [])
  const openPaths = context.openDrawingPaths ?? (activePath ? [activePath] : [])
  const affinityDepth = openPaths.reduce(
    (best, openPath) => Math.max(best, sharedDirectoryDepth(candidate.path, openPath)),
    0,
  )

  let tier = 5
  if (activePath && candidate.path === activePath) {
    tier = 1
  } else if (msgMatch === 2) {
    tier = 2
  } else if (candidate.isOpenTab) {
    tier = 3
  } else if (candidate.isDirectlyMountedFile) {
    tier = 4
  } else if (msgMatch === 1) {
    tier = 4.5
  }

  return {
    tier,
    kindRank,
    affinityDepth,
    inProjectRank: candidate.projectOrder !== undefined ? 0 : 1,
    openRank: candidate.openTabRank ?? 999,
    projectOrder: candidate.projectOrder ?? 999,
  }
}

function compareScores(
  a: CandidatePriorityScore,
  b: CandidatePriorityScore,
  candA: PartCandidate,
  candB: PartCandidate,
): number {
  if (a.tier !== b.tier) return a.tier - b.tier
  if (a.affinityDepth !== b.affinityDepth) return b.affinityDepth - a.affinityDepth
  if (a.kindRank !== b.kindRank) return a.kindRank - b.kindRank
  if (a.inProjectRank !== b.inProjectRank) return a.inProjectRank - b.inProjectRank
  if (a.openRank !== b.openRank) return a.openRank - b.openRank
  if (
    candA.projectPath &&
    candA.projectPath === candB.projectPath &&
    a.projectOrder !== b.projectOrder
  ) {
    return a.projectOrder - b.projectOrder
  }
  if ((candA.partId ?? 0) !== (candB.partId ?? 0)) {
    return (candA.partId ?? 0) - (candB.partId ?? 0)
  }
  return candA.path.localeCompare(candB.path)
}

export function resolvePartToken(
  rawToken: string,
  catalog: DrawingPartCatalog,
  context: PartRankingContext = {},
): ResolvedPartMatch | null {
  if (catalog.totalParts === 0) return null
  const classified = classifyDesignatorKey(rawToken)
  if (!classified) return null

  const rawCandidates =
    classified.kind === 'alnum'
      ? catalog.byUpperKey.get(classified.key)
      : catalog.byExactAlphaKey.get(classified.key)
  if (!rawCandidates || rawCandidates.length === 0) return null

  const scored = rawCandidates.map((candidate) => ({
    candidate,
    score: scoreCandidate(candidate, context),
  }))
  scored.sort((left, right) =>
    compareScores(left.score, right.score, left.candidate, right.candidate),
  )

  const candidates = scored.map((entry) => entry.candidate)
  let requiresDisambiguation = false
  if (candidates.length >= 2 && scored[0].score.tier > 1) {
    const top = scored[0].score
    const second = scored[1].score
    // Ambiguous only when top two share the exact same tier, directory affinity, document kind,
    // and project membership status (e.g. two distinct unopened .SchDoc projects or multi-part U3).
    requiresDisambiguation =
      top.tier === second.tier &&
      top.affinityDepth === second.affinityDepth &&
      top.kindRank === second.kindRank &&
      top.inProjectRank === second.inProjectRank &&
      top.openRank === second.openRank &&
      (!scored[0].candidate.projectPath ||
        scored[0].candidate.projectPath !== scored[1].candidate.projectPath ||
        top.projectOrder === second.projectOrder ||
        (scored[0].candidate.partId !== undefined && scored[1].candidate.partId !== undefined))
  }

  return {
    normalizedKey: classified.key,
    candidates,
    requiresDisambiguation,
  }
}

function isTokenCharCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    (code >= 0xff10 && code <= 0xff19) || // ０-９
    (code >= 0xff21 && code <= 0xff3a) || // Ａ-Ｚ
    (code >= 0xff41 && code <= 0xff5a) // ａ-ｚ
  )
}

function isBlockingBoundaryCode(code: number): boolean {
  return isTokenCharCode(code) || code === 95 || code === 0xff3f // '_' or '＿'
}

function extractLeadingAlnum(text: string): string | null {
  let end = 0
  while (end < text.length && isTokenCharCode(text.charCodeAt(end))) end++
  return end > 0 ? text.slice(0, end) : null
}

function extractTrailingAlnum(text: string): string | null {
  let start = text.length
  while (start > 0 && isTokenCharCode(text.charCodeAt(start - 1))) start--
  return start < text.length ? text.slice(start) : null
}

function isKnownComponentToken(token: string, catalog: DrawingPartCatalog): boolean {
  const classified = classifyDesignatorKey(token)
  if (!classified) return false
  return classified.kind === 'alnum'
    ? catalog.byUpperKey.has(classified.key)
    : catalog.byExactAlphaKey.has(classified.key)
}

const PIN_BEFORE_PATTERN =
  /(?:引脚|管脚|焊盘|脚|\bpin|\bch\d*|通道|送回|反馈)\s*$/iu
const CHANNEL_CLAUSE_BEFORE_PATTERN =
  /第[一二三四五六七八九十\d]+路[：:\s][^。；;|\n]{0,18}$/u
const CHIP_POSSESSIVE_PIN_BEFORE = /[A-Za-z]+\d+\s*的\s*$/u
const PIN_AFTER_PATTERN =
  /^\s*(?:引脚|管脚|反馈脚|反馈端|开关脚|使能脚|电源脚|脚(?![A-Za-z0-9])|\bpin\b)/iu
const COORD_LEFT_PATTERN = /([A-Za-z０-９Ａ-Ｚａ-ｚ][A-Za-z0-9０-９Ａ-Ｚａ-ｚ]{1,9})\s*[、/,，&]\s*$/u
const COORD_RIGHT_PATTERN = /^\s*[、/,，&]\s*([A-Za-z０-９Ａ-Ｚａ-ｚ][A-Za-z0-9０-９Ａ-Ｚａ-ｚ]{1,9})/u

/**
 * Second defense line (Product Logic 3.3.D):
 * When a designator like `FB1` (ferrite bead) collides with a schematic IC pin name `FB1`,
 * downgrade to plain text if the surrounding clause talks about IC pins or coordinates with a non-part pin (`LX1、FB1`).
 */
export function isLikelyPinCollisionContext(
  fullText: string,
  start: number,
  end: number,
  normalizedKey: string,
  catalog: DrawingPartCatalog,
): boolean {
  if (!catalog.pinNamesUpper.has(normalizedKey.toUpperCase())) return false

  const lineStart = Math.max(0, fullText.lastIndexOf('\n', start - 1) + 1)
  const lineEndIdx = fullText.indexOf('\n', end)
  const lineEnd = lineEndIdx >= 0 ? lineEndIdx : fullText.length

  const beforeClause = fullText.slice(Math.max(lineStart, start - 24), start)
  const beforeNear = fullText.slice(Math.max(lineStart, start - 10), start)
  const afterNear = fullText.slice(end, Math.min(lineEnd, end + 12))

  if (
    PIN_BEFORE_PATTERN.test(beforeNear) ||
    CHANNEL_CLAUSE_BEFORE_PATTERN.test(beforeClause) ||
    CHIP_POSSESSIVE_PIN_BEFORE.test(beforeNear) ||
    PIN_AFTER_PATTERN.test(afterNear)
  ) {
    return true
  }

  const leftCoord = beforeClause.match(COORD_LEFT_PATTERN)?.[1]
  if (leftCoord && !isKnownComponentToken(leftCoord, catalog)) {
    return true
  }

  const rightCoord = fullText.slice(end, Math.min(lineEnd, end + 16)).match(COORD_RIGHT_PATTERN)?.[1]
  if (rightCoord && !isKnownComponentToken(rightCoord, catalog)) {
    return true
  }

  return false
}

export type TextPartSegment =
  | { kind: 'text'; text: string }
  | { kind: 'part'; text: string; match: ResolvedPartMatch }

/**
 * Splits a plain Markdown text leaf into literal text runs and grounded component link tokens.
 * Respects CJK adjacency, hyphen/dot model-number guards, pin-name collision downgrade, and max link budget.
 */
export function segmentTextWithPartLinks(
  text: string,
  catalog: DrawingPartCatalog,
  context: PartRankingContext = {},
  budget: { remaining: number } = { remaining: MAX_PART_LINKS_PER_MESSAGE },
): TextPartSegment[] {
  if (!text || catalog.totalParts === 0 || budget.remaining <= 0) {
    return text ? [{ kind: 'text', text }] : []
  }

  const segments: TextPartSegment[] = []
  let cursor = 0
  let i = 0

  while (i < text.length) {
    if (!isTokenCharCode(text.charCodeAt(i))) {
      i++
      continue
    }
    const start = i
    while (i < text.length && isTokenCharCode(text.charCodeAt(i))) {
      i++
    }
    const end = i
    if (budget.remaining <= 0) break

    // Left boundary check: must not stick to `_` or `<alnum>.` (e.g. `PMIC_U6`, `U6.FB1`, `3.3V`).
    if (start > 0) {
      const leftCode = text.charCodeAt(start - 1)
      if (isBlockingBoundaryCode(leftCode)) continue
      if (
        (leftCode === 46 || leftCode === 0xff0e) &&
        start >= 2 &&
        isTokenCharCode(text.charCodeAt(start - 2))
      ) {
        continue
      }
      // Asymmetric hyphen protection: `R35-R36` links both, `EA3059-U6` links neither.
      if (leftCode === 45) {
        const prevWord = extractTrailingAlnum(text.slice(0, start - 1))
        if (prevWord && !isKnownComponentToken(prevWord, catalog)) continue
      }
    }

    // Right boundary check: must not stick to `_` or `-<non-part>`.
    if (end < text.length) {
      const rightCode = text.charCodeAt(end)
      if (isBlockingBoundaryCode(rightCode)) continue
      if (rightCode === 45) {
        const nextWord = extractLeadingAlnum(text.slice(end + 1))
        if (nextWord && !isKnownComponentToken(nextWord, catalog)) continue
      }
    }

    const rawToken = text.slice(start, end)
    const match = resolvePartToken(rawToken, catalog, context)
    if (!match) continue

    if (isLikelyPinCollisionContext(text, start, end, match.normalizedKey, catalog)) {
      continue
    }

    if (start > cursor) {
      segments.push({ kind: 'text', text: text.slice(cursor, start) })
    }
    segments.push({ kind: 'part', text: rawToken, match })
    cursor = end
    budget.remaining--
  }

  if (cursor === 0) return [{ kind: 'text', text }]
  if (cursor < text.length) {
    segments.push({ kind: 'text', text: text.slice(cursor) })
  }
  return segments
}

/**
 * Matches `code_inline` ONLY when the entire inline code string is a single valid designator
 * (e.g. `` `U6` `` -> match; `` `PMIC_10W` `` or `` `0.6*(R35/R36+1)` `` -> null).
 */
export function matchInlineCodePart(
  codeContent: string,
  catalog: DrawingPartCatalog,
  context: PartRankingContext = {},
): ResolvedPartMatch | null {
  if (catalog.totalParts === 0) return null
  const trimmed = codeContent.trim()
  if (!trimmed || /\s/.test(trimmed)) return null
  // Reject any inline code containing non-alphanumeric characters (underscores, slashes, operators, dots).
  for (let i = 0; i < trimmed.length; i++) {
    if (!isTokenCharCode(trimmed.charCodeAt(i))) return null
  }
  return resolvePartToken(trimmed, catalog, context)
}
