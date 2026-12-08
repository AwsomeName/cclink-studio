import type { AltiumSchDoc } from 'altiumts'
import {
  ALTIUM_MAX_SHEET_TEXTS,
  type AltiumSheetText,
  type AltiumSheetTextOwner,
} from '../../shared/altium-preview'
import { sheetFrame } from './altium-sheet-components'

type SheetRecord = AltiumSchDoc['records'][number]

/**
 * Windows CJK fonts Altium sheets name but macOS lacks. The original name stays first so a
 * machine that has it still uses it. Fonts whose Latin glyphs are a fixed half em wide get
 * that width pinned with textLength, so a fallback font cannot make pin names collide.
 */
const CJK_FONTS: Array<{ names: string[]; family: string; halfWidth: boolean }> = [
  {
    names: ['宋体', 'simsun', '新宋体', 'nsimsun'],
    family: "SimSun, 'Songti SC', STSong, serif",
    halfWidth: true,
  },
  {
    names: ['黑体', 'simhei'],
    family: "SimHei, 'Heiti SC', 'PingFang SC', sans-serif",
    halfWidth: true,
  },
  { names: ['楷体', 'kaiti'], family: "KaiTi, 'Kaiti SC', STKaiti, serif", halfWidth: true },
  {
    names: ['微软雅黑', '微软雅黑 light', 'microsoft yahei', 'microsoft yahei light'],
    family: "'Microsoft YaHei', 'PingFang SC', 'Hiragino Sans GB', sans-serif",
    halfWidth: false,
  },
  { names: ['regular arial'], family: 'Arial, Helvetica, sans-serif', halfWidth: false },
]

function fontFor(name: string): { family: string; halfWidth: boolean } {
  const key = name.trim().toLowerCase()
  const known = CJK_FONTS.find((font) => font.names.includes(key))
  if (known)
    return { family: `'${name.replace(/'/g, '')}', ${known.family}`, halfWidth: known.halfWidth }
  return { family: name, halfWidth: false }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decode(text: string): string {
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, entity: string) => {
      if (entity[0] === '#') {
        const code =
          entity[1] === 'x' || entity[1] === 'X'
            ? parseInt(entity.slice(2), 16)
            : parseInt(entity.slice(1), 10)
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole
      }
      return ENTITIES[entity] ?? whole
    })
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

function attribute(attributes: string, name: string): string | undefined {
  return attributes.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
}

function numberOf(record: SheetRecord, key: string): number | undefined {
  const raw = record.getCaseInsensitive(key)
  if (raw === undefined || raw === '') return undefined
  const whole = Number(raw)
  const fraction = Number(record.getCaseInsensitive(`${key}_FRAC`) ?? 0) / 100_000
  return Number.isFinite(whole) ? whole + (Number.isFinite(fraction) ? fraction : 0) : undefined
}

const pointKey = (x: number, y: number): string => `${Math.round(x * 2)},${Math.round(y * 2)}`

/** Where each component's designator, parameters and pins land in the image. */
function ownerIndex(
  document: AltiumSchDoc,
  originX: number,
  originY: number,
): {
  texts: Map<string, AltiumSheetTextOwner>
  pins: Map<string, AltiumSheetTextOwner>
} {
  const texts = new Map<string, AltiumSheetTextOwner>()
  const pins = new Map<string, AltiumSheetTextOwner>()
  for (const component of document.components) {
    const owned = document.getOwnedRecords(component)
    const designator = owned
      .find((record) => record.getCaseInsensitive('RECORD') === '34')
      ?.getCaseInsensitive('TEXT')
      ?.trim()
    if (!designator) continue
    for (const record of owned) {
      const kind = record.getCaseInsensitive('RECORD')
      const x = numberOf(record, 'LOCATION.X') ?? 0
      const y = numberOf(record, 'LOCATION.Y') ?? 0
      const at = (sx: number, sy: number): string => pointKey(originX + sx, originY - sy)
      if (kind === '34' || kind === '41') {
        const text = record.getCaseInsensitive('TEXT')?.trim()
        if (!text) continue
        const name = record.getCaseInsensitive('NAME')?.trim()
        texts.set(`${text}@${at(x, y)}`, {
          kind: 'component',
          designator: designator.slice(0, 64),
          role: kind === '34' ? 'designator' : 'parameter',
          ...(name && kind === '41' ? { name: name.slice(0, 64) } : {}),
        })
      } else if (kind === '2') {
        const name = [record.getCaseInsensitive('DESIGNATOR'), record.getCaseInsensitive('NAME')]
          .map((part) => part?.trim())
          .filter(Boolean)
          .join(' ')
        pins.set(at(x, y), {
          kind: 'component',
          designator: designator.slice(0, 64),
          role: 'pin',
          ...(name ? { name: name.slice(0, 64) } : {}),
        })
      }
    }
  }
  return { texts, pins }
}

/**
 * Lists every text the sheet image draws (with its owner) and gives Windows CJK fonts their
 * fallbacks. Only rewrites attributes of text this serializer emitted; geometry is untouched.
 */
export function prepareSheetTexts(
  document: AltiumSchDoc,
  svg: string,
  warnings: Set<string>,
): { svg: string; texts: AltiumSheetText[] } {
  const frame = sheetFrame(svg)
  const owners = frame ? ownerIndex(document, frame.originX, frame.originY) : null
  const texts: AltiumSheetText[] = []
  let truncated = false
  const rewrite = (element: string, group: { kind: string; anchor?: string } | null): string =>
    element.replace(
      /<text\b([^>]*)>([\s\S]*?)<\/text>/g,
      (whole, attributes: string, body: string) => {
        const text = decode(body).trim()
        const rawFamily = decode(attribute(attributes, 'font-family') ?? '')
        const size = Number(attribute(attributes, 'font-size') ?? 10)
        const font = fontFor(rawFamily)
        const transform = attribute(attributes, 'transform')
        const placed = transform?.match(
          /translate\(\s*(-?[\d.]+)[\s,]+(-?[\d.]+)\s*\)(?:\s*rotate\(\s*(-?[\d.]+)\s*\))?/,
        )
        const x = placed ? Number(placed[1]) : Number(attribute(attributes, 'x') ?? 0)
        const y = placed ? Number(placed[2]) : Number(attribute(attributes, 'y') ?? 0)
        const rotation = placed?.[3] ? Number(placed[3]) : 0
        let width: number | undefined
        if (font.halfWidth && text) {
          width = 0
          for (const char of text) width += (char.codePointAt(0)! < 0x80 ? 0.5 : 1) * size
        }
        let listed: number | undefined
        if (text && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(size)) {
          if (texts.length < ALTIUM_MAX_SHEET_TEXTS) {
            listed = texts.length
            const own = attribute(attributes, 'data-record')
            let owner: AltiumSheetTextOwner | undefined
            if (own === '34' || own === '41') owner = owners?.texts.get(`${text}@${pointKey(x, y)}`)
            else if (own === '25') owner = { kind: 'net', role: 'net-label' }
            else if (own === '4') owner = { kind: 'note' }
            else if (group?.kind === '17') owner = { kind: 'net', role: 'power-port' }
            else if (group?.kind === '2' && group.anchor) owner = owners?.pins.get(group.anchor)
            const anchor = attribute(attributes, 'text-anchor')
            texts.push({
              text: text.slice(0, 200),
              x,
              y,
              rotation: Number.isFinite(rotation) ? rotation : 0,
              size,
              anchor: anchor === 'middle' || anchor === 'end' ? anchor : 'start',
              baseline: attribute(attributes, 'dominant-baseline') ?? 'auto',
              font: font.family,
              ...(width !== undefined ? { width } : {}),
              ...(owner ? { owner } : {}),
            })
          } else truncated = true
        }
        if (font.family === rawFamily && width === undefined && listed === undefined) return whole
        let next = attributes.replace(
          /\sfont-family="[^"]*"/,
          ` font-family="${escapeAttribute(font.family)}"`,
        )
        if (width !== undefined && !/\stextLength=/.test(next))
          next += ` textLength="${+width.toFixed(3)}" lengthAdjust="spacingAndGlyphs"`
        // Lets a read-only view move this exact text without re-parsing the sheet.
        if (listed !== undefined) next = ` data-text="${listed}"${next}`
        return `<text${next}>${body}</text>`
      },
    )
  // Pins draw their names inside a group led by the pin line; its first end is the pin location.
  const next = svg.replace(
    /<g data-record="(\d+)">([\s\S]*?)<\/g>|<text\b[^>]*>[\s\S]*?<\/text>/g,
    (element, kind: string | undefined, inner: string | undefined) => {
      if (kind === undefined || inner === undefined) return rewrite(element, null)
      const line = inner.match(
        /<line x1="(-?[\d.]+)" y1="(-?[\d.]+)" x2="(-?[\d.]+)" y2="(-?[\d.]+)"/,
      )
      let anchor: string | undefined
      if (line && owners) {
        const [x1, y1, x2, y2] = line.slice(1).map(Number)
        anchor = [pointKey(x1, y1), pointKey(x2, y2)].find((key) => owners.pins.has(key))
      }
      return `<g data-record="${kind}">${rewrite(inner, { kind, anchor })}</g>`
    },
  )
  if (truncated) warnings.add(`图纸文字超过 ${ALTIUM_MAX_SHEET_TEXTS} 段，只检查前面的部分`)
  return { svg: next, texts }
}
