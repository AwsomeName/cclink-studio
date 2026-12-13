/**
 * Single owner of open KiCad design documents — schematics and boards (ADR 0054). Holds each file's current text, the text
 * last saved, undo/redo history and changes under review. The workbench view and the Agent edit
 * the same document through the same operations; only an explicit save writes the file, and
 * only after KiCad itself has loaded the edited text (when KiCad is installed).
 */
import { basename, dirname, extname, resolve } from 'node:path'
import {
  parseNetlist,
  planBoardUpdate,
  type BoardUpdateSummary,
} from '../../shared/eda/kicad-board-update'
import {
  IncrementalBoardParser,
  parseKicadBoard,
  type KicadBoard,
} from '../../shared/eda/kicad-pcb'
import {
  applyBoardEditsWithChange,
  blankBoard,
  zoneFillsFrom,
  type BoardEditOp,
} from '../../shared/eda/kicad-pcb-edit'
import { parseKicadSchematic } from '../../shared/eda/kicad-schematic'
import { blankSchematic } from '../../shared/eda/kicad-schematic-create'
import {
  applySchematicEditsWithChange,
  type SchematicEditOp,
} from '../../shared/eda/kicad-schematic-edit'
import {
  applyBackward,
  applyForward,
  changeBetween,
  invertChange,
  type TextChange,
} from '../../shared/eda/text-change'
import type {
  KicadDocumentSnapshot,
  BoardDrcResult,
  SchematicErcResult,
  KicadSaveResult,
} from '../../shared/ipc/eda'
import type { FsSaveTextDocumentResult, FsTextDocumentSnapshot } from '../../shared/ipc/fs'
import type { FileAccessContext } from '../fs/file-service'
import type { KicadCheckResult, KicadDrcResult, KicadErcResult } from '../kicad/kicad-cli'

/** Operations on either kind of document; each kind accepts only its own. */
export type KicadEditOp = SchematicEditOp | BoardEditOp

const BOARD_OPS = new Set([
  'move_footprint',
  'rotate_footprint',
  'flip_footprint',
  'set_footprint_field',
  'delete_board_items',
  'add_board_outline',
  'update_board',
  'add_route',
  'add_zone',
  'set_zone_fills',
  'add_board_shape',
  'set_shape_points',
])

export type DocumentKind = 'schematic' | 'board'

export function documentKind(path: string): DocumentKind {
  const extension = extname(path).toLowerCase()
  if (extension === '.kicad_sch') return 'schematic'
  if (extension === '.kicad_pcb') return 'board'
  throw new KicadDocumentError(
    '只有 KiCad 原理图（.kicad_sch）和电路板（.kicad_pcb）可以在 Studio 编辑器中打开',
  )
}

function parseDocument(kind: DocumentKind, text: string): void {
  if (kind === 'schematic') parseKicadSchematic(text)
  else parseKicadBoard(text)
}

/** Where board footprints come from (KicadFootprintLibraries). */
export interface FootprintSource {
  getFootprint(projectDir: string, libId: string): Promise<string>
}

/** The parts of FileService this service uses; every call runs under the caller's access. */
export interface KicadDocumentFileAccess {
  withAccess<T>(context: FileAccessContext, operation: () => T): T
  readTextDocument(filePath: string): Promise<FsTextDocumentSnapshot>
  saveTextDocument(input: {
    filePath: string
    content: string
    expectedHash?: string
    force?: boolean
  }): Promise<FsSaveTextDocumentResult>
  /** Creates a file that must not exist yet. */
  writeNewFile?(filePath: string, content: string): Promise<unknown>
  /** Size and modification time, so unchanged files are not read again. */
  statFile?(filePath: string): Promise<{ size: number; modifiedAt: number }>
}

/** Where placed symbols come from (KicadSymbolLibraries). */
export interface SymbolSource {
  getSymbol(projectDir: string, libId: string): Promise<{ text: string }>
}

export interface KicadDocumentKicad {
  checkSchematic(sourcePath: string, text: string): Promise<KicadCheckResult>
  ercSchematic(sourcePath: string, text: string): Promise<KicadErcResult>
  checkBoard?(sourcePath: string, text: string): Promise<KicadCheckResult>
  drcBoard?(sourcePath: string, text: string): Promise<KicadDrcResult>
  refillZones?(
    sourcePath: string,
    text: string,
  ): Promise<
    { status: 'ok'; text: string } | { status: 'missing' } | { status: 'failed'; message: string }
  >
  upgradeBoard?(
    sourcePath: string,
    text: string,
  ): Promise<
    { status: 'ok'; text: string } | { status: 'missing' } | { status: 'failed'; message: string }
  >
  exportNetlist?(
    schematicPath: string,
  ): Promise<
    { status: 'ok'; text: string } | { status: 'missing' } | { status: 'failed'; message: string }
  >
}

export interface KicadEditOutcome {
  snapshot: KicadDocumentSnapshot
  /** True when the operations changed the text. */
  changed: boolean
}

/**
 * One step of undo history as the pieces that changed (`TextChange`): whole texts would keep a
 * copy of a large board per step (85 MB each), and one range spanning distant pieces nearly as
 * much.
 */
type HistoryStep = TextChange

interface OpenDocument {
  path: string
  kind: DocumentKind
  text: string
  savedText: string
  savedHash: string
  revision: number
  undo: HistoryStep[]
  redo: HistoryStep[]
  /** The last text change and the revisions it took the document between (for view patches). */
  lastChange: { from: number; to: number; change: TextChange } | null
  review: KicadDocumentSnapshot['review']
  /** The user edited while Agent changes were waiting for review. */
  editedDuringReview: boolean
  externalChange: boolean
  lastSave: KicadDocumentSnapshot['lastSave']
  views: number
  /** `${size}:${mtime}` of the file as last read or written; null when unknown. */
  diskStamp: string | null
  /**
   * Boards only, made on first use: keeps the parsed tree so an edit re-reads only what
   * changed. A large board's tree is big (about 2 GB for an 85 MB file), so it is not built
   * just to open a document.
   */
  boardParser?: IncrementalBoardParser
}

const MAX_HISTORY = 200
const MAX_DOCUMENT_BYTES = 128 * 1024 * 1024

export class KicadDocumentError extends Error {}

export class KicadDocumentService {
  private readonly documents = new Map<string, OpenDocument>()

  constructor(
    private readonly files: KicadDocumentFileAccess,
    private readonly kicad: KicadDocumentKicad,
    private readonly notify: (event: { path: string; revision: number }) => void = () => {},
    private readonly now: () => number = Date.now,
    private readonly symbols: SymbolSource | null = null,
    private readonly footprints: FootprintSource | null = null,
  ) {}

  /**
   * Plans "update board from schematic" with KiCad's own netlist of the saved root schematic
   * (same name as the board) and applies it as one undoable edit, highlighted for review.
   */
  async updateBoardFromSchematic(
    path: string,
    origin: 'user' | 'agent',
  ): Promise<{ snapshot: KicadDocumentSnapshot; summary: BoardUpdateSummary }> {
    const document = this.require(path)
    if (document.kind !== 'board') throw new KicadDocumentError('只有电路板可以从原理图更新')
    const schematicPath = document.path.replace(/\.kicad_pcb$/i, '.kicad_sch')
    const openDocument = this.documents.get(schematicPath)
    if (openDocument && openDocument.text !== openDocument.savedText) {
      throw new KicadDocumentError('原理图有未保存的修改，请先保存原理图再更新电路板')
    }
    if (!this.kicad.exportNetlist || !this.footprints) {
      throw new KicadDocumentError('从原理图更新需要 KiCad 在后台生成网表')
    }
    const netlist = await this.kicad.exportNetlist(schematicPath)
    if (netlist.status === 'missing') {
      throw new KicadDocumentError(
        'KICAD_MISSING: 从原理图更新需要 KiCad 在后台生成网表，请先安装 KiCad',
      )
    }
    if (netlist.status === 'failed') {
      throw new KicadDocumentError(
        `KiCad 无法读取原理图 ${basename(schematicPath)}：${netlist.message}`,
      )
    }
    const footprints = this.footprints
    const startText = document.text
    const result = await planBoardUpdate(
      document.text,
      parseNetlist(netlist.text),
      (libId) => footprints.getFootprint(dirname(document.path), libId),
      basename(schematicPath),
    )
    this.requireUnchanged(document, startText, '从原理图更新')
    const empty =
      !result.plan.add.length &&
      !result.plan.fields.length &&
      !result.plan.padNets.length &&
      !result.plan.links?.length
    const snapshot = empty
      ? this.toSnapshot(document)
      : this.edit(document.path, [{ op: 'update_board', plan: result.plan }], origin).snapshot
    return { snapshot, summary: result.summary }
  }

  /** KiCad fills every zone of the open board; only the zones are taken back, as one edit. */
  async fillZones(
    path: string,
    origin: 'user' | 'agent',
  ): Promise<{ snapshot: KicadDocumentSnapshot; zones: number }> {
    const document = this.require(path)
    if (document.kind !== 'board') throw new KicadDocumentError('只有电路板可以填充覆铜')
    if (!this.kicad.refillZones) throw new KicadDocumentError('填充覆铜需要 KiCad')
    const startText = document.text
    const result = await this.kicad.refillZones(document.path, startText)
    if (result.status === 'missing') {
      throw new KicadDocumentError('KICAD_MISSING: 覆铜由 KiCad 在后台计算填充，请先安装 KiCad')
    }
    if (result.status === 'failed')
      throw new KicadDocumentError(`KiCad 填充覆铜失败：${result.message}`)
    // A fill computed for the board as it was would be wrong for the board as it is now.
    this.requireUnchanged(document, startText, '填充覆铜')
    const zones = zoneFillsFrom(result.text)
    const snapshot = zones.length
      ? this.edit(document.path, [{ op: 'set_zone_fills', zones }], origin).snapshot
      : this.toSnapshot(document)
    return { snapshot, zones: zones.length }
  }

  /**
   * The project files the open board's design rules come from (same folder, same name as the
   * board): read under the caller's access; missing files give null.
   */
  async rulesSource(
    path: string,
    access: FileAccessContext,
  ): Promise<{ project: string | null; dru: string | null }> {
    const document = this.require(path)
    if (document.kind !== 'board') throw new KicadDocumentError('只有电路板有设计规则')
    const base = document.path.replace(/\.kicad_pcb$/i, '')
    const readOrNull = async (file: string): Promise<string | null> => {
      try {
        return (await this.read(file, access)).content
      } catch {
        return null
      }
    }
    const [project, dru] = await Promise.all([
      readOrNull(`${base}.kicad_pro`),
      readOrNull(`${base}.kicad_dru`),
    ])
    return { project, dru }
  }

  /**
   * An older board rewritten by KiCad in the current format, as one undoable edit (the file
   * is written only when the user saves). Never done implicitly.
   */
  async upgradeFormat(path: string): Promise<KicadDocumentSnapshot> {
    const document = this.require(path)
    if (document.kind !== 'board') throw new KicadDocumentError('只有电路板可以升级格式')
    if (!this.kicad.upgradeBoard) throw new KicadDocumentError('升级格式需要 KiCad')
    const startText = document.text
    const result = await this.kicad.upgradeBoard(document.path, startText)
    if (result.status === 'missing') {
      throw new KicadDocumentError('KICAD_MISSING: 升级格式由 KiCad 在后台完成，请先安装 KiCad')
    }
    if (result.status === 'failed') {
      throw new KicadDocumentError(`KiCad 升级格式失败：${result.message}`)
    }
    this.requireUnchanged(document, startText, '升级格式')
    if (result.text !== document.text) this.replaceText(document, result.text)
    return this.toSnapshot(document)
  }

  async drc(path: string): Promise<BoardDrcResult> {
    const document = this.require(path)
    if (document.kind !== 'board' || !this.kicad.drcBoard) {
      throw new KicadDocumentError('只有电路板可以运行 DRC')
    }
    const revision = document.revision
    const result = await this.kicad.drcBoard(document.path, document.text)
    if (result.status === 'ok') {
      return {
        status: 'ok',
        kicadVersion: result.version,
        violations: result.violations,
        unconnected: result.unconnected,
        parity: result.parity,
        revision,
      }
    }
    if (result.status === 'failed') {
      return { status: 'failed', kicadVersion: result.version, message: result.message }
    }
    return { status: 'missing', ...(result.problem ? { problem: result.problem } : {}) }
  }

  /**
   * Fills in library definitions for `place_symbol` operations. Only the main process reads
   * libraries; definitions coming from a view or the Agent are never trusted.
   */
  async resolveOps(path: string, ops: KicadEditOp[]): Promise<KicadEditOp[]> {
    const resolved: KicadEditOp[] = []
    for (const op of ops) {
      if (op.op !== 'place_symbol') {
        resolved.push(op)
        continue
      }
      if (!this.symbols) throw new KicadDocumentError('符号库不可用')
      const { text } = await this.symbols.getSymbol(dirname(resolve(path)), op.libId)
      // A root sheet is named after its KiCad project, so its file name is the project name.
      resolved.push({ ...op, symbolText: text, project: basename(path, extname(path)) })
    }
    return resolved
  }

  /** Writes a blank schematic or board; refuses to replace an existing file. */
  async create(path: string, access: FileAccessContext): Promise<KicadDocumentSnapshot> {
    const key = resolve(path)
    const kind = documentKind(key)
    if (!this.files.writeNewFile) throw new KicadDocumentError('无法新建文件')
    const blank = kind === 'schematic' ? blankSchematic() : blankBoard()
    await this.files.withAccess(access, () => this.files.writeNewFile!(key, blank))
    return this.attach(key, access)
  }

  /** Opens (or re-attaches to) a schematic for a view. */
  async open(path: string, access: FileAccessContext): Promise<KicadDocumentSnapshot> {
    const document = await this.ensure(path, access)
    document.views += 1
    return this.refreshFromDisk(document, access)
  }

  /** Opens without registering a view (Agent reads and edits). */
  async attach(path: string, access: FileAccessContext): Promise<KicadDocumentSnapshot> {
    const document = await this.ensure(path, access)
    return this.refreshFromDisk(document, access)
  }

  isOpen(path: string): boolean {
    return this.documents.has(resolve(path))
  }

  snapshot(path: string): KicadDocumentSnapshot {
    return this.toSnapshot(this.require(path))
  }

  /** The open board's current model (read incrementally after edits). */
  board(path: string): KicadBoard {
    const document = this.require(path)
    if (document.kind !== 'board') throw new KicadDocumentError('不是电路板文件')
    return this.parserOf(document).parse(document.text)
  }

  private parserOf(document: OpenDocument): IncrementalBoardParser {
    document.boardParser ??= new IncrementalBoardParser()
    return document.boardParser
  }

  edit(
    path: string,
    ops: KicadEditOp[],
    origin: 'user' | 'agent',
    expectedRevision?: number,
  ): KicadEditOutcome {
    const document = this.require(path)
    if (expectedRevision !== undefined && expectedRevision !== document.revision) {
      throw new KicadDocumentError('STALE_REVISION: 文件已被更新，请在最新状态上重试')
    }
    if (ops.length === 0) return { snapshot: this.toSnapshot(document), changed: false }
    const boardOps = ops.filter((op) => BOARD_OPS.has(op.op))
    if (boardOps.length !== (document.kind === 'board' ? ops.length : 0)) {
      throw new KicadDocumentError(
        document.kind === 'board' ? '电路板不接受原理图操作' : '原理图不接受电路板操作',
      )
    }
    const { text: next, change } =
      document.kind === 'board'
        ? applyBoardEditsWithChange(document.text, ops as BoardEditOp[], (text) =>
            this.parserOf(document).parse(text),
          )
        : applySchematicEditsWithChange(document.text, ops as SchematicEditOp[])
    if (next === document.text) return { snapshot: this.toSnapshot(document), changed: false }
    if (origin === 'agent' && !document.review) {
      document.review = { origin: 'agent', baselineText: document.text }
      document.editedDuringReview = false
    } else if (origin === 'user' && document.review) {
      document.editedDuringReview = true
    }
    this.replaceText(document, next, change)
    return { snapshot: this.toSnapshot(document), changed: true }
  }

  undo(path: string): KicadDocumentSnapshot {
    const document = this.require(path)
    const step = document.undo.pop()
    if (step) {
      document.redo.push(step)
      document.text = applyBackward(document.text, step)
      this.afterHistoryMove(document, invertChange(step))
    }
    return this.toSnapshot(document)
  }

  redo(path: string): KicadDocumentSnapshot {
    const document = this.require(path)
    const step = document.redo.pop()
    if (step) {
      document.undo.push(step)
      document.text = applyForward(document.text, step)
      this.afterHistoryMove(document, step)
    }
    return this.toSnapshot(document)
  }

  review(path: string, action: 'accept' | 'revert'): KicadDocumentSnapshot {
    const document = this.require(path)
    const review = document.review
    if (!review) return this.toSnapshot(document)
    if (
      action === 'revert' &&
      document.editedDuringReview &&
      review.baselineText !== document.text
    ) {
      // Going back to the baseline would also throw away the user's own edits made since.
      throw new KicadDocumentError(
        'REVIEW_MIXED: 审阅期间你也做了修改，不能整体撤销 Agent 的改动；请用撤销（⌘Z）逐步回退，或选择“全部保留”',
      )
    }
    document.review = null
    document.editedDuringReview = false
    if (action === 'revert' && review.baselineText !== document.text) {
      this.replaceText(document, review.baselineText)
    } else {
      document.revision += 1
      this.notify({ path: document.path, revision: document.revision })
    }
    return this.toSnapshot(document)
  }

  async save(path: string, force: boolean, access: FileAccessContext): Promise<KicadSaveResult> {
    const document = this.require(path)
    const text = document.text
    // KiCad must be able to read the result before anything is written.
    const check =
      document.kind === 'board'
        ? ((await this.kicad.checkBoard?.(document.path, text)) ?? { status: 'missing' as const })
        : await this.kicad.checkSchematic(document.path, text)
    if (check.status === 'failed') {
      return {
        status: 'invalid',
        message: `KiCad 无法读取修改后的${document.kind === 'board' ? '电路板' : '原理图'}，文件未保存：${check.message}`,
        snapshot: this.toSnapshot(document),
      }
    }
    const result = await this.files.withAccess(access, () =>
      this.files.saveTextDocument({
        filePath: document.path,
        content: text,
        expectedHash: document.savedHash,
        force,
      }),
    )
    if (result.status === 'conflict') {
      document.externalChange = true
      return { status: 'conflict', snapshot: this.toSnapshot(document) }
    }
    document.savedText = text
    document.savedHash = result.snapshot.hash
    document.diskStamp = await this.stamp(document.path, access)
    document.externalChange = false
    document.lastSave = {
      at: this.now(),
      validation: check.status === 'ok' ? 'kicad' : 'unchecked',
      ...(check.status === 'ok' ? { kicadVersion: check.version } : {}),
    }
    document.revision += 1
    this.notify({ path: document.path, revision: document.revision })
    return { status: 'saved', snapshot: this.toSnapshot(document) }
  }

  async reload(path: string, access: FileAccessContext): Promise<KicadDocumentSnapshot> {
    const document = this.require(path)
    const disk = await this.read(document.path, access)
    document.diskStamp = await this.stamp(document.path, access)
    this.pushHistory(document, changeBetween(document.text, disk.content))
    document.redo = []
    document.text = disk.content
    document.savedText = disk.content
    document.savedHash = disk.hash
    document.externalChange = false
    document.review = null
    document.editedDuringReview = false
    document.revision += 1
    this.notify({ path: document.path, revision: document.revision })
    return this.toSnapshot(document)
  }

  /**
   * A view's periodic check: null when nothing changed since `revision`, so a large document
   * is not sent again every few seconds.
   */
  async poll(
    path: string,
    revision: number,
    access: FileAccessContext,
  ): Promise<KicadDocumentSnapshot | null> {
    const snapshot = await this.checkDisk(path, access)
    return snapshot.revision === revision ? null : snapshot
  }

  private async stamp(path: string, access: FileAccessContext): Promise<string | null> {
    if (!this.files.statFile) return null
    try {
      const info = await this.files.withAccess(access, () => this.files.statFile!(path))
      return `${info.size}:${info.modifiedAt}`
    } catch {
      return null
    }
  }

  async checkDisk(path: string, access: FileAccessContext): Promise<KicadDocumentSnapshot> {
    return this.refreshFromDisk(this.require(path), access)
  }

  async erc(path: string): Promise<SchematicErcResult> {
    const document = this.require(path)
    const revision = document.revision
    const result = await this.kicad.ercSchematic(document.path, document.text)
    if (result.status === 'ok') {
      return { status: 'ok', kicadVersion: result.version, violations: result.violations, revision }
    }
    if (result.status === 'failed') {
      return { status: 'failed', kicadVersion: result.version, message: result.message }
    }
    return { status: 'missing', ...(result.problem ? { problem: result.problem } : {}) }
  }

  /** A view closed. The document stays while another view or unsaved edits need it. */
  close(path: string, discard: boolean): void {
    const document = this.documents.get(resolve(path))
    if (!document) return
    document.views = Math.max(0, document.views - 1)
    if (document.views === 0 && (discard || document.text === document.savedText)) {
      this.documents.delete(document.path)
    }
  }

  private async ensure(path: string, access: FileAccessContext): Promise<OpenDocument> {
    const key = resolve(path)
    const kind = documentKind(key)
    const existing = this.documents.get(key)
    if (existing) return existing
    const disk = await this.read(key, access)
    // Fail early on files Studio cannot read, so the view can fall back to KiCad's own picture.
    parseDocument(kind, disk.content)
    const document: OpenDocument = {
      path: key,
      kind,
      text: disk.content,
      savedText: disk.content,
      savedHash: disk.hash,
      revision: 1,
      undo: [],
      redo: [],
      lastChange: null,
      review: null,
      editedDuringReview: false,
      externalChange: false,
      lastSave: null,
      views: 0,
      diskStamp: await this.stamp(key, access),
    }
    this.documents.set(key, document)
    return document
  }

  /**
   * Another program (often the Agent writing the file directly) changed it: take the new text
   * when nothing here is unsaved and mark what changed for review; otherwise only flag it.
   */
  private async refreshFromDisk(
    document: OpenDocument,
    access: FileAccessContext,
  ): Promise<KicadDocumentSnapshot> {
    // Unchanged size and time: the file is what we last read or wrote; skip reading it.
    const stamp = await this.stamp(document.path, access)
    if (stamp !== null && stamp === document.diskStamp) return this.toSnapshot(document)
    let disk: FsTextDocumentSnapshot
    try {
      disk = await this.read(document.path, access)
    } catch {
      return this.toSnapshot(document)
    }
    document.diskStamp = stamp
    if (disk.hash === document.savedHash) return this.toSnapshot(document)
    if (document.text !== document.savedText) {
      if (!document.externalChange) {
        document.externalChange = true
        document.revision += 1
        this.notify({ path: document.path, revision: document.revision })
      }
      return this.toSnapshot(document)
    }
    try {
      parseDocument(document.kind, disk.content)
    } catch {
      // Half-written or broken: keep showing the last good text until it settles.
      return this.toSnapshot(document)
    }
    if (!document.review) {
      document.review = { origin: 'external', baselineText: document.text }
      document.editedDuringReview = false
    }
    this.pushHistory(document, changeBetween(document.text, disk.content))
    document.redo = []
    document.text = disk.content
    document.savedText = disk.content
    document.savedHash = disk.hash
    document.revision += 1
    this.notify({ path: document.path, revision: document.revision })
    return this.toSnapshot(document)
  }

  private async read(path: string, access: FileAccessContext): Promise<FsTextDocumentSnapshot> {
    const disk = await this.files.withAccess(access, () => this.files.readTextDocument(path))
    if (disk.size > MAX_DOCUMENT_BYTES)
      throw new KicadDocumentError('文件超过 128 MB，无法在 Studio 中编辑')
    return disk
  }

  private pushHistory(document: OpenDocument, step: HistoryStep): void {
    document.undo.push(step)
    if (document.undo.length > MAX_HISTORY) document.undo.shift()
  }

  private replaceText(document: OpenDocument, next: string, change?: TextChange): void {
    const step = change ?? changeBetween(document.text, next)
    this.pushHistory(document, step)
    document.redo = []
    document.text = next
    if (document.review && document.review.baselineText === next) document.review = null
    this.bump(document, step)
  }

  private afterHistoryMove(document: OpenDocument, change: TextChange): void {
    if (document.review && document.review.baselineText === document.text) document.review = null
    this.bump(document, change)
  }

  /** A new revision; `change` (when the text changed) is kept for patching views. */
  private bump(document: OpenDocument, change: TextChange | null): void {
    const from = document.revision
    document.revision += 1
    document.lastChange = change ? { from, to: document.revision, change } : null
    this.notify({ path: document.path, revision: document.revision })
  }

  /**
   * The pieces the text changed by from `revision` to the current one, when that is the last
   * change; null otherwise (callers then compare texts).
   */
  changeSince(path: string, revision: number): TextChange | null {
    const document = this.documents.get(resolve(path))
    const last = document?.lastChange
    return last && last.from === revision && last.to === document.revision ? last.change : null
  }

  /**
   * A KiCad result computed for `text` applies only while the document still holds that text.
   * Saving or accepting a review bumps the revision without changing the text; that is fine.
   */
  private requireUnchanged(document: OpenDocument, text: string, action: string): void {
    if (document.text !== text) {
      throw new KicadDocumentError(
        `STALE_REVISION: ${action}期间电路板又被修改了，结果已作废，请再试一次`,
      )
    }
  }

  /**
   * After an Agent call on a document no view shows: drop the parsed board (it can be about
   * 2 GB for a very large board) and close the document when nothing in it is pending.
   */
  releaseIdle(path: string): void {
    const document = this.documents.get(resolve(path))
    if (!document || document.views > 0) return
    document.boardParser = undefined
    if (document.text === document.savedText && !document.review) {
      this.documents.delete(document.path)
    }
  }

  private require(path: string): OpenDocument {
    const document = this.documents.get(resolve(path))
    if (!document) throw new KicadDocumentError('NOT_OPEN: 文件没有在 Studio 中打开')
    return document
  }

  private toSnapshot(document: OpenDocument): KicadDocumentSnapshot {
    return {
      path: document.path,
      fileName: basename(document.path),
      text: document.text,
      revision: document.revision,
      dirty: document.text !== document.savedText,
      canUndo: document.undo.length > 0,
      canRedo: document.redo.length > 0,
      review: document.review,
      externalChange: document.externalChange,
      lastSave: document.lastSave,
    }
  }
}
