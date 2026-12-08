/** Read-only projections. Source bytes and parser objects never cross into the renderer. */
export interface AltiumRenderOptions {
  altiumLayer?: string
  altiumShowHidden?: boolean
}

/** A placed PCB part or schematic symbol in the drawing's SVG user space (same as the image). */
export interface AltiumBoardComponent {
  designator: string
  comment?: string
  footprint?: string
  side: 'top' | 'bottom' | 'unknown'
  x: number
  y: number
  rotation: number
  /** Schematic only: the symbol's clickable outline. PCB parts are marked by their origin. */
  box?: { x: number; y: number; width: number; height: number }
}

/** Who a piece of sheet text belongs to, so overlapping text can be told apart. */
export type AltiumSheetTextOwner =
  | {
      kind: 'component'
      designator: string
      role: 'designator' | 'parameter' | 'pin'
      name?: string
    }
  | { kind: 'net'; role: 'net-label' | 'power-port' }
  | { kind: 'note' }

/** One drawn text on a schematic sheet, in the same SVG units as the image. */
export interface AltiumSheetText {
  text: string
  /** Anchor point and rotation exactly as the image draws them. */
  x: number
  y: number
  rotation: number
  size: number
  anchor: 'start' | 'middle' | 'end'
  baseline: string
  /** CSS font-family list used by the image (Windows CJK fonts carry macOS fallbacks). */
  font: string
  /** Width pinned in the image with textLength (fixed half-width CJK fonts); measure otherwise. */
  width?: number
  owner?: AltiumSheetTextOwner
}

/** One electrically connected net on a schematic sheet (this sheet only). */
export interface AltiumSheetNet {
  /** Net label or power port name; unlabeled nets are named after their first pin (NetR10_2). */
  name: string
  named: boolean
  /** Further labels on the same net. */
  aliases?: string[]
  pins: Array<{ designator: string; pin: string; name?: string }>
  /** Wire segments in SVG units, flattened as x1, y1, x2, y2, … */
  segments: number[]
}

export interface AltiumDrawingPreview {
  kind: 'altium-drawing'
  documentKind: 'schematic' | 'pcb'
  fileName: string
  path: string
  content: string
  /** Audited local lesson for this exact rendered revision. Absent on other drawings. */
  guide?: 'cs4344-audio-v1'
  layers: string[]
  selectedLayer: string | null
  showHidden: boolean
  counts: Array<{ label: string; value: number }>
  warnings: string[]
  /** Image size in SVG units and pickable parts: PCB with a known outline, or a schematic sheet. */
  board?: { width: number; height: number; components: AltiumBoardComponent[] }
  /** Schematic only: every drawn text, for finding and explaining overlaps. */
  texts?: AltiumSheetText[]
  /** Schematic only: this sheet's connectivity, for highlighting and searching nets. */
  nets?: AltiumSheetNet[]
}

export interface AltiumProjectPreview {
  kind: 'altium-project'
  fileName: string
  path: string
  documents: Array<{
    name: string
    path?: string
    status: 'ready' | 'unavailable' | 'unsupported'
    reason?: string
  }>
}

export type AltiumPreview = AltiumDrawingPreview | AltiumProjectPreview

export const ALTIUM_MAX_FILE_BYTES = 32 * 1024 * 1024
export const ALTIUM_MAX_BOARD_COMPONENTS = 5_000
export const ALTIUM_MAX_SHEET_TEXTS = 20_000
export const ALTIUM_MAX_SHEET_NETS = 5_000
export const ALTIUM_MAX_SHEET_NET_SEGMENTS = 50_000
