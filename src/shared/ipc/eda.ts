import { isWorkspaceFile } from '../tab-workspace'
import type { AutorouteOptions } from '../eda/kicad-specctra'
import type { BoardEditOp } from '../eda/kicad-pcb-edit'
import type { TextChange } from '../eda/text-change'
import type { PlaceSymbolOp } from '../eda/kicad-schematic-create'
import type { SchematicEditOp } from '../eda/kicad-schematic-edit'
import { defineIpcCall } from './contract'

export type { SchematicEditOp }

/**
 * Operations a view or the Agent may send. `place_symbol` names a library symbol only; the main
 * process reads its definition from the libraries itself.
 */
export type KicadRequestOp =
  | Exclude<
      SchematicEditOp,
      PlaceSymbolOp | { op: 'add_sheet' | 'import_sheet_pins' | 'set_instance_reference' }
    >
  | Omit<PlaceSymbolOp, 'symbolText' | 'instances' | 'project'>
  /** Board operations; "update from schematic" has its own call. */
  | Exclude<BoardEditOp, { op: 'update_board' } | { op: 'set_zone_fills' | 'add_routes' }>

export interface BoardRulesSource {
  project: string | null
  dru: string | null
}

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
export interface KicadDocumentSnapshot {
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
  review: { origin: 'agent' | 'external' | 'autorouter'; baselineText: string } | null
  /** The file changed on disk while there were unsaved edits here. */
  externalChange: boolean
  /** Main-process summary of the disk version compared with the saved baseline. */
  diskChanges?: string
  diskUnavailable?: boolean
  mixedReview?: boolean
  lastSave: { at: number; validation: 'kicad' | 'unchecked'; kicadVersion?: string } | null
  /**
   * Set (with `text` empty) when the view said it holds `baseRevision`: the current text is
   * that text with [start, end) replaced by `text`. See `kicad-snapshot-patch.ts`.
   */
  textPatch?: { baseRevision: number; start: number; end: number; text: string }
  /**
   * Set (with `text` empty) instead of `textPatch` when the exact pieces are known: the current
   * text is that of `baseRevision` with `change` applied (`text-change.ts`).
   */
  textChange?: { baseRevision: number; change: TextChange }
  /** The review baseline is the one the view already holds; its text is left out. */
  reviewUnchanged?: boolean
}

export type KicadSaveResult =
  | { status: 'saved'; snapshot: KicadDocumentSnapshot }
  /** Another program changed the file since it was loaded; nothing was written. */
  | { status: 'conflict'; snapshot: KicadDocumentSnapshot }
  /** KiCad could not read the edited file; nothing was written. */
  | { status: 'invalid'; message: string; snapshot: KicadDocumentSnapshot }

export type BoardDrcResult =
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

export interface SchematicPageContext {
  root: string
  instance: string
}

export interface SchematicPageInfo extends SchematicPageContext {
  file: string
  name: string
  /** Parent instance path, null on the root sheet. */
  parent: string | null
  sheetUuid: string
  nets?: Array<{ name: string; pins: string[] }>
  labels: Array<{ text: string; shape: string }>
}

export type HierarchyAction =
  | {
      kind: 'create' | 'reference'
      file: string
      name: string
      at: { x: number; y: number }
      size: { x: number; y: number }
    }
  | { kind: 'import'; uuid: string }
  | { kind: 'annotate' }

export interface HierarchyEditRequest extends SchematicPageContext {
  path: string
  revision: number
  action: HierarchyAction
}

export interface KicadEditRequest {
  sheet?: SchematicPageContext
  path: string
  /** Revision the edit was made against; stale edits are rejected. */
  revision: number
  ops: KicadRequestOp[]
  /**
   * The view holds `revision`: answer with a patch against it (`textPatch`) instead of the
   * whole text. Only views that apply patches (`expandSnapshot`) set it.
   */
  patch?: boolean
}

export interface AutorouteStatus {
  phase: 'idle' | 'running' | 'checking' | 'done' | 'cancelled' | 'failed'
  message: string
  revision?: number
  initial?: number
  remaining?: number
  engineViolations?: number
  drc?: BoardDrcResult
}
export interface EdaApiContract {
  autorouteStart: (
    path: string,
    revision: number,
    options: AutorouteOptions,
  ) => Promise<AutorouteStatus>
  autorouteStatus: (path: string) => Promise<AutorouteStatus>
  autorouteCancel: (path: string) => Promise<AutorouteStatus>
  schematicPages: (path: string, root?: string) => Promise<SchematicPageInfo[]>
  editHierarchy: (
    request: HierarchyEditRequest,
  ) => Promise<{ snapshot: KicadDocumentSnapshot; changedFiles: string[] }>
  openDocument: (path: string) => Promise<KicadDocumentSnapshot>
  editDocument: (request: KicadEditRequest) => Promise<KicadDocumentSnapshot>
  /** `revision`: the revision the view holds, so the answer can be a patch. */
  undoDocument: (path: string, revision?: number) => Promise<KicadDocumentSnapshot>
  redoDocument: (path: string, revision?: number) => Promise<KicadDocumentSnapshot>
  saveDocument: (path: string, force: boolean, revision?: number) => Promise<KicadSaveResult>
  /** Drops unsaved edits and loads the file from disk. */
  reloadDocument: (path: string, revision?: number) => Promise<KicadDocumentSnapshot>
  /** Keep (`accept`) or undo (`revert`) the changes under review. */
  reviewDocument: (
    path: string,
    action: 'accept' | 'revert',
    revision?: number,
  ) => Promise<KicadDocumentSnapshot>
  /** Picks up changes another program wrote to the file. */
  checkDocumentDisk: (path: string) => Promise<KicadDocumentSnapshot>
  /** The view's periodic check: null when the document is still at `revision`. */
  pollDocument: (path: string, revision: number) => Promise<KicadDocumentSnapshot | null>
  ercSchematic: (path: string, sheet?: SchematicPageContext) => Promise<SchematicErcResult>
  /** The view closed; `discard` drops unsaved edits. */
  closeDocument: (path: string, discard: boolean) => Promise<void>
  /** A null schematic searches the current workspace root and installed KiCad libraries. */
  searchSymbols: (schematicPath: string | null, query: string) => Promise<SymbolLibraryEntry[]>
  /** A library symbol's definition, for previewing it before placing. */
  getLibrarySymbol: (
    schematicPath: string | null,
    libId: string,
  ) => Promise<{ entry: SymbolLibraryEntry; text: string }>
  /** Writes a blank schematic or board at `path` (must not exist) and opens it. */
  createCircuitProject: (path: string) => Promise<void>
  createDocument: (path: string) => Promise<KicadDocumentSnapshot>
  /** KiCad DRC of an open board (unsaved edits included), with schematic parity. */
  drcBoard: (path: string) => Promise<BoardDrcResult>
  /** KiCad fills every copper zone of the open board; the fills come back as one edit. */
  fillBoardZones: (path: string) => Promise<{ snapshot: KicadDocumentSnapshot; zones: number }>
  /**
   * The KiCad files a board's design rules come from (`<project>.kicad_pro`, `.kicad_dru`),
   * as text; null when absent. The view reads them with `parseBoardRules`.
   */
  boardRulesSource: (path: string) => Promise<BoardRulesSource>
  /** Rewrites an older board in the current KiCad format (one undoable edit, not saved). */
  upgradeBoardFormat: (path: string) => Promise<KicadDocumentSnapshot>
  /** Adds missing footprints, updates values and pad nets from the saved schematic. */
  updateBoardFromSchematic: (
    path: string,
  ) => Promise<{ snapshot: KicadDocumentSnapshot; summary: BoardUpdateSummary }>
  respondBoardView: (ticket: string, reply: BoardViewReply) => Promise<boolean>
  onDocumentChanged: (callback: (event: { path: string; revision: number }) => void) => () => void
  /** The Agent asked Studio to show a file in the workbench. */
  onOpenFileRequest: (callback: (request: WorkbenchOpenFileRequest) => void) => () => void
}

export const edaIpc = {
  respondBoardView: defineIpcCall<[string, BoardViewReply], boolean>('eda:respondBoardView'),
  autorouteStart: defineIpcCall<[string, number, AutorouteOptions], AutorouteStatus>(
    'eda:autorouteStart',
  ),
  autorouteStatus: defineIpcCall<[string], AutorouteStatus>('eda:autorouteStatus'),
  autorouteCancel: defineIpcCall<[string], AutorouteStatus>('eda:autorouteCancel'),
  schematicPages: defineIpcCall<[string, string?], SchematicPageInfo[]>('eda:schematicPages'),
  editHierarchy: defineIpcCall<
    [HierarchyEditRequest],
    { snapshot: KicadDocumentSnapshot; changedFiles: string[] }
  >('eda:editHierarchy'),
  openDocument: defineIpcCall<[string], KicadDocumentSnapshot>('eda:openDocument'),
  editDocument: defineIpcCall<[KicadEditRequest], KicadDocumentSnapshot>('eda:editDocument'),
  undoDocument: defineIpcCall<[string, number?], KicadDocumentSnapshot>('eda:undoDocument'),
  redoDocument: defineIpcCall<[string, number?], KicadDocumentSnapshot>('eda:redoDocument'),
  saveDocument: defineIpcCall<[string, boolean, number?], KicadSaveResult>('eda:saveDocument'),
  reloadDocument: defineIpcCall<[string, number?], KicadDocumentSnapshot>('eda:reloadDocument'),
  reviewDocument: defineIpcCall<[string, 'accept' | 'revert', number?], KicadDocumentSnapshot>(
    'eda:reviewDocument',
  ),
  checkDocumentDisk: defineIpcCall<[string], KicadDocumentSnapshot>('eda:checkDocumentDisk'),
  pollDocument: defineIpcCall<[string, number], KicadDocumentSnapshot | null>('eda:pollDocument'),
  ercSchematic: defineIpcCall<[string, SchematicPageContext?], SchematicErcResult>(
    'eda:ercSchematic',
  ),
  closeDocument: defineIpcCall<[string, boolean], void>('eda:closeDocument'),
  searchSymbols: defineIpcCall<[string | null, string], SymbolLibraryEntry[]>('eda:searchSymbols'),
  getLibrarySymbol: defineIpcCall<
    [string | null, string],
    { entry: SymbolLibraryEntry; text: string }
  >('eda:getLibrarySymbol'),
  createCircuitProject: defineIpcCall<[string], void>('eda:createCircuitProject'),
  createDocument: defineIpcCall<[string], KicadDocumentSnapshot>('eda:createDocument'),
  drcBoard: defineIpcCall<[string], BoardDrcResult>('eda:drcBoard'),
  upgradeBoardFormat: defineIpcCall<[string], KicadDocumentSnapshot>('eda:upgradeBoardFormat'),
  boardRulesSource: defineIpcCall<[string], BoardRulesSource>('eda:boardRulesSource'),
  fillBoardZones: defineIpcCall<[string], { snapshot: KicadDocumentSnapshot; zones: number }>(
    'eda:fillBoardZones',
  ),
  updateBoardFromSchematic: defineIpcCall<
    [string],
    { snapshot: KicadDocumentSnapshot; summary: BoardUpdateSummary }
  >('eda:updateBoardFromSchematic'),
} as const

export const edaIpcEvents = {
  documentChanged: 'eda:documentChanged',
  openFileRequest: 'eda:openFileRequest',
} as const

export function parseDocumentChangedEvent(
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

export type BoardViewReply = 'start' | 'cancel' | 'painted' | 'background'
export interface BoardActivity {
  runId: string
  revision: number
  phase: 'ready' | 'waiting' | 'applied' | 'failed' | 'unchanged'
  label: string
  ticket?: string
}

export interface WorkbenchOpenFileRequest {
  board?: BoardActivity
  conversationId?: string
  workspaceKey: string
  path: string
}

export function parseOpenFileRequest(value: unknown): WorkbenchOpenFileRequest | null {
  if (!value || typeof value !== 'object') return null
  const { workspaceKey, path, conversationId, board } = value as Partial<WorkbenchOpenFileRequest>
  if (
    conversationId !== undefined &&
    (typeof conversationId !== 'string' || !conversationId || conversationId.length > 1024)
  )
    return null
  if (
    board !== undefined &&
    (!board ||
      !conversationId ||
      typeof path !== 'string' ||
      !/\.kicad_pcb$/i.test(path) ||
      typeof board.runId !== 'string' ||
      !board.runId ||
      board.runId.length > 1024 ||
      !Number.isSafeInteger(board.revision) ||
      board.revision < 0 ||
      !['ready', 'waiting', 'applied', 'failed', 'unchanged'].includes(board.phase) ||
      typeof board.label !== 'string' ||
      board.label.length > 240 ||
      (board.ticket !== undefined &&
        (typeof board.ticket !== 'string' || !/^[a-f0-9-]{36}$/.test(board.ticket))) ||
      (board.phase === 'waiting' && !board.ticket))
  )
    return null
  return typeof workspaceKey === 'string' &&
    workspaceKey.length <= 4096 &&
    typeof path === 'string' &&
    path.length <= 4096 &&
    isWorkspaceFile(path, workspaceKey)
    ? {
        workspaceKey,
        path,
        ...(board ? { board } : {}),
        ...(conversationId ? { conversationId } : {}),
      }
    : null
}
