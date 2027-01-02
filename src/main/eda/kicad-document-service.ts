import { diffBoards } from '../../shared/eda/kicad-schematic-diff'
import { BoardViewSignals } from './board-view-signals'
import { exportDsn, importSes, type AutorouteOptions } from '../../shared/eda/kicad-specctra'
import { parseBoardRules } from '../../shared/eda/kicad-rules'
import { routeDsn } from './freerouting-engine'
import type { AutorouteStatus } from '../../shared/ipc/eda'
/**
 * Single owner of open KiCad design documents — schematics and boards (ADR 0054). Holds each file's current text, the text
 * last saved, undo/redo history and changes under review. The workbench view and the Agent edit
 * the same document through the same operations; only an explicit save writes the file, and
 * only after KiCad itself has loaded the edited text (when KiCad is installed).
 */
import { basename, dirname, extname, relative, resolve } from 'node:path'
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
import {
  annotation,
  childSheetFile,
  inferredRoot,
  loadSheetProject,
  nextPageNumber,
  pageReference,
  referenceAllocator,
  type ProjectPage,
  type SheetProject,
  type SheetFileAccess,
} from './kicad-sheet-project'
import { list, lists, parseSexpr, str } from '../../shared/eda/sexpr'
import { instanceNode } from '../../shared/eda/kicad-schematic-hierarchy'
import { projectConnectivity } from './kicad-project-connectivity'
import { blankSchematic, escapeLabel } from '../../shared/eda/kicad-schematic-create'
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
  HierarchyEditRequest,
  SchematicPageInfo,
  SchematicPageContext,
  BoardDrcResult,
  SchematicErcResult,
  KicadSaveResult,
} from '../../shared/ipc/eda'
import type { FsSaveTextDocumentResult, FsTextDocumentSnapshot } from '../../shared/ipc/fs'
import type { FileAccessContext } from '../fs/file-service'
import type {
  ReadOnlySheetOverlay,
  KicadCheckResult,
  KicadDrcResult,
  KicadErcResult,
} from '../kicad/kicad-cli'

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
  'add_routes',
  'reshape_copper',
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
  ercSchematic(
    sourcePath: string,
    text: string,
    overlays?: ReadOnlySheetOverlay,
  ): Promise<KicadErcResult>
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
  conflictHash?: string
  diskChanges?: string
  lastSave: KicadDocumentSnapshot['lastSave']
  views: number
  /** `${size}:${mtime}` of the file as last read or written; null when unknown. */
  diskStamp: string | null
  /** While the file service is committing, another read must not replace its baseline. */
  writing?: boolean
  /**
   * Boards only, made on first use: keeps the parsed tree so an edit re-reads only what
   * changed. A large board's tree is big (about 2 GB for an 85 MB file), so it is not built
   * just to open a document.
   */
  boardParser?: IncrementalBoardParser
}

const ANNOTATED_REFERENCE = /^[^\s\d?][^\s?]*\d$/
const MAX_HISTORY = 200
const MAX_DOCUMENT_BYTES = 128 * 1024 * 1024

export class KicadDocumentError extends Error {}

export class KicadDocumentService {
  private readonly linkedSteps = new WeakMap<
    TextChange,
    Array<{ path: string; step: TextChange }>
  >()
  private readonly reviewPeers = new WeakMap<
    NonNullable<OpenDocument['review']>,
    Set<OpenDocument>
  >()
  // Only the transition back to a pending review's baseline needs metadata.
  // Redo already has the baseline text in memory, even on a large board.
  private readonly redoReviews = new WeakMap<
    HistoryStep,
    {
      origin: NonNullable<OpenDocument['review']>['origin']
      mixed: boolean
      group?: Set<OpenDocument>
    }
  >()
  private readonly routingJobs = new WeakMap<
    OpenDocument,
    { controller: AbortController; status: AutorouteStatus }
  >()
  readonly boardView = new BoardViewSignals()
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
    signal?: AbortSignal,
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
    const startRevision = document.revision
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
    signal?.throwIfAborted()
    this.requireUnchanged(document, startText, '从原理图更新')
    if (document.revision !== startRevision)
      throw new KicadDocumentError('电路板已变化，请重新读取')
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

  autorouteStatus(path: string): AutorouteStatus {
    return this.routingJobs.get(this.require(path))?.status ?? { phase: 'idle', message: '' }
  }
  cancelAutoroute(path: string): AutorouteStatus {
    const job = this.routingJobs.get(this.require(path))
    if (job?.status.phase === 'running') job.controller.abort()
    return this.autorouteStatus(path)
  }
  startAutoroute(
    path: string,
    revision: number,
    options: AutorouteOptions,
    access: FileAccessContext,
  ): AutorouteStatus {
    const doc = this.require(path)
    if (doc.kind !== 'board' || doc.revision !== revision)
      throw new KicadDocumentError('电路板已变化，请重新开始')
    if (doc.review) throw new KicadDocumentError('请先保留或撤销当前待审阅改动')
    const previous = this.autorouteStatus(path)
    if (previous.phase === 'running' || previous.phase === 'checking')
      throw new KicadDocumentError('已有自动布线任务')
    const job = {
      controller: new AbortController(),
      status: { phase: 'running', message: '正在导出 DSN', revision } as AutorouteStatus,
    }
    const signal = job.controller.signal
    this.routingJobs.set(doc, job)
    const current = () => {
      signal.throwIfAborted()
      if (this.documents.get(doc.path) !== doc || doc.revision !== revision || doc.review)
        throw new KicadDocumentError('电路板已变化，未导入本次结果')
    }
    const work = async () => {
      const source = await this.rulesSource(path, access)
      current()
      const board = this.board(path)
      const design = exportDsn(board, parseBoardRules(source.project, source.dru), options)
      const session = await routeDsn(design.dsn, signal, (update) =>
        Object.assign(job.status, update),
      )
      current()
      const ops = importSes(session, design)
      if (!ops.length) {
        job.status = { ...job.status, phase: 'checking', message: '没有新增走线，KiCad 正在检查' }
        const drc = await this.drc(path)
        job.status = { ...job.status, phase: 'done', message: '没有新增走线', drc }
        return
      }
      const parser = new IncrementalBoardParser()
      const routed = applyBoardEditsWithChange(doc.text, ops, (text) => parser.parse(text))
      if (board.zones.some((z) => !z.keepout)) {
        job.status.message = 'KiCad 正在重填覆铜'
        const filled = await this.kicad.refillZones?.(doc.path, routed.text)
        current()
        if (filled?.status !== 'ok') throw new Error('KiCad 未能重填覆铜，本次结果未导入')
        const zones = zoneFillsFrom(filled.text)
        if (zones.length) {
          const refill = applyBoardEditsWithChange(
            routed.text,
            [{ op: 'set_zone_fills', zones }],
            (text) => parser.parse(text),
          )
          routed.text = refill.text
          routed.change.push(...refill.change)
        }
      }
      current()
      const result = this.commitEdit(doc, routed.text, routed.change, 'autorouter')
      job.status = {
        ...job.status,
        revision: result.snapshot.revision,
        phase: 'checking',
        message: '结果已进入审阅，KiCad 正在检查',
      }
      const drc = await this.drc(path)
      job.status = { ...job.status, phase: 'done', message: '自动布线结束', drc }
    }
    void work().catch((e) => {
      job.status = {
        ...job.status,
        phase: signal.aborted ? 'cancelled' : 'failed',
        message: signal.aborted
          ? '已取消，本次结果已丢弃'
          : e instanceof Error
            ? e.message
            : String(e),
      }
    })
    return job.status
  }
  /** KiCad fills every zone of the open board; only the zones are taken back, as one edit. */
  async fillZones(
    path: string,
    origin: 'user' | 'agent',
    signal?: AbortSignal,
  ): Promise<{ snapshot: KicadDocumentSnapshot; zones: number }> {
    const document = this.require(path)
    if (document.kind !== 'board') throw new KicadDocumentError('只有电路板可以填充覆铜')
    if (!this.kicad.refillZones) throw new KicadDocumentError('填充覆铜需要 KiCad')
    const startText = document.text
    const startRevision = document.revision
    const result = await this.kicad.refillZones(document.path, startText)
    if (result.status === 'missing') {
      throw new KicadDocumentError('KICAD_MISSING: 覆铜由 KiCad 在后台计算填充，请先安装 KiCad')
    }
    if (result.status === 'failed')
      throw new KicadDocumentError(`KiCad 填充覆铜失败：${result.message}`)
    // A fill computed for the board as it was would be wrong for the board as it is now.
    signal?.throwIfAborted()
    this.requireUnchanged(document, startText, '填充覆铜')
    const zones = zoneFillsFrom(result.text)
    const snapshot = zones.length
      ? this.edit(document.path, [{ op: 'set_zone_fills', zones }], origin, startRevision).snapshot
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

  private async sheetProject(
    file: string,
    access: SheetFileAccess,
    root?: string,
  ): Promise<SheetProject> {
    const current = this.require(file)
    if (current.kind !== 'schematic') throw new KicadDocumentError('请选择原理图')
    const read = async (path: string) => {
      if (documentKind(path) !== 'schematic')
        throw new KicadDocumentError('根图必须是 .kicad_sch 文件')
      const disk = await this.read(path, access)
      return this.documents.get(path)?.text ?? disk.content
    }
    const model = parseKicadSchematic(current.text)
    const hinted = inferredRoot(current.path, model)
    let rootPath = root ? resolve(root) : hinted
    // A blank child has no placed-symbol instance from which to infer its parent.
    // Search only directories the existing workspace FileService authorizes.
    if (
      !root &&
      access.listSheetFiles &&
      (hinted !== current.path || !list(model.root, 'sheet_instances'))
    ) {
      const matches: string[] = []
      for (let dir = dirname(current.path); ; dir = dirname(dir)) {
        const entries = await access.listSheetFiles(dir).catch(() => null)
        if (!entries) break
        const candidates = entries.filter(
          (name) =>
            name.endsWith('.kicad_sch') && (hinted === current.path || name === basename(hinted)),
        )
        for (const name of candidates) {
          const candidate = resolve(dir, name)
          if (candidate === current.path) continue
          const source = this.documents.get(candidate)?.text ?? (await read(candidate))
          const candidateModel = parseKicadSchematic(source)
          if (
            !candidateModel.sheets.length ||
            (!list(candidateModel.root, 'sheet_instances') &&
              !entries.includes(name.replace(/\.kicad_sch$/i, '.kicad_pro')))
          )
            continue
          const graph = await loadSheetProject(candidate, (path) =>
            path === candidate ? Promise.resolve(source) : read(path),
          )
          if (graph.pages.some((p) => p.file === current.path)) matches.push(candidate)
        }
        if (matches.length || dir === dirname(dir)) break
      }
      if (matches.length > 1)
        throw new KicadDocumentError('多个工程引用此子图，请从目标工程根图双击子图框进入')
      if (matches.length) rootPath = matches[0]
      else if (hinted === current.path && !list(model.root, 'sheet_instances'))
        throw new KicadDocumentError('子图缺少根图上下文，请从工程根图双击子图框进入')
    }
    const project = await loadSheetProject(rootPath, read)
    if (!project.pages.some((page) => page.file === current.path))
      throw new KicadDocumentError('当前文件不在指定根图的层级中')
    return project
  }

  async schematicPages(
    file: string,
    access: SheetFileAccess,
    root?: string,
  ): Promise<SchematicPageInfo[]> {
    const project = await this.sheetProject(file, access, root)
    const nets = project.pages.length > 1 ? projectConnectivity(project) : undefined
    return project.pages.map((page) => ({
      nets: page.file === resolve(file) ? nets?.get(page.path) : undefined,
      root: project.root,
      instance: page.path,
      file: page.file,
      name: page.name,
      parent: page.parent?.path ?? null,
      sheetUuid: page.sheetUuid,
      labels: page.model.labels
        .filter((l) => l.kind === 'hierarchical_label')
        .map((l) => ({ text: l.text, shape: l.shape })),
    }))
  }

  private assertCurrent(project: SheetProject): void {
    for (const [path, source] of project.files) {
      const current = this.documents.get(path)
      if (current && (current.text !== source.text || current.externalChange))
        throw new KicadDocumentError('工程内有文件已修改，请刷新后重试：' + basename(path))
    }
  }

  async editRequest(
    file: string,
    ops: KicadEditOp[],
    origin: 'user' | 'agent',
    revision: number,
    access: SheetFileAccess,
    context?: SchematicPageContext,
  ): Promise<KicadEditOutcome> {
    const resolved = await this.resolveOps(file, ops)
    const addsPort = resolved.some(
      (op) => op.op === 'add_label' && op.kind === 'hierarchical_label',
    )
    if (
      !addsPort &&
      !resolved.some(
        (op) => op.op === 'place_symbol' || (op.op === 'set_field' && op.field === 'Reference'),
      )
    )
      return this.edit(file, resolved, origin, revision)
    const project = await this.sheetProject(file, access, context?.root)
    const pages = project.pages.filter((page) => page.file === resolve(file))
    const active = context ? pages.find((p) => p.path === context.instance) : pages[0]
    if (!active) throw new KicadDocumentError('子图实例已变化')
    const allocator = referenceAllocator(project)
    const edits: KicadEditOp[] = []
    for (const op of resolved) {
      if (op.op === 'place_symbol') {
        const def = parseSexpr(op.symbolText)
        const prefix =
          str(
            lists(def, 'property').find((p) => str(p, 1) === 'Reference'),
            2,
            'U',
          ).replace(/\?+$/, '') || 'U'
        const requested = op.reference?.trim()
        const reference = requested?.endsWith('?') ? undefined : requested
        if (reference && !ANNOTATED_REFERENCE.test(reference))
          throw new KicadDocumentError('位号须以编号结尾')
        if (reference && allocator.conflicts(reference, op.libId, op.unit ?? 1))
          throw new KicadDocumentError('工程中已存在位号 ' + reference)
        if (reference) allocator.reserve(reference, op.libId, op.unit ?? 1)
        const instances = pages.map((p) => ({
          path: p.path,
          reference:
            p.path === active.path && reference
              ? reference
              : allocator.next(prefix, op.libId, op.unit ?? 1),
        }))
        edits.push({
          ...op,
          project: project.project,
          instances,
          reference: instances[0].reference,
        })
      } else if (op.op === 'set_field' && op.field === 'Reference') {
        const symbol = active.model.symbols.find((s) => s.uuid === op.uuid)
        if (!symbol || !ANNOTATED_REFERENCE.test(op.value))
          throw new KicadDocumentError('位号须以编号结尾')
        if (op.value !== pageReference(project.project, active, symbol) && allocator.has(op.value))
          throw new KicadDocumentError('工程中已存在位号 ' + op.value)
        allocator.reserve(op.value)
        edits.push({
          op: 'set_instance_reference',
          project: project.project,
          path: active.path,
          uuid: op.uuid,
          reference: op.value,
          primary: active === pages[0],
        })
      } else edits.push(op)
    }
    this.assertCurrent(project)
    if (addsPort && active.parent) {
      if (edits.some((op) => BOARD_OPS.has(op.op)))
        throw new KicadDocumentError('原理图不接受电路板操作')
      const pageOps = edits as SchematicEditOp[]
      const plans = new Map<string, SchematicEditOp[]>([[active.file, pageOps]])
      const labels = pageOps.flatMap((op) =>
        op.op === 'add_label' && op.kind === 'hierarchical_label'
          ? [{ text: escapeLabel(op.text.trim()), shape: 'bidirectional' }]
          : [],
      )
      for (const page of pages) {
        if (!page.parent) continue
        const siblings = plans.get(page.parent.file) ?? []
        if (!siblings.some((op) => op.op === 'import_sheet_pins' && op.uuid === page.sheetUuid))
          siblings.push({ op: 'import_sheet_pins', uuid: page.sheetUuid, labels })
        plans.set(page.parent.file, siblings)
      }
      const prepared = await this.prepareSheetEdits(plans, project, project, access)
      this.assertCurrent(project)
      if (this.require(file).revision !== revision)
        throw new KicadDocumentError('原理图已变化，请重试')
      this.applySheetChanges(prepared, origin)
      return { snapshot: this.snapshot(file), changed: !!prepared.length }
    }
    return this.edit(file, edits, origin, revision)
  }

  async editHierarchy(request: HierarchyEditRequest, access: FileAccessContext) {
    const current = this.require(request.path)
    const project = await this.sheetProject(current.path, access, request.root)
    const active = project.pages.find((p) => p.file === current.path && p.path === request.instance)
    if (!active || current.revision !== request.revision)
      throw new KicadDocumentError('工程页已变化，请重试')
    const { action } = request
    const plans = new Map<string, SchematicEditOp[]>()
    let touched = project
    let newFile: { path: string; text: string } | undefined
    if (action.kind === 'annotate') {
      for (const [file, ops] of annotation(project, true)) plans.set(file, ops)
    } else if (action.kind === 'import') {
      const child = project.pages.find((p) => p.parent === active && p.sheetUuid === action.uuid)
      if (!child) throw new KicadDocumentError('子图已变化')
      plans.set(current.path, [
        {
          op: 'import_sheet_pins',
          uuid: action.uuid,
          labels: child.model.labels.filter((l) => l.kind === 'hierarchical_label'),
        },
      ])
    } else {
      const child = childSheetFile(project.root, current.path, action.file)
      const uuid = crypto.randomUUID()
      let pageNumber = nextPageNumber(project)
      const pages = project.pages
        .filter((p) => p.file === current.path)
        .map((p) => ({ parent: p.path, page: pageNumber++ }))
      const ops: SchematicEditOp[] = [
        {
          op: 'add_sheet',
          name: action.name,
          file: action.file,
          at: action.at,
          size: action.size,
          uuid,
          project: project.project,
          pages,
        },
      ]
      const preview = applySchematicEditsWithChange(current.text, ops).text
      const blank = action.kind === 'create' ? blankSchematic(undefined, false) : undefined
      if (blank && project.files.has(child))
        throw new KicadDocumentError('该文件已在工程内，请选择引用')
      touched = await loadSheetProject(project.root, async (file) => {
        if (file === current.path) return preview
        if (file === child && blank) return blank
        const existing = project.files.get(file)
        if (existing) return existing.text
        const disk = await this.read(file, access)
        return this.documents.get(file)?.text ?? disk.content
      })
      ops.push({
        op: 'import_sheet_pins',
        uuid,
        labels: touched.files
          .get(child)!
          .model.labels.filter((l) => l.kind === 'hierarchical_label'),
      })
      plans.set(current.path, ops)
      for (const [file, extra] of annotation(
        touched,
        false,
        new Set(project.pages.map((p) => p.path)),
      ))
        plans.set(file, [...(plans.get(file) ?? []), ...extra])
      let nextPage = nextPageNumber(touched)
      for (const page of touched.pages) {
        for (const frame of page.model.sheets) {
          const instance = { project: touched.project, path: page.path }
          if (instanceNode(frame.node, instance)) continue
          const fileOps = plans.get(page.file) ?? []
          fileOps.push({ op: 'set_sheet_page', uuid: frame.uuid, page: nextPage++, ...instance })
          plans.set(page.file, fileOps)
        }
      }
      if (blank) newFile = { path: child, text: blank }
    }
    const prepared = await this.prepareSheetEdits(plans, project, touched, access)
    const check = () => {
      this.assertCurrent(project)
      if (
        current.revision !== request.revision ||
        prepared.some(
          (p) => p.document.text !== p.before || this.documents.get(p.document.path) !== p.document,
        )
      )
        throw new KicadDocumentError('原理图已变化，请重试')
    }
    check()
    if (newFile) {
      if (!this.files.writeNewFile) throw new KicadDocumentError('无法新建子图')
      const { path, text } = newFile
      await this.files.withAccess(access, () => this.files.writeNewFile!(path, text))
      try {
        check()
      } catch {
        throw new KicadDocumentError('父图已变化。空白子图已新建，请用“引用已有文件”重试：' + path)
      }
    }
    this.applySheetChanges(prepared, 'user')
    return {
      snapshot: this.toSnapshot(current),
      changedFiles: [
        ...new Set([...prepared.map((p) => p.document.path), ...(newFile ? [newFile.path] : [])]),
      ],
    }
  }

  private async prepareSheetEdits(
    plans: Map<string, SchematicEditOp[]>,
    project: SheetProject,
    touched: SheetProject,
    access: FileAccessContext,
  ) {
    // Compute all replacements before updating any open document.
    const prepared: Array<{
      document: OpenDocument
      before: string
      text: string
      change: TextChange
    }> = []
    for (const [file, ops] of plans) {
      const document = await this.ensure(file, access)
      const source = project.files.get(file) ?? touched.files.get(file)
      if (document.text !== source?.text) throw new KicadDocumentError('子图已被修改，请重试')
      const result = applySchematicEditsWithChange(document.text, ops)
      if (result.text !== document.text)
        prepared.push({ document, before: document.text, ...result })
    }
    return prepared
  }

  private applySheetChanges(
    prepared: Array<{ document: OpenDocument; before: string; text: string; change: TextChange }>,
    origin: 'user' | 'agent',
  ) {
    const linked = prepared.map((p) => ({ path: p.document.path, step: p.change }))
    for (const item of prepared) {
      if (origin === 'agent' && !item.document.review) {
        item.document.review = { origin: 'agent', baselineText: item.before }
        item.document.editedDuringReview = false
      } else if (origin === 'user' && item.document.review) item.document.editedDuringReview = true
      if (linked.length > 1) this.linkedSteps.set(item.change, linked)
      this.replaceText(item.document, item.text, item.change)
    }
    if (origin === 'agent' && prepared.length > 1) {
      const peers = new Set<OpenDocument>()
      for (const { document } of prepared) {
        if (!document.review) continue
        peers.add(document)
        for (const peer of this.reviewPeers.get(document.review) ?? []) {
          if (peer.review && this.reviewPeers.get(peer.review)?.has(document)) peers.add(peer)
        }
      }
      for (const peer of peers) this.reviewPeers.set(peer.review!, peers)
    }
  }

  async createProject(path: string, access: FileAccessContext) {
    if (!path.endsWith('.kicad_pro') || !basename(path).slice(0, -10).trim())
      throw Error('请填写工程名')
    const stem = resolve(path).slice(0, -10)
    const files = ['.kicad_pro', '.kicad_sch', '.kicad_pcb'].map((ext) => stem + ext)
    if (!this.files.writeNewFile || !this.files.statFile) throw Error('无法新建工程')
    await this.files.withAccess(access, async () => {
      for (const file of files) {
        try {
          await this.files.statFile!(file)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
          throw error
        }
        throw Error(basename(file) + ' 已存在，请换一个名字，原文件不会被覆盖')
      }
      const created: string[] = []
      try {
        await this.files.writeNewFile!(
          files[0],
          JSON.stringify({ meta: { filename: basename(path), version: 1 } }, null, 2) + '\n',
        )
        created.push(files[0])
        for (const file of files.slice(1)) {
          await this.create(file, access)
          created.push(file)
        }
      } catch (error) {
        const missing: string[] = []
        for (const file of files)
          try {
            await this.files.statFile!(file)
          } catch {
            missing.push(basename(file))
          }
        throw Error(
          '工程未完整创建。已创建 ' +
            (created.map((f) => basename(f)).join('、') || '无') +
            '。缺少或无法读取 ' +
            (missing.join('、') || '无') +
            '。' +
            String(error),
        )
      }
    })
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

  /** Identifies the disk baseline even when a clean idle board reopens at revision 1. */
  savedHash(path: string): string {
    return this.require(path).savedHash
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
    origin: 'user' | 'agent' | 'autorouter',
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
    return this.commitEdit(document, next, change, origin)
  }

  private commitEdit(
    document: OpenDocument,
    next: string,
    change: TextChange,
    origin: 'user' | 'agent' | 'autorouter',
  ): KicadEditOutcome {
    if (
      document.kind === 'board' &&
      origin !== 'user' &&
      (document.externalChange || document.writing || document.review?.origin === 'external')
    )
      throw new KicadDocumentError('请先处理磁盘冲突或外部修改，当前草稿已保留')
    if (next === document.text) return { snapshot: this.toSnapshot(document), changed: false }
    if (origin !== 'user' && !document.review) {
      document.review = { origin, baselineText: document.text }
      document.editedDuringReview = false
    } else if (origin === 'user' && document.review) {
      document.editedDuringReview = true
    }
    this.replaceText(document, next, change)
    return { snapshot: this.toSnapshot(document), changed: true }
  }

  undo(path: string): KicadDocumentSnapshot {
    const document = this.require(path)
    return this.moveHistory(document, 'undo')
  }

  redo(path: string): KicadDocumentSnapshot {
    return this.moveHistory(this.require(path), 'redo')
  }

  private moveHistory(document: OpenDocument, direction: 'undo' | 'redo'): KicadDocumentSnapshot {
    const step = document[direction].at(-1)
    if (!step) return this.toSnapshot(document)
    const linked = this.linkedSteps.get(step) ?? [{ path: document.path, step }]
    const entries = linked.map((item) => {
      const target = this.documents.get(item.path)
      if (!target || target[direction].at(-1) !== item.step)
        throw new KicadDocumentError(
          '跨页操作的历史已变化，请先处理 ' + basename(item.path) + ' 中较新的改动',
        )
      return { target, step: item.step }
    })
    for (const { target, step } of entries) {
      const before = target.text
      const next = (direction === 'undo' ? applyBackward : applyForward)(before, step)
      target[direction].pop()
      target[direction === 'undo' ? 'redo' : 'undo'].push(step)
      if (direction === 'redo') {
        const pending = this.redoReviews.get(step)
        this.redoReviews.delete(step)
        if (pending && !target.review) {
          target.review = { origin: pending.origin, baselineText: before }
          target.editedDuringReview = pending.mixed
          if (pending.group) this.reviewPeers.set(target.review, pending.group)
        }
      }
      if (target.review?.baselineText === next) {
        if (direction === 'undo')
          this.redoReviews.set(step, {
            origin: target.review.origin,
            mixed: target.editedDuringReview,
            group: this.reviewPeers.get(target.review),
          })
        target.review = null
        target.editedDuringReview = false
      }
      target.text = next
      this.bump(target, direction === 'undo' ? invertChange(step) : step)
    }
    return this.toSnapshot(document)
  }

  review(
    path: string,
    action: 'accept' | 'revert',
    expectedRevision?: number,
  ): KicadDocumentSnapshot {
    const document = this.require(path)
    if (expectedRevision !== undefined && expectedRevision !== document.revision)
      throw new KicadDocumentError('文档已变化，请重新审阅')
    const review = document.review
    if (!review) return this.toSnapshot(document)
    const group = this.reviewPeers.get(review)
    const peers = group
      ? [...group].filter(
          (peer) =>
            peer.review &&
            this.reviewPeers.get(peer.review) === group &&
            this.documents.get(peer.path) === peer,
        )
      : [document]
    if (
      action === 'revert' &&
      peers.some((peer) => peer.editedDuringReview && peer.review!.baselineText !== peer.text)
    ) {
      throw new KicadDocumentError(
        'REVIEW_MIXED: 审阅期间你也做了修改，不能整体撤销 Agent 的改动；请用撤销（⌘Z）逐步回退，或选择“全部保留”',
      )
    }
    const prepared = []
    for (const peer of peers) {
      const baseline = peer.review!.baselineText
      peer.review = null
      peer.editedDuringReview = false
      if (action === 'revert' && baseline !== peer.text) {
        prepared.push({
          document: peer,
          before: peer.text,
          text: baseline,
          change: changeBetween(peer.text, baseline),
        })
      } else {
        peer.revision++
        this.notify({ path: peer.path, revision: peer.revision })
      }
    }
    this.applySheetChanges(prepared, 'user')
    return this.toSnapshot(document)
  }

  /** Compare against the disk version the user actually saw. A second external write
   * invalidates the comparison even when the local text did not change. */
  private recordConflict(document: OpenDocument, disk: FsTextDocumentSnapshot | null): void {
    const board = document.kind === 'board'
    if (document.externalChange && (!board || document.conflictHash === disk?.hash)) return
    document.externalChange = true
    if (board) {
      document.conflictHash = disk?.hash
      document.diskChanges = !disk
        ? '磁盘文件暂时不可读，请检查文件是否存在及访问权限。'
        : '磁盘文件已更改，文件较大，未展开对象明细。'
      if (disk && Math.max(disk.size, document.savedText.length) <= 4 * 1024 * 1024) {
        try {
          const before = parseKicadBoard(document.savedText),
            after = parseKicadBoard(disk.content)
          const diff = diffBoards(before, document.savedText, after, disk.content)
          const refs = new Set([...diff.added, ...diff.modified, ...diff.removed])
          const names = [
            ...new Set(
              [...after.footprints, ...before.footprints]
                .filter((fp) => refs.has(fp.uuid))
                .map((fp) => fp.reference),
            ),
          ].slice(0, 8)
          document.diskChanges =
            '磁盘相对上次保存 · 新增 ' +
            diff.added.length +
            '、修改 ' +
            diff.modified.length +
            '、删除 ' +
            diff.removed.length +
            ' 个带标识的对象' +
            (names.length ? ' · ' + names.join('、') : '')
        } catch {
          document.diskChanges = '磁盘内容暂时无法解析，已保留当前草稿。'
        }
      }
    }
    this.bump(document, null)
  }

  async save(
    path: string,
    force: boolean,
    access: FileAccessContext,
    expectedRevision?: number,
  ): Promise<KicadSaveResult> {
    const document = this.require(path)
    const board = document.kind === 'board'
    if (expectedRevision !== undefined && document.revision !== expectedRevision)
      throw new KicadDocumentError('文档已变化，请确认最新版本后保存')
    if (board && document.review)
      throw new KicadDocumentError('请先保留或撤销待审阅的修改，再保存电路板')
    if (
      board &&
      force &&
      (!document.externalChange || !document.conflictHash || expectedRevision !== document.revision)
    )
      throw new KicadDocumentError('请先比较最新的磁盘版本和草稿')
    if (board && document.externalChange && !force)
      return { status: 'conflict', snapshot: this.toSnapshot(document) }
    const comparedHash = board && force ? document.conflictHash : undefined
    const { text, revision, savedHash, externalChange } = document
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
    // A poll may be the first to notice an external replacement while
    // KiCad validates. Surface the normal conflict without writing anything.
    if (
      !force &&
      !externalChange &&
      document.externalChange &&
      this.documents.get(document.path) === document &&
      document.revision === revision + 1 &&
      document.text === text &&
      document.savedHash === savedHash &&
      !document.writing
    )
      return { status: 'conflict', snapshot: this.toSnapshot(document) }
    // The validated text and its expected disk hash must describe one revision,
    // even for an explicit overwrite. A reload may have won during validation.
    if (
      this.documents.get(document.path) !== document ||
      document.revision !== revision ||
      document.writing
    )
      throw new KicadDocumentError('文档已变化或正在保存，请确认当前版本后重试')
    document.writing = true
    let result: FsSaveTextDocumentResult
    try {
      result = await this.files.withAccess(access, () =>
        this.files.saveTextDocument({
          filePath: document.path,
          content: text,
          expectedHash: comparedHash ?? savedHash,
          force: force && !board,
        }),
      )
    } finally {
      document.writing = false
    }
    // FileService reads back the destination after rename. Another writer
    // can replace it in between. Never adopt their hash for our text, even
    // on a forced save. Keep the last verified baseline and local history.
    if (result.status === 'conflict' || result.snapshot.content !== text) {
      document.diskStamp = null
      this.recordConflict(document, result.status === 'conflict' ? result.current : result.snapshot)
      return { status: 'conflict', snapshot: this.toSnapshot(document) }
    }
    document.savedText = text
    document.savedHash = result.snapshot.hash
    document.diskStamp = `${result.snapshot.size}:${result.snapshot.modifiedAt}`
    document.externalChange = false
    document.conflictHash = undefined
    document.diskChanges = undefined
    document.lastSave = {
      at: this.now(),
      validation: check.status === 'ok' ? 'kicad' : 'unchecked',
      ...(check.status === 'ok' ? { kicadVersion: check.version } : {}),
    }
    document.revision += 1
    this.notify({ path: document.path, revision: document.revision })
    return { status: 'saved', snapshot: this.toSnapshot(document) }
  }

  async reload(
    path: string,
    access: FileAccessContext,
    expectedRevision?: number,
  ): Promise<KicadDocumentSnapshot> {
    const document = this.require(path)
    if (
      (expectedRevision !== undefined && expectedRevision !== document.revision) ||
      (document.kind === 'board' && document.externalChange && expectedRevision === undefined)
    )
      throw new KicadDocumentError('版本已变化，请重新比较后载入')
    const revision = document.revision
    // A newer write between stat and read must trigger another poll.
    const stamp = await this.stamp(document.path, access)
    const disk = await this.read(document.path, access)
    if (
      this.documents.get(document.path) !== document ||
      document.revision !== revision ||
      document.writing
    )
      throw new KicadDocumentError('文档已变化或正在保存，请重新加载')
    if (
      document.kind === 'board' &&
      document.externalChange &&
      disk.hash !== document.conflictHash
    ) {
      this.recordConflict(document, disk)
      throw new KicadDocumentError('磁盘版本再次变化，请重新比较后载入')
    }
    // As with disk polling, retain the good text, review and undo history
    // if a file was only partially written or cannot be parsed.
    parseDocument(document.kind, disk.content)
    document.diskStamp = stamp
    this.pushHistory(document, changeBetween(document.text, disk.content))
    this.clearRedo(document)
    document.text = disk.content
    document.savedText = disk.content
    document.savedHash = disk.hash
    document.externalChange = false
    document.conflictHash = undefined
    document.diskChanges = undefined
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
    access: SheetFileAccess,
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

  async erc(
    path: string,
    access?: SheetFileAccess,
    sheet?: SchematicPageContext,
  ): Promise<SchematicErcResult> {
    const document = this.require(path)
    const revision = document.revision
    const project = access ? await this.sheetProject(path, access, sheet?.root) : undefined
    const active = project?.pages.find(
      (p) => p.file === document.path && (!sheet || p.path === sheet.instance),
    )
    if (project && !active) throw new KicadDocumentError('子图实例已变化')
    const names: string[] = []
    for (let p: ProjectPage | null | undefined = active; p?.parent; p = p.parent)
      names.unshift(p.name)
    const result =
      project && project.pages.length > 1
        ? await this.kicad.ercSchematic(project.root, project.files.get(project.root)!.text, {
            sheet: '/' + names.join('/'),
            files: [...project.files]
              .filter(([file]) => file !== project.root)
              .map(([file, source]) => ({
                file: relative(dirname(project.root), file),
                text: source.text,
              })),
          })
        : await this.kicad.ercSchematic(document.path, document.text)
    if (project) this.assertCurrent(project)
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
    if (document.views === 0) this.routingJobs.get(document)?.controller.abort()
    if (document.views === 0 && discard) {
      this.clearRedo(document)
      this.documents.delete(document.path)
    }
    this.releaseIdle(path)
  }

  private async ensure(path: string, access: FileAccessContext): Promise<OpenDocument> {
    const key = resolve(path)
    const kind = documentKind(key)
    const existing = this.documents.get(key)
    if (existing) return existing
    const stamp = await this.stamp(key, access)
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
      diskStamp: stamp,
    }
    // Another tab or Agent may have opened and edited the same file during the reads.
    const opened = this.documents.get(key)
    if (opened) return opened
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
    const revision = document.revision
    const stamp = await this.stamp(document.path, access)
    if (stamp !== null && stamp === document.diskStamp) return this.toSnapshot(document)
    let disk: FsTextDocumentSnapshot
    try {
      disk = await this.read(document.path, access)
    } catch {
      if (document.kind === 'board' && !document.writing && revision === document.revision) {
        document.diskStamp = null
        this.recordConflict(document, null)
      }
      return this.toSnapshot(document)
    }
    if (document.writing || revision !== document.revision) return this.toSnapshot(document)
    document.diskStamp = stamp
    if (disk.hash === document.savedHash && !document.externalChange)
      return this.toSnapshot(document)
    // Undo can return to the saved baseline while a conflict is unresolved.
    // A poll must not adopt the other writer's text and erase local redo.
    // Only an explicit reload or successful save resolves the conflict.
    if (document.externalChange || document.text !== document.savedText) {
      this.recordConflict(document, disk)
      return this.toSnapshot(document)
    }
    try {
      parseDocument(document.kind, disk.content)
    } catch {
      // Do not allow another automated edit against a half-written board.
      if (document.kind === 'board') this.recordConflict(document, disk)
      return this.toSnapshot(document)
    }
    if (!document.review) {
      document.review = { origin: 'external', baselineText: document.text }
      document.editedDuringReview = false
    }
    this.pushHistory(document, changeBetween(document.text, disk.content))
    this.clearRedo(document)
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
    this.clearRedo(document)
    document.text = next
    if (document.review && document.review.baselineText === next) document.review = null
    this.bump(document, step)
  }

  /** Redo runs from the top. Drop the lost branch and everything based on
   * it, including further linked operations, preserving earlier valid steps. */
  private clearRedo(document: OpenDocument): void {
    if (!document.redo.length) return
    const removed = document.redo.splice(0)
    const changed = new Set<OpenDocument>()
    for (const step of removed) {
      for (const item of this.linkedSteps.get(step) ?? []) {
        const peer = this.documents.get(item.path)
        if (!peer) continue
        const index = peer.redo.indexOf(item.step)
        if (index < 0) continue
        removed.push(...peer.redo.splice(0, index + 1))
        changed.add(peer)
      }
    }
    for (const peer of changed) this.bump(peer, null)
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
    // Keep a closed, clean peer reachable while an open or dirty sheet can still
    // undo a shared operation. Drop the whole idle group when its last view closes.
    const peers = new Set([document])
    for (const peer of peers) {
      for (const step of [...peer.undo, ...peer.redo]) {
        for (const item of this.linkedSteps.get(step) ?? []) {
          const other = this.documents.get(item.path)
          if (other) peers.add(other)
        }
      }
    }
    if ([...peers].every((p) => p.views === 0 && p.text === p.savedText && !p.review)) {
      for (const peer of peers) this.documents.delete(peer.path)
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
      ...(document.diskChanges ? { diskChanges: document.diskChanges } : {}),
      ...(document.kind === 'board' && document.externalChange && !document.conflictHash
        ? { diskUnavailable: true }
        : {}),
      ...(document.review && document.editedDuringReview ? { mixedReview: true } : {}),
      lastSave: document.lastSave,
    }
  }
}
