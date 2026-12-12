import type { BoardEditOp } from '../eda/kicad-pcb-edit'
import type { PlaceSymbolOp } from '../eda/kicad-schematic-create'
import type { SchematicEditOp } from '../eda/kicad-schematic-edit'
import { defineIpcCall } from './contract'

export type { SchematicEditOp }

/**
 * Operations a view or the Agent may send. `place_symbol` names a library symbol only; the main
 * process reads its definition from the libraries itself.
 */
export type SchematicRequestOp =
  | Exclude<SchematicEditOp, PlaceSymbolOp>
  | Omit<PlaceSymbolOp, 'symbolText'>
  /** Board operations; "update from schematic" has its own call. */
  | Exclude<BoardEditOp, { op: 'update_board' } | { op: 'set_zone_fills' }>

/** A symbol found in the project's or KiCad's own libraries. */
export interface SymbolLibraryEntry {
  libId: string
  library: string
  name: string
  description: string
  keywords: string
  /** Reference prefix (R, U, #PWR). */
  reference: string
  power: boolean
  source: 'project' | 'kicad'
}

/** One KiCad ERC finding on the checked sheet; positions in mm, uuid of the item involved. */
export interface ErcViolation {
  type: string
  severity: 'error' | 'warning'
  description: string
  items: Array<{ description: string; x: number; y: number; uuid: string }>
}

/**
 * The open schematic as its single owner (the main-process document service) holds it. The
 * renderer draws from `text` and sends edit operations back; it never keeps a writable copy.
 */
export interface SchematicDocumentSnapshot {
  path: string
  fileName: string
  /** Current text, unsaved edits included. */
  text: string
  revision: number
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
  /**
   * Changes waiting for review: made by the Agent, or found on disk (another program wrote
   * the file while it had no unsaved edits here). `baselineText` is the text before them.
   */
  review: { origin: 'agent' | 'external'; baselineText: string } | null
  /** The file changed on disk while there were unsaved edits here. */
  externalChange: boolean
  lastSave: { at: number; validation: 'kicad' | 'unchecked'; kicadVersion?: string } | null
}

export type SchematicSaveResult =
  | { status: 'saved'; snapshot: SchematicDocumentSnapshot }
  /** Another program changed the file since it was loaded; nothing was written. */
  | { status: 'conflict'; snapshot: SchematicDocumentSnapshot }
  /** KiCad could not read the edited file; nothing was written. */
  | { status: 'invalid'; message: string; snapshot: SchematicDocumentSnapshot }

export type SchematicDrcResult =
  | {
      status: 'ok'
      kicadVersion: string
      violations: ErcViolation[]
      unconnected: ErcViolation[]
      /** Board vs schematic findings; null when no schematic sits beside the board. */
      parity: ErcViolation[] | null
      revision: number
    }
  | { status: 'missing'; problem?: string }
  | { status: 'failed'; kicadVersion: string; message: string }

export interface BoardUpdateSummary {
  added: string[]
  updated: string[]
  netChanges: number
  issues: string[]
}

export type SchematicErcResult =
  | { status: 'ok'; kicadVersion: string; violations: ErcViolation[]; revision: number }
  | { status: 'missing'; problem?: string }
  | { status: 'failed'; kicadVersion: string; message: string }

export interface SchematicEditRequest {
  path: string
  /** Revision the edit was made against; stale edits are rejected. */
  revision: number
  ops: SchematicRequestOp[]
}

export interface EdaApiContract {
  openSchematic: (path: string) => Promise<SchematicDocumentSnapshot>
  editSchematic: (request: SchematicEditRequest) => Promise<SchematicDocumentSnapshot>
  undoSchematic: (path: string) => Promise<SchematicDocumentSnapshot>
  redoSchematic: (path: string) => Promise<SchematicDocumentSnapshot>
  saveSchematic: (path: string, force: boolean) => Promise<SchematicSaveResult>
  /** Drops unsaved edits and loads the file from disk. */
  reloadSchematic: (path: string) => Promise<SchematicDocumentSnapshot>
  /** Keep (`accept`) or undo (`revert`) the changes under review. */
  reviewSchematic: (path: string, action: 'accept' | 'revert') => Promise<SchematicDocumentSnapshot>
  /** Picks up changes another program wrote to the file. */
  checkSchematicDisk: (path: string) => Promise<SchematicDocumentSnapshot>
  ercSchematic: (path: string) => Promise<SchematicErcResult>
  /** The view closed; `discard` drops unsaved edits. */
  closeSchematic: (path: string, discard: boolean) => Promise<void>
  /** Searches the project's libraries and KiCad's bundled ones (for the schematic's folder). */
  searchSymbols: (schematicPath: string, query: string) => Promise<SymbolLibraryEntry[]>
  /** A library symbol's definition, for previewing it before placing. */
  getLibrarySymbol: (
    schematicPath: string,
    libId: string,
  ) => Promise<{ entry: SymbolLibraryEntry; text: string }>
  /** Writes a blank schematic or board at `path` (must not exist) and opens it. */
  createSchematic: (path: string) => Promise<SchematicDocumentSnapshot>
  /** KiCad DRC of an open board (unsaved edits included), with schematic parity. */
  drcBoard: (path: string) => Promise<SchematicDrcResult>
  /** KiCad fills every copper zone of the open board; the fills come back as one edit. */
  fillBoardZones: (path: string) => Promise<{ snapshot: SchematicDocumentSnapshot; zones: number }>
  /** Adds missing footprints, updates values and pad nets from the saved schematic. */
  updateBoardFromSchematic: (
    path: string,
  ) => Promise<{ snapshot: SchematicDocumentSnapshot; summary: BoardUpdateSummary }>
  onSchematicChanged: (callback: (event: { path: string; revision: number }) => void) => () => void
  /** The Agent asked Studio to show a file in the workbench. */
  onOpenFileRequest: (callback: (path: string) => void) => () => void
}

export const edaIpc = {
  openSchematic: defineIpcCall<[string], SchematicDocumentSnapshot>('eda:openSchematic'),
  editSchematic: defineIpcCall<[SchematicEditRequest], SchematicDocumentSnapshot>(
    'eda:editSchematic',
  ),
  undoSchematic: defineIpcCall<[string], SchematicDocumentSnapshot>('eda:undoSchematic'),
  redoSchematic: defineIpcCall<[string], SchematicDocumentSnapshot>('eda:redoSchematic'),
  saveSchematic: defineIpcCall<[string, boolean], SchematicSaveResult>('eda:saveSchematic'),
  reloadSchematic: defineIpcCall<[string], SchematicDocumentSnapshot>('eda:reloadSchematic'),
  reviewSchematic: defineIpcCall<[string, 'accept' | 'revert'], SchematicDocumentSnapshot>(
    'eda:reviewSchematic',
  ),
  checkSchematicDisk: defineIpcCall<[string], SchematicDocumentSnapshot>('eda:checkSchematicDisk'),
  ercSchematic: defineIpcCall<[string], SchematicErcResult>('eda:ercSchematic'),
  closeSchematic: defineIpcCall<[string, boolean], void>('eda:closeSchematic'),
  searchSymbols: defineIpcCall<[string, string], SymbolLibraryEntry[]>('eda:searchSymbols'),
  getLibrarySymbol: defineIpcCall<[string, string], { entry: SymbolLibraryEntry; text: string }>(
    'eda:getLibrarySymbol',
  ),
  createSchematic: defineIpcCall<[string], SchematicDocumentSnapshot>('eda:createSchematic'),
  drcBoard: defineIpcCall<[string], SchematicDrcResult>('eda:drcBoard'),
  fillBoardZones: defineIpcCall<[string], { snapshot: SchematicDocumentSnapshot; zones: number }>(
    'eda:fillBoardZones',
  ),
  updateBoardFromSchematic: defineIpcCall<
    [string],
    { snapshot: SchematicDocumentSnapshot; summary: BoardUpdateSummary }
  >('eda:updateBoardFromSchematic'),
} as const

export const edaIpcEvents = {
  schematicChanged: 'eda:schematicChanged',
  openFileRequest: 'eda:openFileRequest',
} as const

export function parseSchematicChangedEvent(
  value: unknown,
): { path: string; revision: number } | null {
  if (typeof value !== 'object' || value === null) return null
  const { path, revision } = value as { path?: unknown; revision?: unknown }
  return typeof path === 'string' &&
    path.startsWith('/') &&
    path.length <= 4096 &&
    typeof revision === 'number' &&
    Number.isInteger(revision)
    ? { path, revision }
    : null
}

export function parseOpenFileRequest(value: unknown): string | null {
  return typeof value === 'string' && value.startsWith('/') && value.length <= 4096 ? value : null
}
