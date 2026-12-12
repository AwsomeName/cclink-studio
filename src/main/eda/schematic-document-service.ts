/**
 * Single owner of open KiCad schematics (ADR 0054). Holds each file's current text, the text
 * last saved, undo/redo history and changes under review. The workbench view and the Agent edit
 * the same document through the same operations; only an explicit save writes the file, and
 * only after KiCad itself has loaded the edited text (when KiCad is installed).
 */
import { basename, dirname, extname, resolve } from 'node:path'
import { parseKicadSchematic } from '../../shared/eda/kicad-schematic'
import { blankSchematic } from '../../shared/eda/kicad-schematic-create'
import { applySchematicEdits, type SchematicEditOp } from '../../shared/eda/kicad-schematic-edit'
import type {
  SchematicDocumentSnapshot,
  SchematicErcResult,
  SchematicSaveResult,
} from '../../shared/ipc/eda'
import type { FsSaveTextDocumentResult, FsTextDocumentSnapshot } from '../../shared/ipc/fs'
import type { FileAccessContext } from '../fs/file-service'
import type { KicadCheckResult, KicadErcResult } from '../kicad/kicad-cli'

/** The parts of FileService this service uses; every call runs under the caller's access. */
export interface SchematicFileAccess {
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
}

/** Where placed symbols come from (KicadSymbolLibraries). */
export interface SchematicSymbolSource {
  getSymbol(projectDir: string, libId: string): Promise<{ text: string }>
}

export interface SchematicKicad {
  checkSchematic(sourcePath: string, text: string): Promise<KicadCheckResult>
  ercSchematic(sourcePath: string, text: string): Promise<KicadErcResult>
}

export interface SchematicEditOutcome {
  snapshot: SchematicDocumentSnapshot
  /** True when the operations changed the text. */
  changed: boolean
}

interface OpenSchematic {
  path: string
  text: string
  savedText: string
  savedHash: string
  revision: number
  undo: string[]
  redo: string[]
  review: SchematicDocumentSnapshot['review']
  externalChange: boolean
  lastSave: SchematicDocumentSnapshot['lastSave']
  views: number
}

const MAX_HISTORY = 200
const MAX_SCHEMATIC_BYTES = 64 * 1024 * 1024

export class SchematicDocumentError extends Error {}

export class SchematicDocumentService {
  private readonly documents = new Map<string, OpenSchematic>()

  constructor(
    private readonly files: SchematicFileAccess,
    private readonly kicad: SchematicKicad,
    private readonly notify: (event: { path: string; revision: number }) => void = () => {},
    private readonly now: () => number = Date.now,
    private readonly symbols: SchematicSymbolSource | null = null,
  ) {}

  /**
   * Fills in library definitions for `place_symbol` operations. Only the main process reads
   * libraries; definitions coming from a view or the Agent are never trusted.
   */
  async resolveOps(path: string, ops: SchematicEditOp[]): Promise<SchematicEditOp[]> {
    const resolved: SchematicEditOp[] = []
    for (const op of ops) {
      if (op.op !== 'place_symbol') {
        resolved.push(op)
        continue
      }
      if (!this.symbols) throw new SchematicDocumentError('符号库不可用')
      const { text } = await this.symbols.getSymbol(dirname(resolve(path)), op.libId)
      // A root sheet is named after its KiCad project, so its file name is the project name.
      resolved.push({ ...op, symbolText: text, project: basename(path, extname(path)) })
    }
    return resolved
  }

  /** Writes a blank schematic; refuses to replace an existing file. */
  async create(path: string, access: FileAccessContext): Promise<SchematicDocumentSnapshot> {
    const key = resolve(path)
    if (extname(key).toLowerCase() !== '.kicad_sch') {
      throw new SchematicDocumentError('新原理图的文件名必须以 .kicad_sch 结尾')
    }
    if (!this.files.writeNewFile) throw new SchematicDocumentError('无法新建文件')
    await this.files.withAccess(access, () => this.files.writeNewFile!(key, blankSchematic()))
    return this.attach(key, access)
  }

  /** Opens (or re-attaches to) a schematic for a view. */
  async open(path: string, access: FileAccessContext): Promise<SchematicDocumentSnapshot> {
    const document = await this.ensure(path, access)
    document.views += 1
    return this.refreshFromDisk(document, access)
  }

  /** Opens without registering a view (Agent reads and edits). */
  async attach(path: string, access: FileAccessContext): Promise<SchematicDocumentSnapshot> {
    const document = await this.ensure(path, access)
    return this.refreshFromDisk(document, access)
  }

  isOpen(path: string): boolean {
    return this.documents.has(resolve(path))
  }

  snapshot(path: string): SchematicDocumentSnapshot {
    return this.toSnapshot(this.require(path))
  }

  edit(
    path: string,
    ops: SchematicEditOp[],
    origin: 'user' | 'agent',
    expectedRevision?: number,
  ): SchematicEditOutcome {
    const document = this.require(path)
    if (expectedRevision !== undefined && expectedRevision !== document.revision) {
      throw new SchematicDocumentError('STALE_REVISION: 原理图已被更新，请在最新状态上重试')
    }
    if (ops.length === 0) return { snapshot: this.toSnapshot(document), changed: false }
    const next = applySchematicEdits(document.text, ops)
    if (next === document.text) return { snapshot: this.toSnapshot(document), changed: false }
    if (origin === 'agent' && !document.review) {
      document.review = { origin: 'agent', baselineText: document.text }
    }
    this.replaceText(document, next)
    return { snapshot: this.toSnapshot(document), changed: true }
  }

  undo(path: string): SchematicDocumentSnapshot {
    const document = this.require(path)
    const previous = document.undo.pop()
    if (previous !== undefined) {
      document.redo.push(document.text)
      document.text = previous
      this.afterHistoryMove(document)
    }
    return this.toSnapshot(document)
  }

  redo(path: string): SchematicDocumentSnapshot {
    const document = this.require(path)
    const next = document.redo.pop()
    if (next !== undefined) {
      document.undo.push(document.text)
      document.text = next
      this.afterHistoryMove(document)
    }
    return this.toSnapshot(document)
  }

  review(path: string, action: 'accept' | 'revert'): SchematicDocumentSnapshot {
    const document = this.require(path)
    const review = document.review
    if (!review) return this.toSnapshot(document)
    document.review = null
    if (action === 'revert' && review.baselineText !== document.text) {
      this.replaceText(document, review.baselineText)
    } else {
      document.revision += 1
      this.notify({ path: document.path, revision: document.revision })
    }
    return this.toSnapshot(document)
  }

  async save(
    path: string,
    force: boolean,
    access: FileAccessContext,
  ): Promise<SchematicSaveResult> {
    const document = this.require(path)
    const text = document.text
    // KiCad must be able to read the result before anything is written.
    const check = await this.kicad.checkSchematic(document.path, text)
    if (check.status === 'failed') {
      return {
        status: 'invalid',
        message: `KiCad 无法读取修改后的原理图，文件未保存：${check.message}`,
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

  async reload(path: string, access: FileAccessContext): Promise<SchematicDocumentSnapshot> {
    const document = this.require(path)
    const disk = await this.read(document.path, access)
    document.undo.push(document.text)
    document.redo = []
    document.text = disk.content
    document.savedText = disk.content
    document.savedHash = disk.hash
    document.externalChange = false
    document.review = null
    document.revision += 1
    this.notify({ path: document.path, revision: document.revision })
    return this.toSnapshot(document)
  }

  async checkDisk(path: string, access: FileAccessContext): Promise<SchematicDocumentSnapshot> {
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

  private async ensure(path: string, access: FileAccessContext): Promise<OpenSchematic> {
    const key = resolve(path)
    if (extname(key).toLowerCase() !== '.kicad_sch') {
      throw new SchematicDocumentError('只有 KiCad 原理图（.kicad_sch）可以在原理图编辑器中打开')
    }
    const existing = this.documents.get(key)
    if (existing) return existing
    const disk = await this.read(key, access)
    // Fail early on files Studio cannot read, so the view can fall back to KiCad's own picture.
    parseKicadSchematic(disk.content)
    const document: OpenSchematic = {
      path: key,
      text: disk.content,
      savedText: disk.content,
      savedHash: disk.hash,
      revision: 1,
      undo: [],
      redo: [],
      review: null,
      externalChange: false,
      lastSave: null,
      views: 0,
    }
    this.documents.set(key, document)
    return document
  }

  /**
   * Another program (often the Agent writing the file directly) changed it: take the new text
   * when nothing here is unsaved and mark what changed for review; otherwise only flag it.
   */
  private async refreshFromDisk(
    document: OpenSchematic,
    access: FileAccessContext,
  ): Promise<SchematicDocumentSnapshot> {
    let disk: FsTextDocumentSnapshot
    try {
      disk = await this.read(document.path, access)
    } catch {
      return this.toSnapshot(document)
    }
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
      parseKicadSchematic(disk.content)
    } catch {
      // Half-written or broken: keep showing the last good text until it settles.
      return this.toSnapshot(document)
    }
    if (!document.review) document.review = { origin: 'external', baselineText: document.text }
    document.undo.push(document.text)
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
    if (disk.size > MAX_SCHEMATIC_BYTES) throw new SchematicDocumentError('原理图文件超过 64 MB')
    return disk
  }

  private replaceText(document: OpenSchematic, next: string): void {
    document.undo.push(document.text)
    if (document.undo.length > MAX_HISTORY) document.undo.shift()
    document.redo = []
    document.text = next
    if (document.review && document.review.baselineText === next) document.review = null
    document.revision += 1
    this.notify({ path: document.path, revision: document.revision })
  }

  private afterHistoryMove(document: OpenSchematic): void {
    if (document.review && document.review.baselineText === document.text) document.review = null
    document.revision += 1
    this.notify({ path: document.path, revision: document.revision })
  }

  private require(path: string): OpenSchematic {
    const document = this.documents.get(resolve(path))
    if (!document) throw new SchematicDocumentError('NOT_OPEN: 原理图没有打开')
    return document
  }

  private toSnapshot(document: OpenSchematic): SchematicDocumentSnapshot {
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
