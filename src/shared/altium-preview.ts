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
