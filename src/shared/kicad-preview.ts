/**
 * KiCad files are shown read-only through the official `kicad-cli`, run by the main process on a
 * temporary copy of the project, so Studio never writes next to the user's design.
 */
export interface KicadRenderOptions {
  /** A layer's canonical name (`F.Cu`, `Edge.Cuts`), or absent for the default board view. */
  kicadLayer?: string
  /** Index of the schematic sheet to show, in the order `kicad-cli` plots them. */
  kicadSheet?: number
}

export interface KicadLayer {
  /** Canonical name `kicad-cli` takes, e.g. `F.SilkS`. */
  name: string
  /** What the designer called it, when different (`top_layer`, `F.Silkscreen`). */
  label: string
}

export interface KicadDrawingPreview {
  kind: 'kicad-drawing'
  documentKind: 'schematic' | 'pcb'
  fileName: string
  path: string
  /** SVG as base64, or empty when KiCad is not available here (see `missingKicad`). */
  content: string
  /** True when no `kicad-cli` was found; the view offers the KiCad install card instead. */
  missingKicad: boolean
  /** Set with `missingKicad` when a `kicad-cli` was found but would not run (broken install). */
  kicadProblem: string | null
  kicadVersion: string | null
  /** PCB only. */
  layers: KicadLayer[]
  selectedLayer: string | null
  /** Schematic only: one entry per plotted sheet. */
  sheets: string[]
  selectedSheet: number
}

export interface KicadProjectPreview {
  kind: 'kicad-project'
  fileName: string
  path: string
  documents: Array<{ name: string; path: string; documentKind: 'schematic' | 'pcb' }>
}

export type KicadPreview = KicadDrawingPreview | KicadProjectPreview

export interface KicadExportFile {
  /** Path relative to the export folder. */
  name: string
  bytes: number
}

export interface KicadExportResult {
  jlc?: JlcCheck
  /** New folder next to the board; Studio never overwrites an earlier export. */
  folder: string
  /** Gerber + drill files zipped, ready to upload to a board house. */
  zipPath: string
  files: KicadExportFile[]
  /** Null when no schematic with the board's name sits beside it. */
  bomPath: string | null
  positionsPath: string
  drc: { errors: number; warnings: number; unconnected: number; reportPath: string }
  kicadVersion: string
}

export const KICAD_MAX_FILE_BYTES = 64 * 1024 * 1024

export function isKicadFileExtension(extension?: string): boolean {
  return ['.kicad_pcb', '.kicad_sch', '.kicad_pro'].includes((extension ?? '').toLowerCase())
}

export interface JlcPart {
  ref: string
  value: string
  footprint: string
  sheet: string
  uuid: string
  field: string
  reason?: string
  spec?: string
}
export interface JlcCheck {
  version: string
  missing: JlcPart[]
  assigned: { ref: string; number: string }[]
  unspecified: string[]
  excluded: string[]
  placementWarnings: string[]
  errors: string[]
  count: number
  warnings: number
}
export const jlcNumber = /^C[0-9]+$/
export function jlcField(name: string) {
  return ['lcsc part #', 'lcsc', 'lcsc pn', 'lcsc part number', '立创编号', '立创料号'].includes(
    name.trim().replace(/\s+/g, ' ').toLowerCase(),
  )
}
