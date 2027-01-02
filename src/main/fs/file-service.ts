import { NON_PROJECT_DIRECTORIES, SEARCH_IGNORED_DIRECTORIES } from './search-directories'
import type { ClipboardSource } from './file-clipboard'
import { externalOpenQueue } from './external-open-queue'
import { checkLocalAvailability, inspectLocalContent } from './inspect-local-file'
import {
  registeredFileRoot,
  isCurrentProjectFile,
  isMacPackagePath,
  packageOpenError,
  type LocalFileInfo,
  type LocalFileCheckMode,
} from '../../shared/local-open'
import { machineBrowseGuard, MACHINE_BROWSE_PROTECTED } from './machine-browse'
export { MACHINE_BROWSE_PROTECTED } from './machine-browse'
import { renderSharedPreview } from './preview-results'
import { readAuthorizedFile } from './authorized-file'
import { openZip, openZipEntryStream } from './zip-reader'
import { assertAgentTarget } from '../agent-core/tools/space-source-protection'
import { resolveProjectedSymlinkTarget } from './projected-realpath'
import { machineEntryProtected, machineWriteProtected } from './machine-access'
import { containsProtectedRoot, scopedPathAccess } from './file-access-roots'
import { readWorkspaceSettings } from '../workspace/workspace-settings-files'
import {
  access,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  opendir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'fs/promises'
import { constants as fsConstants, createWriteStream, watch } from 'fs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { join, resolve, extname, dirname, parse, sep, basename, relative, isAbsolute } from 'path'
import { homedir, tmpdir } from 'os'
import { pipeline } from 'stream/promises'
import { shell } from 'electron'
import { createHash, randomUUID } from 'crypto'
import type { Entry, ZipFile } from 'yauzl'
import {
  fileFormat,
  isAltiumFileExtension,
  isBinaryFileExtension,
  isImageFileExtension,
} from '../../shared/file-types'
import type {
  FsBrowseDirectoryResult,
  FsDirEntry,
  FsDocumentAssetResult,
  FsBeginFileRelocationInput,
  FsCommitFileRelocationInput,
  FsFileRelocationJournalEntry,
  ClipboardTarget,
  ClipboardCopies,
  FsCopyEntryInput,
  FsCopyEntryResult,
  FsExtractZipResult,
  FsRenderOptions,
  FsRenderResult,
  FsSaveTextDocumentInput,
  FsMarkdownSaveAsInput,
  FsSaveTextDocumentResult,
  FsSearchWorkspaceInput,
  FsSearchWorkspaceResult,
  FsTextDocumentSnapshot,
} from '../../shared/ipc/fs'
import { usesMarkdownResources } from '../../shared/markdown-paths'
import { isUtf8 } from 'node:buffer'
import { isMarkdownDocumentPath, markdownAssetDirectoryName } from '../../shared/markdown-document'
import {
  MarkdownDocumentService,
  markdownAssetDirectoryPath,
  legacyMarkdownAssetDirectoryPath,
  publishNewFile,
} from './markdown-document-service'
import { editorMkdirSchema, editorMoveSchema } from '../../shared/ipc/editor-schema'
import {
  mkdirBatch,
  relocateBatch,
  type BatchHooks,
  type RelocationEdits,
} from './relocation-batch'
import { FileRelocationJournal } from './file-relocation-journal'
import { LinkedDirectoryGrants, type LinkedDirectoryGrant } from './linked-directory-grants'
import { linkAuthRequiredMessage } from '../../shared/linked-directory-access'
import { ALTIUM_MAX_FILE_BYTES } from '../../shared/altium-preview'
import { KicadCli } from '../kicad/kicad-cli'
import {
  KICAD_MAX_FILE_BYTES,
  type KicadExportResult,
  type KicadProjectPreview,
} from '../../shared/kicad-preview'

const MAX_PASTE_FILE_BYTES = 256 * 1024 * 1024
const FILE_PICKER_CAPABILITY_TTL_MS = 2 * 60 * 1000
const FILE_PICKER_CAPABILITY_MAX_USES = 32
const DEFAULT_SEARCH_RESULT_LIMIT = 200
const BROWSE_DIRECTORY_LIMIT = 5000

export interface FileAccessContext {
  /** Same activation throughout a foreground mutation, including queued saves. */
  assertCurrent?: () => void
  /** Internal, exact target for a compiled edit. Never populated by Agent tools or IPC. */
  spaceEdit?: { path: string; active: () => boolean }
  /** Main-only verbatim Markdown save with the same queued CAS checks as task files. */
  preserveMarkdown?: boolean
  ownerDeskFiles?: import('./file-access-roots').FileAccessRoots
  rendererId?: number
  /**
   * ADR 0082: activation and external editor tab for a confirmed save. Only the
   * interactive text save handler can request a native confirmation.
   */
  externalSave?: string
  /** Exact canonical destination of one editor Save As operation. */
  editorSaveTarget?: { path: string; selectedPath: string; expectedHash?: string | null }
  trustedWorkspace?: {
    kind: 'local' | 'remote' | 'global'
    rootPath?: string
    fullLocalAccess?: true
    writeBoundary?: { root: string; protectedPaths: string[] }
    /** ADR 0060: main-issued; the whole machine instead of only `rootPath`. */
    machineAccess?: import('../agent-core/tools/types').MachineAccessGrant
  }
}

export interface FileServiceOptions {
  assertWorkspaceOrigin?: (root: string) => Promise<void>
  getActiveWorkspace: () => string | null
  /**
   * Roots of every project in the main-process project registry (ADR 0052). The workbench
   * renderer may browse and read inside any of them; writes stay limited to the active project.
   */
  listRegisteredWorkspaces?: () => string[]
  now?: () => number
  relocationJournalPath?: string
  linkedDirectoryGrantsPath?: string
  /** Runs KiCad's own `kicad-cli` for KiCad previews and manufacturing export. */
  kicad?: KicadCli
  /**
   * ADR 0082: the trusted workbench renderer may list and read any local path except these roots
   * (Studio's own data). Absent: the renderer stays inside projects and picker grants.
   */
  machineBrowse?: { protectedRoots: string[] }
  hasInactiveEditorDraft?: (path: string) => Promise<boolean>
  /** ADR 0082: asks the user before a save writes outside every project. */
  confirmExternalWrite?: (rendererId: number, path: string) => Promise<'once' | 'session' | false>
}

export interface AuthorizedFileSnapshot {
  originalPath: string
  snapshotPath: string
  hash: string
  size: number
  verifyUnchanged: () => Promise<void>
  cleanup: () => Promise<void>
}

interface PickerCapability {
  /** File reads belong to the local project active at native selection time. */
  workspacePath?: string | null
  saveAsId?: string
  selectedPath?: string
  expectedHash?: string | null
  path: string
  kind: 'workspace' | 'file-read' | 'file-write'
  expiresAt: number
  remainingUses: number
}

type FileAccessIntent = 'read' | 'write' | 'workspace-browse' | 'local-open'

/**
 * 文件系统操作服务
 * 提供安全的文件读写能力，限制在工作区目录内
 */
export class FileService {
  private readonly markdownDocuments: MarkdownDocumentService
  private readonly accessContexts = new AsyncLocalStorage<FileAccessContext>()
  private readonly pickerCapabilities = new Map<number, PickerCapability[]>()
  /**
   * A workspace picker grant is intentionally short-lived. Once the user has
   * actually activated a workspace, however, the project strip must be able to
   * reactivate that exact project for the lifetime of the trusted renderer.
   */
  private readonly activatedWorkspacePaths = new Map<number, Set<string>>()
  private readonly assertWorkspaceOrigin?: FileServiceOptions['assertWorkspaceOrigin']
  private readonly getActiveWorkspace: () => string | null
  private readonly listRegisteredWorkspaces: () => string[]
  private readonly now: () => number
  private readonly relocationJournal: FileRelocationJournal | null
  private readonly linkedDirectories: LinkedDirectoryGrants
  private readonly pendingLinkApprovals = new Set<string>()
  private readonly textSaveQueues = new Map<string, Promise<void>>()
  private readonly kicad: KicadCli
  readonly assertMachineBrowsable?: ReturnType<typeof machineBrowseGuard>
  private readonly hasInactiveEditorDraft?: FileServiceOptions['hasInactiveEditorDraft']
  private readonly confirmExternalWrite?: FileServiceOptions['confirmExternalWrite']
  private readonly saveCapabilities = new WeakMap<FileAccessContext, PickerCapability>()
  /** Files the user allowed to be saved outside projects until the file tab closes. */
  private readonly externalWriteGrants = new Map<number, Map<string, string>>()
  private readonly pendingExternalWrites = new Map<string, Promise<'once' | 'session' | false>>()

  constructor(options: FileServiceOptions) {
    if (options.machineBrowse)
      this.assertMachineBrowsable = machineBrowseGuard(options.machineBrowse.protectedRoots)
    this.hasInactiveEditorDraft = options.hasInactiveEditorDraft
    this.confirmExternalWrite = options.confirmExternalWrite
    this.assertWorkspaceOrigin = options.assertWorkspaceOrigin
    this.getActiveWorkspace = options.getActiveWorkspace
    this.listRegisteredWorkspaces = options.listRegisteredWorkspaces ?? (() => [])
    this.kicad = options.kicad ?? new KicadCli()
    this.now = options.now ?? Date.now
    this.linkedDirectories = new LinkedDirectoryGrants(options.linkedDirectoryGrantsPath)
    this.markdownDocuments = new MarkdownDocumentService(
      (filePath) => this.validatePath(filePath),
      (path, dir) => this.assertMovableMarkdownResources(path, dir),
    )
    this.relocationJournal = options.relocationJournalPath
      ? new FileRelocationJournal(options.relocationJournalPath, this.now)
      : null
  }

  withAccess<T>(context: FileAccessContext, operation: () => T): T {
    return this.accessContexts.run({ ...context }, operation)
  }

  getCurrentAccessRoot(): string | null {
    const context = this.accessContexts.getStore()
    if (context?.trustedWorkspace?.kind === 'local' && context.trustedWorkspace.rootPath) {
      return resolve(context.trustedWorkspace.rootPath)
    }
    if (context?.trustedWorkspace) return null
    return this.getActiveWorkspace()
  }

  registerPickerSelection(
    rendererId: number,
    paths: string[],
    kind: PickerCapability['kind'],
  ): void {
    const expiresAt = this.now() + FILE_PICKER_CAPABILITY_TTL_MS
    const workspacePath = kind === 'file-read' ? this.getActiveWorkspace() : undefined
    const existing = this.getLivePickerCapabilities(rendererId)
    for (const selectedPath of paths) {
      const path = resolve(selectedPath)
      const previous = existing.find(
        (capability) =>
          !capability.saveAsId && capability.path === path && capability.kind === kind,
      )
      if (previous) {
        previous.expiresAt = expiresAt
        previous.remainingUses = FILE_PICKER_CAPABILITY_MAX_USES
      } else {
        existing.push({
          path,
          kind,
          workspacePath,
          expiresAt,
          remainingUses: FILE_PICKER_CAPABILITY_MAX_USES,
        })
      }
    }
    this.pickerCapabilities.set(rendererId, existing)
  }

  registerKnownWorkspaces(rendererId: number, paths: string[]): void {
    const known = this.activatedWorkspacePaths.get(rendererId) ?? new Set<string>()
    for (const workspacePath of paths) known.add(resolve(workspacePath))
    this.activatedWorkspacePaths.set(rendererId, known)
  }

  invalidateFilePickerGrants(): void {
    for (const [rendererId, grants] of this.pickerCapabilities) {
      this.pickerCapabilities.set(
        rendererId,
        grants.filter((item) => item.kind === 'workspace'),
      )
    }
  }

  releaseRendererCapabilities(rendererId: number): void {
    this.pickerCapabilities.delete(rendererId)
    this.externalWriteGrants.delete(rendererId)
    for (const key of this.pendingExternalWrites.keys())
      if (key.startsWith(rendererId + ':')) this.pendingExternalWrites.delete(key)
    this.searches.delete(rendererId)
    this.activatedWorkspacePaths.delete(rendererId)
  }

  /**
   * The project that contains `candidate`, as the workbench renderer knows it: a project in the
   * registry, or one this renderer activated or was handed by a main-process create/import flow
   * that has not reached the registry yet. Activation and file reads share this one rule (ADR 0052).
   */
  private findKnownWorkspaceRoot(
    rendererId: number,
    candidate: string,
    registeredOnly = false,
  ): string | null {
    let found: string | null = null
    const roots = [
      ...this.listRegisteredWorkspaces().map((root) => resolve(root)),
      ...(registeredOnly ? [] : (this.activatedWorkspacePaths.get(rendererId) ?? [])),
    ]
    if (registeredOnly) return registeredFileRoot(candidate, roots)
    for (const root of roots) {
      const matches = isPathWithin(root, candidate)
      if (matches && (!found || root.length > found.length)) found = root
    }
    return found
  }

  canActivateWorkspace(rendererId: number, workspacePath: string): boolean {
    const candidate = resolve(workspacePath)
    const active = this.getActiveWorkspace()
    if (active && isPathWithin(resolve(active), candidate)) return true
    if (this.findKnownWorkspaceRoot(rendererId, candidate)) return true
    return this.getLivePickerCapabilities(rendererId).some(
      (capability) => capability.kind === 'workspace' && isPathWithin(capability.path, candidate),
    )
  }

  consumeWorkspaceActivation(rendererId: number, workspacePath: string): boolean {
    const candidate = resolve(workspacePath)
    const active = this.getActiveWorkspace()
    if (active && resolve(active) === candidate) {
      this.registerKnownWorkspaces(rendererId, [candidate])
      return true
    }
    if (this.activatedWorkspacePaths.get(rendererId)?.has(candidate)) return true
    if (this.listRegisteredWorkspaces().some((root) => resolve(root) === candidate)) {
      this.registerKnownWorkspaces(rendererId, [candidate])
      return true
    }
    const capabilities = this.getLivePickerCapabilities(rendererId)
    const index = capabilities.findIndex(
      (capability) => capability.kind === 'workspace' && capability.path === candidate,
    )
    if (index === -1) return false
    capabilities[index].remainingUses -= 1
    if (capabilities[index].remainingUses <= 0) capabilities.splice(index, 1)
    this.pickerCapabilities.set(rendererId, capabilities)
    this.registerKnownWorkspaces(rendererId, [candidate])
    return true
  }

  private hasFullAgentAccess(): boolean {
    const context = this.accessContexts.getStore()
    return (
      context?.rendererId === undefined &&
      context?.trustedWorkspace?.kind !== 'remote' &&
      context?.trustedWorkspace?.fullLocalAccess === true
    )
  }

  /**
   * 安全校验：确保目标路径在允许的根目录下
   * 防止目录穿越攻击（如 ../../etc/passwd）和路径前缀攻击（如 /Users/testuser）
   */
  private async validatePath(
    targetPath: string,
    intent: FileAccessIntent = 'read',
    canonicalResult = false,
  ): Promise<string> {
    const resolved = resolve(targetPath)
    const context = this.accessContexts.getStore()
    if (intent === 'write') {
      context?.assertCurrent?.()
      const root = this.getCurrentAccessRoot()
      if (root && this.assertWorkspaceOrigin) await this.assertWorkspaceOrigin(root)
      context?.assertCurrent?.()
    }
    if (intent === 'write' && context?.spaceEdit) {
      const target = await resolveProjectedSymlinkTarget(resolved)
      if (target !== context.spaceEdit.path || target !== resolved || !context.spaceEdit.active())
        throw Error('空间源码路径或会话已变化')
    }
    if (intent === 'write' && (context?.trustedWorkspace || context?.ownerDeskFiles)) {
      await assertAgentTarget(resolved)
      // Full access need not carry a MachineAccessGrant. The host's protected
      // data directories still apply, including projected symlink targets.
      await this.assertMachineBrowsable?.(resolved)
    }
    const machine = this.currentMachineAccess()
    if (machine) {
      const canonical = await resolveProjectedSymlinkTarget(resolved)
      if (intent === 'write' && machineWriteProtected(machine, canonical))
        throw new Error('PROTECTED_PATH: 不能修改 Studio 自己的数据目录')
      return canonicalResult ? canonical : resolved
    }
    const activeRoot =
      context?.trustedWorkspace?.kind === 'local' && context.trustedWorkspace.rootPath
        ? resolve(context.trustedWorkspace.rootPath)
        : context?.trustedWorkspace
          ? null
          : this.getActiveWorkspace()
            ? resolve(this.getActiveWorkspace()!)
            : null
    // ADR 0052: the workbench renderer browses and reads any registered project (for example the
    // one it is switching to) without a timed grant. Writes, Bot desks and Agent contexts keep
    // their own roots.
    const knownRoot =
      context?.rendererId !== undefined &&
      !context.trustedWorkspace &&
      !context.ownerDeskFiles &&
      intent !== 'write' &&
      !(activeRoot && isPathWithin(activeRoot, resolved))
        ? this.findKnownWorkspaceRoot(context.rendererId, resolved)
        : null
    const trustedRoot = knownRoot ?? activeRoot
    const pickerCapability =
      trustedRoot && isPathWithin(trustedRoot, resolved)
        ? null
        : this.findPickerCapability(context?.rendererId, resolved, intent)
    const fullAccess = this.hasFullAgentAccess()
    if (fullAccess && !trustedRoot && !isAbsolute(targetPath)) throw Error('请提供本机绝对路径')
    const rendererId = context?.rendererId
    // Neither a native picker grant nor a registered parent project exempts userData.
    const interactive =
      this.assertMachineBrowsable &&
      rendererId !== undefined &&
      !context?.trustedWorkspace &&
      !context?.ownerDeskFiles &&
      !context?.spaceEdit
    const checked = interactive ? await this.assertMachineBrowsable!(resolved) : undefined
    // The closest registered root owns the file, even inside an active parent project.
    const nestedOwner =
      checked &&
      intent === 'write' &&
      activeRoot &&
      isPathWithin(activeRoot, checked) &&
      rendererId !== undefined
        ? this.findKnownWorkspaceRoot(rendererId, checked, true)
        : null
    const nested = !!nestedOwner && nestedOwner !== activeRoot
    if (intent === 'write' && context?.editorSaveTarget) {
      const { path, selectedPath } = context.editorSaveTarget
      if (checked !== path || resolved !== checked)
        throw Error('LINK_CHANGED: 另存为目标已变化，请重新选择')
      await this.assertWritableLeaf(selectedPath)
      if (
        selectedPath !== checked &&
        (await this.assertMachineBrowsable!(selectedPath)) !== checked
      )
        throw Error('LINK_CHANGED: 另存为目标已变化，请重新选择')
      context.assertCurrent?.()
      return checked
    }
    if (nested && !context?.externalSave)
      throw Error('OUTSIDE_WORKSPACE: 该文件属于另一个项目，请在所属项目内操作')
    if (
      checked &&
      isAbsolute(targetPath) &&
      (!(trustedRoot && isPathWithin(trustedRoot, resolved)) || nested) &&
      (!pickerCapability || context?.externalSave) &&
      (intent !== 'write' || context?.externalSave)
    ) {
      if (intent === 'write' && context && rendererId !== undefined) {
        context.assertCurrent?.()
        await this.authorizeExternalSave(context, rendererId, checked)
        context.assertCurrent?.()
      }
      return canonicalResult ? checked : resolved
    }
    if (!trustedRoot && !pickerCapability && !fullAccess) {
      throw new Error('OUTSIDE_WORKSPACE: 当前操作没有可信本地工作空间或文件选择器授权')
    }
    const canonical = context?.ownerDeskFiles
      ? await resolveProjectedSymlinkTarget(resolved)
      : (checked ?? (await canonicalizeExistingOrParent(resolved)))
    if (intent === 'write') context?.assertCurrent?.()
    const boundary = context?.trustedWorkspace?.writeBoundary
    if (boundary && intent === 'write') {
      const fold = (path: string) => path.normalize('NFC').toLowerCase()
      if (
        (!fullAccess && !isPathWithin(boundary.root, canonical)) ||
        boundary.protectedPaths.some((p) => isPathWithin(fold(p), fold(canonical)))
      )
        throw Error('OUTSIDE_WORKSPACE: 实际写入目标不符合本次 Bot 授权')
    }
    if (context?.ownerDeskFiles) {
      const desk = context.ownerDeskFiles
      const allowed = (access: ReturnType<typeof scopedPathAccess>) => {
        return intent === 'write' ? access === 'write' : access !== 'deny'
      }
      if (
        !allowed(scopedPathAccess(desk, resolved, 'lexical', fullAccess)) ||
        !allowed(scopedPathAccess(desk, canonical, 'physical', fullAccess))
      )
        throw Error('OUTSIDE_WORKSPACE: Bot 只能写本项目，只能读取自己的交办目录')
      return canonicalResult ? canonical : resolved
    }
    if (trustedRoot && !pickerCapability && !fullAccess) {
      const canonicalRoot = await realpath(trustedRoot)
      // ADR 0082: opening one ordinary file uses the same checked physical path as Finder.
      // Never return the mutable alias or grant access to its parent for reads or writes.
      if (intent === 'local-open' && checked && !isPathWithin(canonicalRoot, checked)) {
        if (!(await lstat(resolved)).isFile())
          throw Error('请选择普通文件，不能直接打开指向项目外的文件链接或目录')
        return checked
      }
      if (
        !isPathWithin(canonicalRoot, canonical) &&
        !(await this.hasLinkedDirectoryAccess(trustedRoot, resolved, canonical))
      ) {
        const link = this.isInteractiveFileAccess()
          ? await this.findUnauthorizedLink(trustedRoot, resolved)
          : null
        if (link) throw new Error(linkAuthRequiredMessage(link))
        throw new Error(`OUTSIDE_WORKSPACE: 路径的真实目标不属于可信工作空间: ${resolved}`)
      }
    } else if (pickerCapability) {
      const canonicalCapability = await canonicalizeExistingOrParent(pickerCapability.path)
      const matchesCapability =
        pickerCapability.kind === 'workspace'
          ? isPathWithin(canonicalCapability, canonical)
          : canonical === canonicalCapability
      if (!matchesCapability) {
        throw new Error(`OUTSIDE_WORKSPACE: 文件选择器授权不匹配: ${resolved}`)
      }
    }
    if (intent === 'write') context?.assertCurrent?.()
    if (pickerCapability) pickerCapability.remainingUses -= 1
    return canonicalResult ? canonical : resolved
  }

  async resolveLocalFile(path: string): Promise<string> {
    return (await this.localFileIdentity(path)).path
  }

  private async localFileIdentity(path: string, intent: 'read' | 'local-open' = 'read') {
    if (!isAbsolute(path)) throw Error('请提供本机绝对路径')
    const canonical = await this.validatePath(path, intent, true)
    const info = await stat(canonical)
    if (!info.isFile()) {
      if (isMacPackagePath(canonical)) throw Error(packageOpenError)
      throw Error('请选择普通文件，不能打开文件夹或设备')
    }
    return { path: canonical, size: info.size }
  }

  async inspectLocalFile(requested: string, mode?: LocalFileCheckMode): Promise<LocalFileInfo> {
    const rendererId = this.accessContexts.getStore()?.rendererId
    if (rendererId === undefined) throw Error('仅工作台可打开本机文件')
    try {
      const { path, size } = await this.localFileIdentity(
        requested,
        mode === 'attachment' ? 'read' : 'local-open',
      )
      const workspacePath = this.findKnownWorkspaceRoot(rendererId, path, true)
      if (mode === 'identity') return { path, size, workspacePath }
      if (
        mode === 'attachment' &&
        (!(await lstat(requested)).isFile() || /\.alias$/i.test(requested))
      )
        throw Error('仅支持普通文件，链接或替身已跳过')
      if (mode === 'availability' || mode === 'attachment') {
        await checkLocalAvailability(path)
        await this.readAuthorizedFile(path, Infinity, 0)
        return { path, size, workspacePath }
      }
      return {
        path,
        workspacePath,
        ...(await inspectLocalContent(path, (target) => this.validatePath(target, 'read'))),
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EPERM' || code === 'EACCES')
        throw Error('ACCESS_DENIED: macOS 未允许 CCLink Studio 读取此文件')
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP')
        throw Error('文件不存在或符号链接已失效')
      throw error
    }
  }

  /** Bytes of a file the user attached to a remote conversation; same checks as a local one. */
  async readLocalAttachment(requested: string, maxBytes: number) {
    const { path, size } = await this.inspectLocalFile(requested, 'attachment')
    if (size > maxBytes) throw Error('文件超过 ' + maxBytes / 1024 / 1024 + ' MB，无法传到远程主机')
    const { buffer } = await this.readAuthorizedFile(path, maxBytes)
    return { name: basename(path), buffer }
  }

  releaseExternalWrite(rendererId: number, path: string): void {
    this.externalWriteGrants.get(rendererId)?.delete(path)
    this.pendingExternalWrites.delete(`${rendererId}:${path}`)
  }

  /** Scope file-write to one save IPC, including all rechecks in the text save queue. */
  private async authorizeExternalSave(
    context: FileAccessContext,
    rendererId: number,
    canonical: string,
  ) {
    const grant = this.saveCapabilities.get(context)
    if (grant) {
      if (grant.expiresAt <= this.now() || grant.remainingUses-- <= 0 || grant.path !== canonical)
        throw Error('LINK_CHANGED: 保存目标已变化')
      return
    }
    const key = `${rendererId}:${canonical}`
    const session = context.externalSave
    if (!session) throw Error('OUTSIDE_WORKSPACE: 请先打开项目外文件')
    if (this.externalWriteGrants.get(rendererId)?.get(canonical) !== session) {
      if (!this.confirmExternalWrite || this.pendingExternalWrites.has(key))
        throw Error('USER_CANCELLED: 此文件尚未确认保存')
      if (!(await stat(canonical)).isFile()) throw Error('请选择已存在的普通文件')
      const pending = this.confirmExternalWrite(rendererId, canonical)
      this.pendingExternalWrites.set(key, pending)
      try {
        const answer = await pending
        context.assertCurrent?.()
        if (!answer || this.pendingExternalWrites.get(key) !== pending)
          throw Error('USER_CANCELLED: 已取消保存到项目外的文件')
        if (answer === 'session') {
          const grants = this.externalWriteGrants.get(rendererId) ?? new Map<string, string>()
          grants.set(canonical, session)
          this.externalWriteGrants.set(rendererId, grants)
        }
      } finally {
        if (this.pendingExternalWrites.get(key) === pending) this.pendingExternalWrites.delete(key)
      }
    }
    this.saveCapabilities.set(context, {
      kind: 'file-write',
      path: canonical,
      expiresAt: this.now() + FILE_PICKER_CAPABILITY_TTL_MS,
      remainingUses: FILE_PICKER_CAPABILITY_MAX_USES,
    })
  }

  /**
   * 找到路径上第一个没有有效授权的符号链接，用于把「链接目录授权缺失或失效」与普通越界区分开。
   * 只返回诊断信息，不授予任何访问：授权仍需走 authorizeLinkedDirectory 的主进程确认。
   */
  private async findUnauthorizedLink(root: string, path: string): Promise<string | null> {
    if (!isPathWithin(root, path) || path === root) return null
    let current = root
    for (const part of relative(root, path).split(sep).filter(Boolean)) {
      current = join(current, part)
      try {
        if (!(await lstat(current)).isSymbolicLink()) continue
        const target = await realpath(current)
        if (isPathWithin(await realpath(root), target)) continue
        if (!(await this.hasLinkedDirectoryAccess(root, current, target))) return current
      } catch {
        return null
      }
    }
    return null
  }

  private isInteractiveFileAccess(): boolean {
    const context = this.accessContexts.getStore()
    return context?.rendererId !== undefined && !context.trustedWorkspace
  }

  private async linkedDirectorySnapshot(root: string, link: string): Promise<LinkedDirectoryGrant> {
    const [workspace, target, linkStat, rootStat] = await Promise.all([
      realpath(root),
      realpath(link),
      lstat(link),
      stat(root),
    ])
    const targetStat = await stat(target)
    if (!linkStat.isSymbolicLink() || !targetStat.isDirectory()) {
      throw new Error('LINK_NOT_DIRECTORY: 目标不是链接目录')
    }
    return {
      workspace,
      link,
      target,
      identity: `${rootStat.dev}:${rootStat.ino}:${linkStat.dev}:${linkStat.ino}:${linkStat.ctimeMs}:${targetStat.dev}:${targetStat.ino}`,
    }
  }

  private async hasLinkedDirectoryAccess(
    root: string,
    path: string,
    canonical: string,
  ): Promise<boolean> {
    if (!this.isInteractiveFileAccess() || !isPathWithin(root, path)) return false
    const workspace = await realpath(root)
    for (const grant of await this.linkedDirectories.list()) {
      if (
        grant.workspace !== workspace ||
        !isPathWithin(root, grant.link) ||
        !isPathWithin(grant.link, path) ||
        !isPathWithin(grant.target, canonical)
      )
        continue
      try {
        const current = await this.linkedDirectorySnapshot(root, grant.link)
        if (current.target === grant.target && current.identity === grant.identity) return true
      } catch {
        /* Removed, replaced or inaccessible links cannot retain a grant. */
      }
    }
    return false
  }

  /** Only the trusted renderer IPC can request approval; the main process owns the prompt. */
  async authorizeLinkedDirectory(
    linkPath: string,
    confirm: (target: string) => Promise<boolean>,
  ): Promise<boolean> {
    const root = this.getCurrentAccessRoot()
    const link = resolve(linkPath)
    if (
      !this.isInteractiveFileAccess() ||
      !root ||
      link === resolve(root) ||
      !isPathWithin(resolve(root), link)
    ) {
      throw new Error('OUTSIDE_WORKSPACE: 链接不属于当前本地工作空间')
    }
    await this.validatePath(dirname(link), 'workspace-browse')
    const snapshot = await this.linkedDirectorySnapshot(root, link)
    await this.assertNoDirectoryCycle(root, link)
    if (
      isPathWithin(snapshot.workspace, snapshot.target) ||
      (await this.hasLinkedDirectoryAccess(resolve(root), link, snapshot.target))
    )
      return true
    if (this.pendingLinkApprovals.has(link)) return false
    this.pendingLinkApprovals.add(link)
    try {
      if (!(await confirm(snapshot.target))) return false
      if (this.getCurrentAccessRoot() !== root)
        throw new Error('STALE_WORKSPACE: 确认期间工作空间已切换')
      await this.validatePath(dirname(link), 'workspace-browse')
      const current = await this.linkedDirectorySnapshot(root, link)
      if (JSON.stringify(current) !== JSON.stringify(snapshot)) {
        throw new Error('LINK_CHANGED: 确认期间链接目标发生变化，请重试')
      }
      await this.linkedDirectories.add(snapshot)
      return true
    } finally {
      this.pendingLinkApprovals.delete(link)
    }
  }

  private async assertNoDirectoryCycle(root: string, directory: string): Promise<void> {
    const target = await realpath(directory)
    for (
      let parent = dirname(directory);
      isPathWithin(resolve(root), parent);
      parent = dirname(parent)
    ) {
      if ((await realpath(parent)) === target)
        throw new Error('LINK_CYCLE: 链接指向上级目录，无法重复展开')
      if (parent === dirname(parent)) break
    }
  }

  private async validateWorkspaceTarget(
    workspacePath: string,
    targetPath: string,
    options: { allowWorkspaceRoot: boolean; entryOnly?: boolean; write?: boolean },
  ): Promise<{ workspacePath: string; targetPath: string }> {
    const safeWorkspacePath = await this.validatePath(workspacePath)
    const safeTargetPath = options.entryOnly
      ? await this.validateEntryPath(targetPath)
      : await this.validatePath(targetPath, options.write ? 'write' : 'read')
    const relativeTarget = relative(safeWorkspacePath, safeTargetPath)
    const isWithinWorkspace =
      relativeTarget === '' ||
      (relativeTarget !== '..' &&
        !relativeTarget.startsWith(`..${sep}`) &&
        !isAbsolute(relativeTarget))
    if (!isWithinWorkspace) throw new Error('目标路径不属于当前工作区')
    if (!options.allowWorkspaceRoot && relativeTarget === '') {
      throw new Error('不能从文件树删除工作区根目录')
    }
    return { workspacePath: safeWorkspacePath, targetPath: safeTargetPath }
  }

  /** Rename/trash operate on the link entry, never on its referent (including broken links). */
  private async validateEntryPath(targetPath: string): Promise<string> {
    const path = resolve(targetPath)
    const machine = this.currentMachineAccess()
    const root = machine ? parse(path).root : this.getCurrentAccessRoot()
    if (root && path !== resolve(root) && isPathWithin(resolve(root), path)) {
      await this.validatePath(dirname(path), 'write')
      try {
        if ((await lstat(path)).isSymbolicLink()) return path
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    if (machine) {
      // Moving or trashing a parent folder would carry these folders along with it.
      const canonical = await resolveProjectedSymlinkTarget(path)
      if (machineEntryProtected(machine, canonical))
        throw new Error('PROTECTED_PATH: 不能移动或删除 Studio 自己的数据目录')
      if (isPathWithin(canonical, await realpath(this.agentRelocationRoot())))
        throw new Error('EINVAL: 不能搬移工作空间根目录')
    }
    return this.validatePath(path, 'write')
  }

  private getLivePickerCapabilities(rendererId: number): PickerCapability[] {
    const live = (this.pickerCapabilities.get(rendererId) ?? []).filter(
      (capability) =>
        capability.expiresAt > this.now() &&
        capability.remainingUses > 0 &&
        (capability.kind !== 'file-read' || capability.workspacePath === this.getActiveWorkspace()),
    )
    this.pickerCapabilities.set(rendererId, live)
    return live
  }

  private findPickerCapability(
    rendererId: number | undefined,
    targetPath: string,
    intent: FileAccessIntent,
  ): PickerCapability | null {
    if (rendererId === undefined) return null
    return (
      this.getLivePickerCapabilities(rendererId).find((capability) => {
        if (capability.saveAsId) return false
        if (capability.kind === 'workspace') {
          return intent === 'workspace-browse' && isPathWithin(capability.path, targetPath)
        }
        if (capability.path !== targetPath) return false
        return capability.kind === 'file-write' || intent === 'read' || intent === 'local-open'
      }) ?? null
    )
  }

  private readAuthorizedFile(path: string, maxBytes = Infinity, prefixBytes?: number) {
    return readAuthorizedFile(
      (target) => this.validatePath(target, 'read'),
      path,
      maxBytes,
      prefixBytes,
    )
  }

  async readBoundedPdf(filePath: string) {
    const { path, buffer, fileStat } = await this.readAuthorizedFile(filePath, 32 * 1024 * 1024)
    if (
      extname(path).toLowerCase() !== '.pdf' ||
      buffer.subarray(0, 5).toString('ascii') !== '%PDF-'
    )
      throw Error('不是有效的 PDF 文件')
    return {
      path,
      buffer,
      version: [fileStat.dev, fileStat.ino, fileStat.size, fileStat.mtimeMs, fileStat.ctimeMs].join(
        '/',
      ),
    }
  }

  async readBoundedUtf8(filePath: string, maxBytes: number): Promise<string> {
    const { buffer } = await this.readAuthorizedFile(filePath, maxBytes)
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  }

  async assertReadableDirectory(path: string) {
    const safe = await this.validatePath(path, 'read')
    if (!(await lstat(safe)).isDirectory()) throw Error('目标不是目录')
    return safe
  }
  async assertReadableFile(filePath: string): Promise<string> {
    const safe = await this.validatePath(filePath, 'read')
    const before = await stat(safe)
    if (!before.isFile()) throw new Error('EINVAL: 目标不是文件')
    const handle = await open(safe, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
    try {
      const opened = await handle.stat()
      if (!opened.isFile() || before.dev !== opened.dev || before.ino !== opened.ino) {
        throw new Error('OUTSIDE_WORKSPACE: 文件在安全检查后被替换')
      }
      return safe
    } finally {
      await handle.close()
    }
  }

  async assertWritableTarget(filePath: string): Promise<string> {
    return this.validatePath(filePath, 'write')
  }

  async assertNewWritableTarget(filePath: string): Promise<string> {
    const safe = await this.validatePath(filePath, 'write')
    try {
      await lstat(safe)
      throw new Error('EEXIST: 输出文件已存在，请选择新的文件名')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const parent = dirname(await this.authorizedWriteTarget(safe))
    if (!(await stat(parent)).isDirectory()) throw new Error('ENOTDIR: 输出父路径不是目录')
    await this.validatePath(safe, 'write')
    return safe
  }

  async createAuthorizedFileSnapshot(filePath: string): Promise<AuthorizedFileSnapshot> {
    const { path, buffer } = await this.readAuthorizedFile(filePath)
    const directory = await mkdtemp(join(tmpdir(), 'cclink-authorized-file-'))
    const extension = extname(path).toLowerCase()
    const snapshotPath = join(directory, `source${extension || '.bin'}`)
    const hash = createHash('sha256').update(buffer).digest('hex')
    try {
      await writeFile(snapshotPath, buffer, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    return {
      originalPath: path,
      snapshotPath,
      hash,
      size: buffer.byteLength,
      verifyUnchanged: async () => {
        const current = await this.readAuthorizedFile(path)
        const currentHash = createHash('sha256').update(current.buffer).digest('hex')
        if (currentHash !== hash) throw new Error('SOURCE_CHANGED: 源文件内容已变化')
      },
      cleanup: async () => {
        await rm(directory, { recursive: true, force: true })
      },
    }
  }

  async publishAuthorizedFile(sourcePath: string, targetPath: string): Promise<string> {
    const sourceHandle = await open(sourcePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
    let buffer: Buffer
    try {
      const before = await sourceHandle.stat()
      if (!before.isFile()) throw new Error('EINVAL: 发布源不是普通文件')
      buffer = await sourceHandle.readFile()
      const after = await sourceHandle.stat()
      if (
        after.dev !== before.dev ||
        after.ino !== before.ino ||
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs
      ) {
        throw new Error('SOURCE_CHANGED: 发布源在读取期间发生变化')
      }
    } finally {
      await sourceHandle.close()
    }
    if (buffer.byteLength === 0) throw new Error('EINVAL: 不允许发布空文件')
    return this.writeAuthorizedFile(targetPath, buffer, { exclusive: true })
  }

  async writeAuthorizedFile(
    filePath: string,
    content: string | Buffer,
    options: { exclusive?: boolean; createParents?: boolean } = {},
  ): Promise<string> {
    const safe = await this.validatePath(filePath, 'write')
    // Pin the authorized parent before creating/truncating anything through a directory link.
    const diskPath = await this.authorizedWriteTarget(safe)
    if (options.createParents !== false) await mkdir(dirname(diskPath), { recursive: true })
    await this.validatePath(safe, 'write')
    const parentBefore = await realpath(dirname(diskPath))
    const flags =
      fsConstants.O_WRONLY |
      fsConstants.O_CREAT |
      fsConstants.O_NOFOLLOW |
      (options.exclusive ? fsConstants.O_EXCL : fsConstants.O_TRUNC)
    const handle = await open(diskPath, flags, 0o600)
    let opened: Awaited<ReturnType<typeof handle.stat>> | undefined
    let published = false
    try {
      opened = await handle.stat()
      const parentAfter = await realpath(dirname(diskPath))
      if (parentAfter !== parentBefore) {
        throw new Error('OUTSIDE_WORKSPACE: 目标父目录在打开过程中发生变化')
      }
      const targetAfter = await lstat(diskPath)
      if (
        targetAfter.isSymbolicLink() ||
        targetAfter.dev !== opened.dev ||
        targetAfter.ino !== opened.ino
      ) {
        throw new Error('OUTSIDE_WORKSPACE: 目标文件在打开过程中发生变化')
      }
      await this.validatePath(safe, 'write')
      if (typeof content === 'string') await handle.writeFile(content, 'utf8')
      else await handle.writeFile(content)
      await handle.sync()
      const [parentFinal, targetFinal] = await Promise.all([
        realpath(dirname(diskPath)),
        lstat(diskPath),
      ])
      if (
        parentFinal !== parentBefore ||
        targetFinal.isSymbolicLink() ||
        targetFinal.dev !== opened.dev ||
        targetFinal.ino !== opened.ino
      ) {
        throw new Error('OUTSIDE_WORKSPACE: 写入期间目标路径发生变化')
      }
      await this.validatePath(safe, 'write')
      published = true
      return safe
    } finally {
      try {
        await handle.close()
      } catch (error) {
        // Preserve the original write error and still clean up the partial copy.
        if (published) {
          published = false
          throw error
        }
      } finally {
        if (!published && opened && options.exclusive) {
          try {
            const current = await lstat(diskPath)
            if (current.dev === opened.dev && current.ino === opened.ino) await unlink(diskPath)
          } catch {
            // 只清理由本次独占创建且身份未变化的文件。
          }
        }
      }
    }
  }

  private async authorizedWriteTarget(path: string): Promise<string> {
    const canonical = await this.validatePath(path, 'write', true)
    await this.assertWritableLeaf(path)
    return canonical
  }

  private async assertWritableLeaf(path: string) {
    try {
      const entry = await lstat(path)
      if (entry.isSymbolicLink()) {
        throw new Error('LINK_NOT_FILE: 不支持直接写入文件符号链接')
      }
      return entry
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  /** Check an existing index before creating files that would need registration. */
  async assertReplaceable(filePath: string): Promise<void> {
    const safe = await this.validatePath(filePath, 'write')
    await this.replacementMode(await this.authorizedWriteTarget(safe))
  }

  // A writable parent allows rename even when writing the existing file is forbidden.
  private async replacementMode(path: string): Promise<number> {
    const entry = await this.assertWritableLeaf(path)
    if (!entry?.isFile()) throw Error('保存目标已变化，请重新读取文件')
    if (!(entry.mode & 0o222))
      throw Object.assign(Error('文件为只读，无法保存'), { code: 'EACCES' })
    await access(path, fsConstants.W_OK)
    return entry.mode & 0o777
  }

  private canOpenTreeFileLink(target: string, root: string | null): boolean {
    const context = this.accessContexts.getStore()
    if (
      !root ||
      !this.assertMachineBrowsable ||
      context?.rendererId === undefined ||
      context.trustedWorkspace ||
      context.ownerDeskFiles ||
      context.spaceEdit
    )
      return false
    return isCurrentProjectFile(
      target,
      root,
      this.findKnownWorkspaceRoot(context.rendererId, target, true),
    )
  }

  /** 读取目录内容（options.showHiddenFiles 为真时不过滤 . 开头的隐藏文件） */
  async readDir(
    dirPath: string,
    options?: { showHiddenFiles?: boolean; folderTab?: boolean; namesOnly?: boolean },
  ): Promise<DirEntry[]> {
    const safe = await this.validatePath(dirPath, 'workspace-browse')
    const root = this.getCurrentAccessRoot()
    if (root && safe !== resolve(root)) await this.assertNoDirectoryCycle(root, safe)
    const directory = await this.validatePath(safe, 'workspace-browse', true)
    if (options?.folderTab && (isMacPackagePath(safe) || isMacPackagePath(directory)))
      throw Error(packageOpenError)
    const listNames = async () => {
      const result = []
      let count = 0
      for await (const item of await opendir(directory)) {
        if (++count > 2000) throw Error('本层超过 2000 项，请从文件树打开具体的板子')
        if (item.isFile() || item.isDirectory()) result.push(item)
      }
      return result
    }
    const entries = options?.namesOnly
      ? await listNames()
      : await readdir(directory, { withFileTypes: true })
    const desk = this.accessContexts.getStore()?.ownerDeskFiles

    return (
      await Promise.all(
        entries
          .filter(
            (e) =>
              !desk ||
              scopedPathAccess(
                desk,
                join(directory, e.name),
                'physical',
                this.hasFullAgentAccess(),
              ) !== 'deny',
          )
          .filter((e) => options?.showHiddenFiles || !e.name.startsWith('.'))
          .map(async (e): Promise<DirEntry> => {
            const path = join(safe, e.name)
            if (options?.namesOnly)
              return { name: e.name, path, type: e.isDirectory() ? 'directory' : 'file' }
            if (e.isSymbolicLink()) {
              try {
                const target = await realpath(path)
                const targetStat = await stat(target)
                if (targetStat.isDirectory()) {
                  if (root) await this.assertNoDirectoryCycle(root, path)
                  return { name: e.name, path, type: 'directory', symbolicLink: { target } }
                }
                return {
                  name: e.name,
                  path,
                  type: 'file',
                  symbolicLink:
                    targetStat.isFile() &&
                    (options?.folderTab || this.canOpenTreeFileLink(target, root))
                      ? { target }
                      : { target, error: '暂不支持直接打开文件符号链接' },
                }
              } catch (error) {
                const code = (error as NodeJS.ErrnoException).code
                return {
                  name: e.name,
                  path,
                  type: 'directory',
                  symbolicLink: {
                    // 回传原始链接文本，悬空链接也能看出它想指向哪里
                    rawTarget: await readlink(path).catch(() => undefined),
                    error:
                      code === 'ENOENT'
                        ? '链接目标不存在'
                        : code === 'EACCES' || code === 'EPERM'
                          ? '没有权限访问链接目标'
                          : '链接循环或目标不可访问',
                  },
                }
              }
            }
            return {
              name: e.name,
              path,
              type: e.isDirectory() ? ('directory' as const) : ('file' as const),
              extension: e.isFile() ? extname(e.name).toLowerCase() : undefined,
            }
          }),
      )
    ).sort((a, b) => {
      // 目录优先，然后按名称排序
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
  }

  /** 主进程拥有的有界工作空间搜索；不跟随符号链接，且在扫描期间持续复核工作空间。 */
  private readonly searches = new Map<number, string>()

  async searchWorkspace(input: FsSearchWorkspaceInput): Promise<FsSearchWorkspaceResult> {
    const root = resolve(input.workspaceKey)
    const context = this.accessContexts.getStore()
    const renderer = context?.rendererId
    const globalSearch = !!input.scope || input.includeText
    const assertCurrent = () => {
      context?.assertCurrent?.()
      const active = this.getCurrentAccessRoot()
      if (
        !active ||
        resolve(active) !== root ||
        (globalSearch && renderer !== undefined && this.searches.get(renderer) !== input.requestId)
      )
        throw Error('STALE_WORKSPACE: 搜索请求已失效')
    }
    if (globalSearch && renderer !== undefined) this.searches.set(renderer, input.requestId)
    assertCurrent()
    const roots = new Set([root])
    if (input.scope === 'registered') {
      if (
        renderer === undefined ||
        context?.trustedWorkspace ||
        context?.ownerDeskFiles ||
        context?.spaceEdit
      )
        throw Error('仅工作台可搜索全部本地项目')
      const registered = new Set(this.listRegisteredWorkspaces().map((path) => resolve(path)))
      for (const path of input.projectPaths ?? [])
        if (registered.has(resolve(path))) roots.add(resolve(path))
    }
    const query = input.query.trim().toLocaleLowerCase()
    const limit = input.maxResults ?? DEFAULT_SEARCH_RESULT_LIMIT
    const results: FsSearchWorkspaceResult['results'] = []
    const candidates: typeof results = []
    const pending = Array.from(roots, (base) => ({ base, directory: base }))
    const accepted = new Map<string, string>()
    const seen = new Set<string>()
    let scannedEntries = 0,
      skippedRoots = 0,
      truncated = false
    for (let i = 0; i < pending.length; i++) {
      assertCurrent()
      const { directory, base } = pending[i]
      let entries
      try {
        const canonical = await realpath(await this.validatePath(directory))
        if (directory === base) accepted.set(base, canonical)
        if (!isPathWithin(accepted.get(base)!, canonical))
          throw Error('OUTSIDE_WORKSPACE: 搜索目录逃逸工作空间')
        if (seen.has(canonical)) continue
        seen.add(canonical)
        entries = await readdir(directory, { withFileTypes: true })
      } catch (error) {
        if (!globalSearch || directory === root) throw error
        if (directory === base) {
          skippedRoots++
          accepted.delete(base)
        } else truncated = true
        continue
      }
      for (const entry of entries) {
        scannedEntries++
        if (globalSearch && scannedEntries > 50000) {
          truncated = true
          break
        }
        if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) continue
        const path = join(directory, entry.name)
        const extension = entry.isFile() ? extname(entry.name).toLowerCase() : undefined
        const item: (typeof results)[number] = {
          name: entry.name,
          path,
          type: entry.isFile() ? 'file' : 'directory',
          extension,
          ...(globalSearch ? { root: base } : {}),
        }
        const hidden = entry.name.startsWith('.')
        if (
          entry.isDirectory() &&
          !SEARCH_IGNORED_DIRECTORIES.has(entry.name) &&
          !(globalSearch && hidden)
        )
          pending.push({ base, directory: path })
        if (globalSearch && !entry.isFile()) continue
        const subject = globalSearch ? relative(base, path) : entry.name
        if (subject.toLocaleLowerCase().includes(query)) {
          if (results.length >= limit) {
            truncated = true
            break
          }
          results.push(item)
        } else if (
          input.includeText &&
          !hidden &&
          extension &&
          /^(?:\.(?:md|mdx|txt|csv|ts|tsx|js|jsx|mjs|cjs|css|scss|html|json|jsonc|yaml|yml|toml|xml|ini|py|go|rs|java|c|cpp|h|hpp|swift|sh|sql|vue|rb|kt|tex))$/.test(
            extension,
          )
        ) {
          if (candidates.length < 1200) candidates.push(item)
          else truncated = true
        }
      }
      if (results.length >= limit || (globalSearch && scannedEntries > 50000)) {
        truncated ||= i + 1 < pending.length
        break
      }
    }
    let bytes = 0
    for (let i = 0; i < candidates.length; i += 6) {
      assertCurrent()
      if (results.length >= limit || bytes >= 24 * 1024 * 1024) {
        truncated = true
        break
      }
      const matches = await Promise.all(
        candidates.slice(i, i + 6).map(async (item) => {
          try {
            const { buffer } = await readAuthorizedFile(
              async (path) => {
                assertCurrent()
                const safe = await this.validatePath(path)
                const real = await realpath(safe)
                if (!isPathWithin(accepted.get(item.root!)!, real)) throw Error('OUTSIDE_WORKSPACE')
                // Keep the registered spelling on repeat checks (macOS /var → /private/var).
                return safe
              },
              item.path,
              512 * 1024,
            )
            bytes += buffer.length
            if (buffer.includes(0)) return
            const text = buffer.toString('utf8')
            const at = text.toLocaleLowerCase().indexOf(query)
            if (at < 0) return
            const line = text.slice(0, at).split('\n').length
            const snippet = text
              .slice(Math.max(text.lastIndexOf('\n', at) + 1, at - 45), at + 105)
              .split('\n')[0]
              .trim()
            return { ...item, line, snippet }
          } catch {
            truncated = true
            return
          }
        }),
      )
      for (const item of matches)
        if (item) {
          if (results.length < limit) results.push(item)
          else truncated = true
        }
    }
    assertCurrent()
    return {
      ...input,
      query: input.query.trim(),
      results,
      truncated,
      scannedEntries,
      ...(globalSearch ? { roots: [...accepted.keys()], skippedRoots } : {}),
    }
  }

  private agentRelocationRoot() {
    const workspace = this.accessContexts.getStore()?.trustedWorkspace
    if (workspace?.kind !== 'local' || !workspace.rootPath)
      throw new Error('OUTSIDE_WORKSPACE: 需要可信本地工作空间')
    return resolve(workspace.rootPath)
  }

  private currentMachineAccess() {
    const context = this.accessContexts.getStore()
    return context?.ownerDeskFiles || context?.trustedWorkspace?.writeBoundary
      ? undefined
      : context?.trustedWorkspace?.machineAccess
  }

  /** How far a batch may reach. Relative paths still start at the workspace root. */
  private agentRelocationScope() {
    const root = this.agentRelocationRoot()
    return this.currentMachineAccess() ? parse(root).root : root
  }

  private async validateBatchPath(path: string, entry: boolean) {
    await assertAgentTarget(path, entry)
    const root = this.agentRelocationScope()
    if (!this.hasFullAgentAccess() && !isPathWithin(root, path))
      throw new Error('OUTSIDE_WORKSPACE')
    let canonical: string
    if (entry) {
      await this.validateEntryPath(path)
      canonical = join(await this.validatePath(dirname(path), 'write', true), basename(path))
    } else {
      canonical = await this.validatePath(path, 'write', true)
    }
    const desk = this.accessContexts.getStore()?.ownerDeskFiles
    if (
      entry &&
      desk &&
      (scopedPathAccess(desk, canonical, 'physical', this.hasFullAgentAccess()) !== 'write' ||
        containsProtectedRoot(desk, canonical))
    )
      throw Error('不能搬移或覆盖 Bot 交办目录及其上级目录')
    if (
      [path, canonical].some((value) =>
        value.split(sep).some((part) => part.toLowerCase() === '.git'),
      )
    )
      throw new Error('PROTECTED_PATH: ' + path)
    return canonical
  }

  async moveSummaryFacts(input: unknown) {
    const root = this.agentRelocationRoot()
    const scope = this.agentRelocationScope()
    const { moves, createParents } = editorMoveSchema.parse(input)
    let directories = 0
    const missing = new Set<string>()
    for (const move of moves) {
      const source = resolve(root, move.sourcePath)
      const target = resolve(root, move.targetPath)
      if (!isPathWithin(scope, source) || !isPathWithin(scope, target))
        throw new Error('OUTSIDE_WORKSPACE')
      if (source === root || target === root) throw new Error('EINVAL: 不能搬移工作空间根目录')
      await this.validateBatchPath(source, true)
      if ((await lstat(source)).isDirectory()) directories++
      let parent = dirname(target)
      while (createParents && isPathWithin(scope, parent) && parent !== scope) {
        await this.validateBatchPath(parent, false)
        if (await entryExists(parent)) break
        missing.add(parent)
        parent = dirname(parent)
      }
    }
    return { directories, missing: [...missing] }
  }

  async moveConfirmationReason(input: unknown) {
    const root = this.agentRelocationRoot()
    const scope = this.agentRelocationScope()
    const { moves } = editorMoveSchema.parse(input)
    if (moves.length >= 6) return `批量移动 ${moves.length} 项（不删除、不覆盖）需要本次确认`
    const diaryDirectory = (await readWorkspaceSettings(root)).settings.diary?.directory
    const diaryRoot = diaryDirectory ? resolve(root, diaryDirectory) : null
    const diaryEntry = (path: string) =>
      diaryRoot &&
      /^\d{4}\/(0[1-9]|1[0-2])(?:-\d{2})?\/\d{4}[_-].+\.md$/i.test(
        relative(diaryRoot, path).split(sep).join('/'),
      )
    for (const move of moves) {
      const source = resolve(root, move.sourcePath)
      const target = resolve(root, move.targetPath)
      if (source === target) continue
      if (!isPathWithin(scope, source) || !isPathWithin(scope, target))
        throw new Error('OUTSIDE_WORKSPACE')
      await this.validateBatchPath(source, true)
      if (diaryEntry(source) && !diaryEntry(target)) return '移动将改变日记路径格式，需要本次确认'
      if (!(await lstat(source)).isDirectory()) continue
      const crossDirectory = dirname(source) !== dirname(target)
      const couldContainDiary = (path: string) => {
        if (!diaryRoot) return false
        if (isPathWithin(path, diaryRoot)) return true
        return /^(?:\d{4})(?:\/(?:0[1-9]|1[0-2])(?:-\d{2})?)?$/.test(
          relative(diaryRoot, path).split(sep).join('/'),
        )
      }
      if (!crossDirectory && !couldContainDiary(source)) continue
      let count = 0
      const scan = async (directory: string): Promise<string | null> => {
        const entries = await opendir(await this.validatePath(directory))
        for await (const entry of entries) {
          if (crossDirectory && !entry.isDirectory() && ++count >= 20)
            return '跨目录搬移含至少 20 个后代文件的文件夹，需要本次确认'
          const path = join(directory, entry.name)
          if (
            entry.isFile() &&
            diaryEntry(path) &&
            !diaryEntry(join(target, relative(source, path)))
          )
            return '移动将改变日记路径格式，需要本次确认'
          if (entry.isDirectory() && (crossDirectory || couldContainDiary(path))) {
            const reason = await scan(path)
            if (reason) return reason
          }
        }
        return null
      }
      const reason = await scan(source)
      if (reason) return reason
    }
    return null
  }

  async mkdirEntries(input: unknown, signal?: AbortSignal) {
    const root = this.agentRelocationRoot()
    return mkdirBatch(
      root,
      editorMkdirSchema.parse(input).paths,
      (path, entry) => this.validateBatchPath(path, entry),
      signal,
      this.hasFullAgentAccess() ? parse(root).root : this.agentRelocationScope(),
    )
  }

  async relocateEntries(input: unknown, hooks: BatchHooks) {
    const root = this.agentRelocationRoot()
    const { moves, createParents } = editorMoveSchema.parse(input)
    return relocateBatch({
      root,
      scope: this.agentRelocationScope(),
      moves,
      createParents,
      hooks,
      journal: this.requireRelocationJournal(),
      validate: (path, entry) => this.validateBatchPath(path, entry),
      relocateMarkdown: (move, edits) =>
        this.relocateMarkdownDocument(move, { edits, companionMoves: move.companionMoves }),
    })
  }

  async beginFileRelocation(input: FsBeginFileRelocationInput): Promise<void> {
    const journal = this.requireRelocationJournal()
    const workspacePath = await this.validatePath(input.workspacePath)
    const moves = await Promise.all(
      input.moves.map(async (move) => ({
        sourcePath: await this.validateEntryPath(move.sourcePath),
        targetPath: await this.validateEntryPath(move.targetPath),
      })),
    )
    // Reserve companion paths before UI disk I/O as well, so a concurrent Agent
    // move cannot claim the assets between the intent and markCommitted.
    for (const move of [...moves]) {
      if (
        !isMarkdownDocumentPath(move.sourcePath) ||
        !isMarkdownDocumentPath(move.targetPath) ||
        !(await lstat(move.sourcePath)).isFile()
      )
        continue
      const sourcePath = join(dirname(move.sourcePath), markdownAssetDirectoryName(move.sourcePath))
      const targetPath = join(dirname(move.targetPath), markdownAssetDirectoryName(move.targetPath))
      if (
        sourcePath !== targetPath &&
        (await entryExists(sourcePath)) &&
        !moves.some((item) => item.sourcePath === sourcePath)
      ) {
        moves.push({
          sourcePath: await this.validateEntryPath(sourcePath),
          targetPath: await this.validateEntryPath(targetPath),
        })
      }
    }
    for (const move of moves) {
      if (
        !isPathWithin(workspacePath, move.sourcePath) ||
        !isPathWithin(workspacePath, move.targetPath)
      ) {
        throw new Error('OUTSIDE_WORKSPACE: relocation journal path does not belong to workspace')
      }
    }
    await journal.begin({ operationId: input.operationId, workspacePath, moves })
  }

  async markFileRelocationCommitted(input: FsCommitFileRelocationInput): Promise<void> {
    const journal = this.requireRelocationJournal()
    const workspacePath = this.getCurrentAccessRoot()
    if (!workspacePath) throw new Error('OUTSIDE_WORKSPACE: relocation has no active workspace')
    const moves = await Promise.all(
      input.moves.map(async (move) => ({
        sourcePath: await this.validateEntryPath(move.sourcePath),
        targetPath: await this.validateEntryPath(move.targetPath),
      })),
    )
    await journal.markCommitted(input.operationId, resolve(workspacePath), moves)
  }

  async removeFileRelocation(operationId: string): Promise<void> {
    const workspacePath = this.getCurrentAccessRoot()
    if (!workspacePath) throw new Error('OUTSIDE_WORKSPACE: relocation has no active workspace')
    await this.requireRelocationJournal().remove(operationId, resolve(workspacePath))
  }

  async listPendingFileRelocations(workspacePath: string): Promise<FsFileRelocationJournalEntry[]> {
    const safeWorkspace = await this.validatePath(workspacePath)
    return this.requireRelocationJournal().listForWorkspace(safeWorkspace)
  }

  private requireRelocationJournal(): FileRelocationJournal {
    if (!this.relocationJournal) throw new Error('FILE_RELOCATION_JOURNAL_UNAVAILABLE')
    return this.relocationJournal
  }

  /** 读取文件内容 */
  async readFile(filePath: string): Promise<{ content: string; encoding: string }> {
    const { path: safe, buffer } = await this.readAuthorizedFile(filePath)
    const ext = extname(safe).toLowerCase()

    // 二进制文件返回 base64，避免编辑器把模型/压缩包当 UTF-8 文本解析。
    if (isBinaryFileExtension(ext)) {
      return { content: buffer.toString('base64'), encoding: 'base64' }
    }

    return { content: buffer.toString('utf-8'), encoding: 'utf-8' }
  }

  private async manufacturingBoard(pcbPath: string) {
    const safe = await this.validatePath(pcbPath, 'read')
    if (extname(safe).toLowerCase() !== '.kicad_pcb') {
      throw new Error('只有 KiCad 电路板文件（.kicad_pcb）可以导出生产文件')
    }
    await this.readAuthorizedFile(safe, KICAD_MAX_FILE_BYTES)
    return safe
  }
  async inspectKicadAssembly(pcbPath: string) {
    return this.kicad.inspectAssembly(await this.manufacturingBoard(pcbPath))
  }
  async exportKicadManufacturing(pcbPath: string, version?: string): Promise<KicadExportResult> {
    const safe = await this.manufacturingBoard(pcbPath)
    await this.validatePath(dirname(safe), 'write')
    return version
      ? this.kicad.exportManufacturing(safe, version)
      : this.kicad.exportManufacturing(safe)
  }

  async readTextDocument(filePath: string, maxBytes = Infinity): Promise<FsTextDocumentSnapshot> {
    assertNotAltiumText(filePath)
    const { path: safe, buffer, fileStat } = await this.readAuthorizedFile(filePath, maxBytes)
    return textDocumentSnapshot(safe, buffer, Number(fileStat.mtimeMs))
  }

  /**
   * Read-only authorized byte read for Altium part indexing.
   * Reuses the exact workspace/picker/linked-directory authorization and TOCTOU checks.
   */
  async readAuthorizedAltiumBytes(filePath: string): Promise<{
    path: string
    fileName: string
    buffer: Buffer
    mtimeMs: number
    size: number
  }> {
    const safe = await this.validatePath(filePath, 'read')
    const ext = extname(safe).toLowerCase()
    if (!isAltiumFileExtension(ext)) {
      throw new Error('UNSUPPORTED_ALTIUM_EXT: 仅支持读取 Altium 图纸或工程文件')
    }
    const { buffer, fileStat } = await this.readAuthorizedFile(safe, ALTIUM_MAX_FILE_BYTES)
    await this.validatePath(safe, 'read')
    return {
      path: safe,
      fileName: parse(safe).base,
      buffer,
      mtimeMs: Number(fileStat.mtimeMs),
      size: Number(fileStat.size),
    }
  }

  /** 渲染只读文件预览。渲染进程只消费结构化结果，不直接读取本机文件。 */
  async renderFile(filePath: string, options?: FsRenderOptions): Promise<FsRenderResult> {
    const safe = await this.validatePath(filePath)
    const ext = extname(safe).toLowerCase()
    const parsed = parse(safe)
    const format = fileFormat(safe)

    if (format === 'kicad') {
      await this.readAuthorizedFile(safe, KICAD_MAX_FILE_BYTES)
      // kicad-cli reads sibling sheets and project settings, so the whole folder must be readable.
      await this.validatePath(parsed.dir, 'read')
      if (ext === '.kicad_pro') {
        const documents: KicadProjectPreview['documents'] = []
        for (const entry of await readdir(parsed.dir, { withFileTypes: true })) {
          const kind = extname(entry.name).toLowerCase()
          if (!entry.isFile() || (kind !== '.kicad_pcb' && kind !== '.kicad_sch')) continue
          documents.push({
            name: entry.name,
            path: join(parsed.dir, entry.name),
            documentKind: kind === '.kicad_pcb' ? 'pcb' : 'schematic',
          })
        }
        // The project's own board and root sheet first, then the other sheets.
        const rank = (name: string): number => (parse(name).name === parsed.name ? 0 : 1)
        documents.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
        return { kind: 'kicad-project', fileName: parsed.base, path: safe, documents }
      }
      const drawing = await this.kicad.render(safe, options)
      await this.validatePath(safe, 'read')
      return { kind: 'kicad-drawing', fileName: parsed.base, path: safe, ...drawing }
    }

    const preview = await renderSharedPreview({
      kind: 'local',
      path: safe,
      fileName: parsed.base,
      format,
      options,
      readBytes: async (limit) => (await this.readAuthorizedFile(safe, limit)).buffer,
      size: async () => (await stat(safe)).size,
      verifyReference: async (normalized) => {
        const target = await this.validatePath(resolve(dirname(safe), normalized), 'read')
        if (!(await stat(target)).isFile()) throw new Error('not a file')
        return target
      },
      revalidate: () => this.validatePath(safe, 'read'),
    })
    if (preview) return preview

    return {
      kind: 'unsupported',
      reason: '此文件类型暂无内置预览器。可用系统默认应用打开，或发送到会话让 Agent 按路径处理。',
      fileName: parsed.base,
      path: safe,
    }
  }

  /** 解压 zip 到同级同名目录；自动避开重名目录，并阻止 zip slip 路径穿越。 */
  async extractZip(filePath: string): Promise<FsExtractZipResult> {
    const safe = await this.validatePath(filePath)
    if (extname(safe).toLowerCase() !== '.zip') {
      throw new Error('仅支持解压 .zip 文件')
    }

    const targetDir = await this.validatePath(
      await uniqueExtractDir(dirname(safe), basename(safe, extname(safe))),
      'write',
    )
    await mkdir(targetDir, { recursive: true })
    const extracted = await extractZipToDirectory(safe, targetDir)
    return { targetDir, extracted }
  }

  /** 写入文件 */
  async writeFile(filePath: string, content: string): Promise<void> {
    assertNotAltiumText(filePath)
    await this.writeAuthorizedFile(filePath, content)
  }

  /** 新建空文件；目标已存在时拒绝，避免文件树“新建”静默截断原文件。 */
  async createFile(filePath: string): Promise<void> {
    await this.writeAuthorizedFile(filePath, '', { exclusive: true })
  }

  /**
   * `expectedHash` is the version this save replaces: a hash, or `null` when the file must not
   * exist yet. Leaving it out skips the check, so never use `undefined` to mean "new file".
   */
  onStudioSave?: (path: string, previous: string | null, hash: string) => void
  async saveTextDocument(input: FsSaveTextDocumentInput): Promise<FsSaveTextDocumentResult> {
    return this.withEditorSaveAs(input.saveAsId, input.filePath, () =>
      this.saveTextSnapshot(input, this.accessContexts.getStore()?.preserveMarkdown),
    )
  }

  /** Preserve task Markdown verbatim, with the same access, conflict and atomic-write checks. */
  saveTaskMarkdown(filePath: string, content: string, expectedHash: string | null) {
    return this.saveTextSnapshot({ filePath, content, expectedHash }, true)
  }

  private async saveTextSnapshot(
    input: FsSaveTextDocumentInput,
    taskMarkdown = false,
  ): Promise<FsSaveTextDocumentResult> {
    assertNotAltiumText(input.filePath)
    const callerContext = this.accessContexts.getStore()
    // The picker observed this version. Neither a force flag nor a stale caller can replace it.
    const selected = callerContext?.editorSaveTarget
    if (selected?.expectedHash !== undefined)
      input = { ...input, force: false, expectedHash: selected.expectedHash }
    const initialSafe = await this.validatePath(input.filePath, 'write')
    const initialDiskPath = await this.authorizedWriteTarget(initialSafe)
    const queueKey = saveTargetQueueKey(initialDiskPath)

    return this.enqueueTextSave(queueKey, callerContext, async () => {
      const safe = await this.validatePath(input.filePath, 'write')
      const diskPath = await this.authorizedWriteTarget(safe)
      if (saveTargetQueueKey(diskPath) !== queueKey) {
        throw new Error('LINK_CHANGED: 保存排队期间目标路径发生变化')
      }
      // An update must not recreate a directory moved outside Studio.
      if (input.force || typeof input.expectedHash !== 'string')
        await mkdir(dirname(diskPath), { recursive: true })
      await this.validatePath(safe, 'write')

      const current = await readTextDocumentIfExists(safe)
      if (
        !input.force &&
        input.expectedHash !== undefined &&
        (current?.hash ?? null) !== input.expectedHash
      ) {
        return { status: 'conflict', current }
      }

      const mode = current ? await this.replacementMode(diskPath) : undefined
      // Task files (ADR 0035) start with YAML properties; the Markdown asset pipeline would put
      // its metadata comment in front of them and create an asset manifest beside the task.
      const prepared =
        !taskMarkdown &&
        !(callerContext && this.saveCapabilities.has(callerContext)) &&
        isMarkdownDocumentPath(safe) &&
        !/\.(?:work|longterm)\.md$/i.test(safe)
          ? await this.markdownDocuments.prepareSave(safe, input.content)
          : null
      const content = prepared?.content ?? input.content
      // A valid document name may already consume the filesystem's entire component limit.
      const suffix = `.${randomUUID()}.tmp`
      const tempName = `.${basename(safe)}${suffix}`
      const tempPath = join(
        dirname(diskPath),
        Buffer.byteLength(tempName) > 255 ? suffix : tempName,
      )
      const temp = await open(tempPath, 'wx', mode === undefined ? 0o666 : 0o600)
      try {
        try {
          await temp.writeFile(content, 'utf8')
          // fchmod restores the exact permission bits even under a restrictive umask.
          if (mode !== undefined) await temp.chmod(mode)
        } finally {
          await temp.close()
        }
        await this.validatePath(safe, 'write')
        if ((await realpath(dirname(safe))) !== (await realpath(dirname(diskPath)))) {
          throw new Error('LINK_CHANGED: 保存期间目录目标发生变化')
        }
        if (!input.force && input.expectedHash !== undefined) {
          // 操作系统没有原子的“比较后替换”重命名原语，最后一次读盘与 rename 之间仍存在极短竞争窗口。
          // prepareSave 已整理的资源目录保留不动：别的程序可能同时往里放了图片，下次保存会复用它。
          const latest = await readTextDocumentIfExists(safe)
          if (latest?.hash !== current?.hash) {
            await unlink(tempPath).catch(() => {})
            return { status: 'conflict', current: latest }
          }
        }
        if (mode === undefined) {
          callerContext?.assertCurrent?.()
          const published = await publishNewFile(tempPath, diskPath)
          await unlink(tempPath).catch(() => {})
          if (!published) {
            return { status: 'conflict', current: await readTextDocumentIfExists(safe) }
          }
        } else {
          if ((await this.replacementMode(diskPath)) !== mode)
            throw Error('保存期间文件权限已变化，请重新确认后再保存')
          callerContext?.assertCurrent?.()
          await rename(tempPath, diskPath)
        }
        if (prepared) await this.markdownDocuments.finalizeSave(prepared)
      } catch (error) {
        await unlink(tempPath).catch(() => {})
        throw error
      }

      const snapshot = await this.readTextDocument(safe)
      if (
        callerContext?.rendererId &&
        !callerContext.trustedWorkspace &&
        snapshot.content === input.content &&
        input.expectedHash === (current?.hash ?? null)
      )
        this.onStudioSave?.(diskPath, current?.hash ?? null, snapshot.hash)
      return { status: 'saved', snapshot }
    })
  }

  private enqueueTextSave<T>(
    queueKey: string,
    callerContext: FileAccessContext | undefined,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = this.textSaveQueues.get(queueKey) ?? Promise.resolve()
    let releaseGate!: () => void
    const gate = new Promise<void>((resolveGate) => {
      releaseGate = resolveGate
    })
    this.textSaveQueues.set(queueKey, gate)

    const runWithCallerContext = (): Promise<T> =>
      callerContext !== undefined
        ? this.accessContexts.run(callerContext, operation)
        : this.accessContexts.exit(operation)

    return (async () => {
      await previous
      try {
        return await runWithCallerContext()
      } finally {
        if (this.textSaveQueues.get(queueKey) === gate) {
          this.textSaveQueues.delete(queueKey)
        }
        releaseGate()
      }
    })()
  }

  async importDocumentAsset(
    documentPath: string,
    sourcePath: string,
  ): Promise<FsDocumentAssetResult> {
    const safeDocument = await this.validatePath(documentPath, 'write')
    const safeSource = await this.validatePath(sourcePath)
    const extension = extname(safeSource).toLowerCase()
    if (!isImageFileExtension(extension)) {
      throw new Error('仅支持导入图片资源')
    }
    return this.markdownDocuments.importAsset(safeDocument, safeSource)
  }

  async saveDocumentAsset(input: {
    documentPath: string
    fileName: string
    mimeType: string
    content: string
    encoding: 'base64'
  }): Promise<FsDocumentAssetResult> {
    const safeDocument = await this.validatePath(input.documentPath, 'write')
    if (input.encoding !== 'base64' || !input.mimeType.startsWith('image/')) {
      throw new Error('仅支持 base64 图片资源')
    }
    const extension = imageExtensionForMimeType(input.mimeType)
    if (!extension) throw new Error(`不支持的图片类型: ${input.mimeType}`)
    const requestedName = basename(input.fileName || `image-${Date.now()}${extension}`)
    const fileName = extname(requestedName) ? requestedName : `${requestedName}${extension}`
    return this.markdownDocuments.saveAsset(
      safeDocument,
      fileName,
      Buffer.from(input.content, 'base64'),
    )
  }

  private async illustrationTarget(path: string): Promise<string> {
    const document = await this.validatePath(path, 'write')
    const desk = this.accessContexts.getStore()?.ownerDeskFiles
    if (desk) {
      for (const dir of [
        markdownAssetDirectoryPath(document),
        legacyMarkdownAssetDirectoryPath(document),
      ]) {
        const canonical = await this.validatePath(dir, 'write', true)
        if (containsProtectedRoot(desk, canonical))
          throw Error('OUTSIDE_WORKSPACE: 插图资源目录包含受保护文件')
      }
    }
    return document
  }

  async applyMarkdownIllustrations(input: {
    documentPath: string
    expectedHash: string
    illustrations: Array<{
      fileName: string
      mimeType: string
      content: Buffer
      alt: string
      anchorText?: string
      placement: 'before' | 'after' | 'end'
    }>
  }): Promise<{
    snapshot: FsTextDocumentSnapshot
    assets: FsDocumentAssetResult[]
  }> {
    const safeDocument = await this.illustrationTarget(input.documentPath)
    if (!isMarkdownDocumentPath(safeDocument)) {
      throw new Error('自动配图仅支持 Markdown 文档')
    }
    if (input.illustrations.length === 0) throw new Error('至少需要一张插图')
    const current = await this.readTextDocument(safeDocument)
    if (current.hash !== input.expectedHash) {
      throw new Error('Markdown 文档已发生变化，请重新读取后再配图')
    }
    preflightMarkdownIllustrationAnchors(current.content, input.illustrations)

    const assets: FsDocumentAssetResult[] = []
    try {
      for (const illustration of input.illustrations) {
        const extension = imageExtensionForMimeType(illustration.mimeType)
        if (!extension) throw new Error(`不支持的生成图片类型: ${illustration.mimeType}`)
        const requestedName = extname(illustration.fileName)
          ? illustration.fileName
          : `${illustration.fileName}${extension}`
        assets.push(
          await this.markdownDocuments.saveAsset(safeDocument, requestedName, illustration.content),
        )
      }

      const content = insertMarkdownIllustrations(
        current.content,
        input.illustrations.map((illustration, index) => ({
          ...illustration,
          relativePath: assets[index].relativePath,
        })),
      )
      const result = await this.saveTextDocument({
        filePath: safeDocument,
        content,
        expectedHash: current.hash,
      })
      if (result.status !== 'saved') {
        throw new Error('Markdown 文档已发生变化，未插入生成图片')
      }
      return { snapshot: result.snapshot, assets }
    } catch (error) {
      await this.markdownDocuments
        .removeAssets(
          safeDocument,
          assets.map((asset) => asset.path),
        )
        .catch((rollbackError) => {
          console.error('[FileService] 自动配图资源回滚失败:', rollbackError)
        })
      throw error
    }
  }

  async preflightMarkdownIllustrations(input: {
    documentPath: string
    expectedHash?: string
    illustrations: Array<{
      anchorText?: string
      placement: 'before' | 'after' | 'end'
    }>
  }): Promise<FsTextDocumentSnapshot> {
    const safeDocument = await this.illustrationTarget(input.documentPath)
    if (!isMarkdownDocumentPath(safeDocument)) {
      throw new Error('自动配图仅支持 Markdown 文档')
    }
    const current = await this.readTextDocument(safeDocument)
    if (input.expectedHash && current.hash !== input.expectedHash) {
      throw new Error('Markdown 文档已发生变化，请重新读取后再配图')
    }
    preflightMarkdownIllustrationAnchors(current.content, input.illustrations)
    return current
  }

  async inspectMarkdownDocument(documentPath: string) {
    const safe = await this.validatePath(documentPath)
    if (!isMarkdownDocumentPath(safe)) throw new Error('仅支持检查 Markdown 文档')
    return this.markdownDocuments.inspect(safe)
  }

  /** The dialog returns the identity used for editor locks, including new files under links.
   * Unlike export pickers this selection can only be redeemed by its own Save As IPC. */
  async captureEditorSaveTarget(rendererId: number, path: string) {
    if (!this.assertMachineBrowsable) throw Error('本机文件服务不可用')
    // Preserve the picker's spelling. Canonicalizing a leaf link would authorize its referent.
    await this.assertWritableLeaf(path)
    const filePath = await this.assertMachineBrowsable(path)
    const markdownTargetHash = await this.withAccess(
      { rendererId, editorSaveTarget: { path: filePath, selectedPath: path } },
      async () => {
        const target = await this.validatePath(filePath, 'write')
        await this.assertNoParkedDraft(target)
        return (await readTextDocumentIfExists(target))?.hash ?? null
      },
    )
    const saveAsId = randomUUID()
    this.getLivePickerCapabilities(rendererId).push({
      kind: 'file-write',
      path: filePath,
      saveAsId,
      selectedPath: path,
      expectedHash: markdownTargetHash,
      remainingUses: 1,
      expiresAt: this.now() + FILE_PICKER_CAPABILITY_TTL_MS,
    })
    return { filePath, saveAsId, markdownTargetHash }
  }

  private async assertNoParkedDraft(path: string) {
    if (await this.hasInactiveEditorDraft?.(path))
      throw Error('目标文件在另一个工作空间有未保存的修改，请先保存它或换个文件名')
  }

  private async withEditorSaveAs<T>(
    saveAsId: string | undefined,
    path: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (!saveAsId) return operation()
    const context = this.accessContexts.getStore()
    if (
      context?.rendererId === undefined ||
      context.externalSave ||
      context.trustedWorkspace ||
      context.ownerDeskFiles ||
      context.spaceEdit
    )
      throw Error('无效的另存为请求')
    const grants = this.getLivePickerCapabilities(context.rendererId)
    const index = grants.findIndex((item) => item.saveAsId === saveAsId && item.path === path)
    if (index < 0) throw Error('另存为目标或授权已变化，请重新选择')
    const [selection] = grants.splice(index, 1)
    await this.assertNoParkedDraft(path)
    context.assertCurrent?.()
    return this.withAccess(
      {
        ...context,
        editorSaveTarget: {
          path,
          selectedPath: selection!.selectedPath ?? path,
          expectedHash: selection!.expectedHash,
        },
      },
      operation,
    )
  }

  async captureMarkdownSaveTarget(rendererId: number, path: string) {
    if (!isMarkdownDocumentPath(path)) return undefined
    return this.withAccess({ rendererId }, () => this.selectedTargetHash(path))
  }

  private async selectedTargetHash(path: string) {
    const target = await this.validatePath(path, 'write')
    return isMarkdownDocumentPath(target)
      ? ((await readTextDocumentIfExists(target))?.hash ?? null)
      : undefined
  }

  async saveMarkdownDocumentAs(input: FsMarkdownSaveAsInput) {
    // Resolve the optional asset source before consuming the one-shot destination.
    // An inaccessible source can still be retried as a text-only copy.
    const sourcePath = input.sourcePath ? await this.validatePath(input.sourcePath) : undefined
    return this.withEditorSaveAs(input.saveAsId, input.targetPath, () =>
      this.writeMarkdownCopy(input, sourcePath),
    )
  }

  private async writeMarkdownCopy(input: FsMarkdownSaveAsInput, sourcePath?: string) {
    const targetPath = await this.validatePath(input.targetPath, 'write')
    if (!isMarkdownDocumentPath(targetPath)) throw new Error('目标必须是 Markdown 文件')
    const original = await readTextDocumentIfExists(targetPath)
    const selected = this.accessContexts.getStore()?.editorSaveTarget
    const expectedHash =
      selected?.expectedHash !== undefined
        ? selected.expectedHash
        : input.expectedHash === undefined
          ? (original?.hash ?? null)
          : input.expectedHash
    if ((original?.hash ?? null) !== expectedHash) throw new Error('另存为的目标已变化，请重新选择')
    return this.markdownDocuments.saveAs({
      sourcePath,
      targetPath,
      content: input.content,
      save: async (filePath, content) => {
        const result = await this.saveTextDocument({ filePath, content, expectedHash })
        if (result.status !== 'saved') throw new Error('另存为时发生文件冲突')
        return result.snapshot
      },
    })
  }

  async relocateMarkdownDocument(
    input: { sourcePath: string; targetPath: string },
    batch?: { edits: RelocationEdits; companionMoves?: FsBeginFileRelocationInput['moves'] },
  ) {
    const sourcePath = await this.validatePath(input.sourcePath, 'write')
    const targetPath = await this.validatePath(input.targetPath, 'write')
    if (!isMarkdownDocumentPath(sourcePath) || !isMarkdownDocumentPath(targetPath)) {
      throw new Error('仅支持移动或重命名 Markdown 文档资源组')
    }
    const assetDir = markdownAssetDirectoryPath(sourcePath)
    if (assetDir !== markdownAssetDirectoryPath(targetPath) && (await entryExists(assetDir))) {
      await this.assertMovableMarkdownResources(sourcePath, assetDir)
    }
    return this.markdownDocuments.relocate({
      batch,
      sourcePath,
      targetPath,
      save: async (filePath, content, expectedHash) => {
        const result = await this.saveTextDocument({ filePath, content, expectedHash })
        if (result.status !== 'saved') throw new Error('移动文档时发生文件冲突')
        return result.snapshot
      },
    })
  }

  async exportMarkdownDocumentZip(input: { documentPath: string; targetPath: string }) {
    const documentPath = await this.validatePath(input.documentPath)
    const targetPath = await this.validatePath(input.targetPath, 'write')
    if (!isMarkdownDocumentPath(documentPath)) throw new Error('仅支持导出 Markdown 文档')
    if (extname(targetPath).toLowerCase() !== '.zip')
      throw new Error('导出文件必须使用 .zip 扩展名')
    const current = await this.readTextDocument(documentPath)
    return this.markdownDocuments.exportZip(documentPath, targetPath, current.content)
  }

  private async assertMovableMarkdownResources(documentPath: string, assetDir: string) {
    const root = this.getCurrentAccessRoot()
    if (!root || !isPathWithin(root, documentPath))
      throw new Error('无法在当前工作空间核对图片引用，已保留原资源')
    await this.assertExclusiveMarkdownResources(root, documentPath, [assetDir], false)
  }

  /** Shared by trash, relocation and retiring legacy originals. */
  private async assertExclusiveMarkdownResources(
    workspace: string,
    documentPath: string,
    resources: string[],
    trash = true,
  ) {
    const pending = [workspace]
    const root = await realpath(workspace)
    let entriesLeft = 50_000
    let bytesLeft = 32 * 1024 * 1024
    const incomplete = trash
      ? '无法完整检查资源引用，请选择“仅 Markdown”保留资源目录'
      : '无法完整检查共享资源引用，已保留原资源'
    while (pending.length) {
      const directory = pending.pop()!
      if (!isPathWithin(root, await realpath(directory))) throw new Error(incomplete)
      const dir = await opendir(await this.validatePath(directory))
      for await (const entry of dir) {
        if (--entriesLeft < 0) throw new Error(incomplete)
        const path = join(directory, entry.name)
        if (entry.isSymbolicLink() || path === documentPath || resources.includes(path)) continue
        if (entry.isDirectory()) {
          if (!NON_PROJECT_DIRECTORIES.has(entry.name)) pending.push(path)
          continue
        }
        if (!entry.isFile() || !isMarkdownDocumentPath(path)) continue
        const { buffer } = await this.readAuthorizedFile(
          path,
          Math.min(8 * 1024 * 1024, bytesLeft),
        ).catch(() => {
          throw new Error(incomplete)
        })
        bytesLeft -= buffer.length
        if (usesMarkdownResources(path, buffer.toString('utf8'), resources)) {
          throw new Error(
            '资源目录也被 ' +
              relative(workspace, path) +
              (trash ? ' 使用，请选择“仅 Markdown”保留共享资源' : ' 使用，已停止移动共享资源'),
          )
        }
      }
    }
  }

  async trashMarkdownDocument(input: {
    workspacePath: string
    documentPath: string
    includeAssets: boolean
  }) {
    const { workspacePath, targetPath: documentPath } = await this.validateWorkspaceTarget(
      input.workspacePath,
      input.documentPath,
      { allowWorkspaceRoot: false, write: true },
    )
    if (!isMarkdownDocumentPath(documentPath)) throw new Error('仅支持删除 Markdown 文档资源组')
    const resourceDirectories = input.includeAssets
      ? await this.markdownDocuments.existingResourceDirectories(documentPath)
      : []
    if (resourceDirectories.length) {
      await this.assertExclusiveMarkdownResources(workspacePath, documentPath, resourceDirectories)
      await this.validateWorkspaceTarget(workspacePath, documentPath, {
        allowWorkspaceRoot: false,
        write: true,
      })
    }
    const trashedPaths: string[] = []
    const failedPaths: string[] = []
    await shell.trashItem(documentPath)
    trashedPaths.push(documentPath)
    for (const resourcePath of resourceDirectories) {
      try {
        await shell.trashItem(resourcePath)
        trashedPaths.push(resourcePath)
      } catch {
        failedPaths.push(resourcePath)
      }
    }
    return { trashedPaths, failedPaths }
  }

  async trashPath(
    input: { workspacePath: string; targetPath: string },
    claimMachineTarget?: () => void,
  ) {
    // Only main-process callers can supply a function. Renderer calls keep the workspace boundary.
    if (claimMachineTarget) {
      const targetPath = input.targetPath
      if (
        !this.assertMachineBrowsable ||
        (await this.assertMachineBrowsable(targetPath)) !== targetPath ||
        targetPath === parse(targetPath).root ||
        targetPath === resolve(input.workspacePath)
      )
        throw Error('本机目标不安全或路径已变化')
      await assertAgentTarget(targetPath, true)
      claimMachineTarget()
      await shell.trashItem(targetPath)
      return { trashedPath: targetPath }
    }
    const { targetPath } = await this.validateWorkspaceTarget(
      input.workspacePath,
      input.targetPath,
      {
        allowWorkspaceRoot: false,
        entryOnly: true,
      },
    )
    await shell.trashItem(targetPath)
    return { trashedPath: targetPath }
  }

  /** 以调用方的原始授权检查文件，再由项目文件源核对本次读取的内容和目录身份。 */
  async assertWorkspaceFileAccess(workspacePath: string, targetPath: string): Promise<void> {
    if (this.getCurrentAccessRoot() !== workspacePath) throw Error('工作区已改变')
    await this.assertWorkspaceOrigin?.(workspacePath)
    await this.validateWorkspaceTarget(workspacePath, targetPath, { allowWorkspaceRoot: false })
  }

  async revealPath(input: { workspacePath: string; targetPath: string }): Promise<void> {
    const { targetPath } = await this.validateWorkspaceTarget(
      input.workspacePath,
      input.targetPath,
      {
        allowWorkspaceRoot: true,
      },
    )
    shell.showItemInFolder(targetPath)
  }

  /**
   * ADR 0082: one folder of the local disk for the workbench's folder tab, with size and date.
   * Access follows validatePath (projects, picker grants or machine browsing).
   */
  async browseDirectory(
    dirPath: string,
    options: { showHidden: boolean },
  ): Promise<FsBrowseDirectoryResult> {
    if (!isAbsolute(dirPath)) throw new Error('请提供本机绝对路径')
    const path = resolve(dirPath)
    const listed = await this.readDir(path, {
      showHiddenFiles: options.showHidden,
      folderTab: true,
    })
    const root = this.getActiveWorkspace()
    const roots = this.listRegisteredWorkspaces()
    const directory = await this.validatePath(path, 'workspace-browse', true)
    const truncated = listed.length > BROWSE_DIRECTORY_LIMIT
    const entries = await Promise.all(
      listed.slice(0, BROWSE_DIRECTORY_LIMIT).map(async (entry): Promise<FsDirEntry> => {
        const info = await stat(entry.path).catch(() => null)
        const actual = entry.symbolicLink?.target ?? join(directory, entry.name)
        const owner = registeredFileRoot(actual, roots)
        const inside =
          root &&
          info?.isFile() &&
          !entry.symbolicLink?.error &&
          isCurrentProjectFile(actual, root, owner)
        return {
          ...(inside ? { inCurrentProject: true } : {}),
          ...entry,
          size: info && entry.type === 'file' ? info.size : 0,
          modifiedAt: info ? info.mtimeMs : 0,
        }
      }),
    )
    const parent = dirname(path)
    return { path, parent: parent === path ? null : parent, home: homedir(), entries, truncated }
  }

  /** Shows a local path in Finder. It reveals, never reads, so Studio's own data may be shown. */
  async revealLocalPath(targetPath: string): Promise<void> {
    if (!isAbsolute(targetPath)) throw new Error('请提供本机绝对路径')
    let safe = resolve(targetPath)
    try {
      safe = await this.validatePath(safe)
    } catch (error) {
      if ((error as Error).message !== MACHINE_BROWSE_PROTECTED) throw error
    }
    shell.showItemInFolder(safe)
  }

  async openPath(targetPath: string): Promise<void> {
    const safe = await this.validatePath(targetPath)
    if (process.platform === 'darwin') {
      externalOpenQueue.recordSystemOpen(safe)
      externalOpenQueue.recordSystemOpen(await realpath(safe))
    }
    const error = await shell.openPath(safe)
    if (error) throw new Error(error)
  }

  /** 获取文件/目录元数据 */
  async stat(filePath: string): Promise<FileStat> {
    const safe = await this.validatePath(filePath)
    const s = await stat(safe)
    const parsed = parse(safe)

    return {
      name: parsed.base,
      path: safe,
      type: s.isDirectory() ? 'directory' : 'file',
      extension: s.isFile() ? extname(safe).toLowerCase() : undefined,
      size: s.size,
      modifiedAt: s.mtimeMs,
      createdAt: s.birthtimeMs,
    }
  }

  /** 安静检查路径是否为目录，用于最近项目恢复等探测场景 */
  async isDirectory(dirPath: string): Promise<boolean> {
    try {
      const safe = await this.validatePath(dirPath, 'workspace-browse')
      const s = await stat(safe)
      return s.isDirectory()
    } catch {
      return false
    }
  }

  /** 创建目录 */
  async mkdir(dirPath: string, recursive = true): Promise<void> {
    const safe = await this.validatePath(dirPath, 'write')
    await mkdir(safe, { recursive })
  }

  /** 重命名/移动文件 */
  async rename(oldPath: string, newPath: string): Promise<void> {
    const safeOld = await this.validateEntryPath(oldPath)
    const safeNew = await this.validateEntryPath(newPath)
    if (safeOld === safeNew) return
    const targetParent = await stat(dirname(safeNew))
    if (!targetParent.isDirectory()) throw new Error('ENOTDIR: 重命名目标不是文件夹')
    try {
      await lstat(safeNew)
      throw new Error('EEXIST: 目标文件夹中已存在同名文件或文件夹')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    await rename(safeOld, safeNew)
  }

  /** 移动文件/目录，不允许覆盖目标中的同名项。 */
  async move(oldPath: string, newPath: string): Promise<void> {
    const safeOld = await this.validateEntryPath(oldPath)
    const safeNew = await this.validateEntryPath(newPath)
    if (safeOld === safeNew) return

    const source = await lstat(safeOld)
    const targetParent = await stat(dirname(safeNew))
    if (!targetParent.isDirectory()) throw new Error('ENOTDIR: 移动目标不是文件夹')
    if (source.isDirectory()) {
      const nestedPath = relative(safeOld, safeNew)
      if (nestedPath && nestedPath !== '..' && !nestedPath.startsWith(`..${sep}`)) {
        throw new Error('EINVAL: 文件夹不能移动到自身或其子目录')
      }
    }

    try {
      await lstat(safeNew)
      throw new Error('EEXIST: 目标文件夹中已存在同名文件或文件夹')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    await rename(safeOld, safeNew)
  }

  assertPickedFiles(workspacePath: string, paths: string[]) {
    const rendererId = this.accessContexts.getStore()?.rendererId
    const grants = rendererId === undefined ? [] : this.getLivePickerCapabilities(rendererId)
    if (
      paths.some(
        (path) =>
          !isAbsolute(path) ||
          !grants.some(
            (grant) =>
              grant.kind === 'file-read' &&
              grant.workspacePath === workspacePath &&
              grant.path === resolve(path),
          ),
      )
    )
      throw Error('请通过系统文件选择器重新选择素材')
  }

  /** Redeem only this renderer's native file selections through the existing copy pipeline. */
  async importPickedFiles(workspacePath: string, directory: string, paths: string[]) {
    this.assertPickedFiles(workspacePath, paths)
    return this.pasteFiles(
      { targetWorkspacePath: workspacePath, targetDirectory: directory },
      { paths },
    )
  }

  async pasteFiles(
    input: ClipboardTarget,
    source: NonNullable<ClipboardSource>,
  ): Promise<ClipboardCopies> {
    const check = () => {
      this.accessContexts.getStore()?.assertCurrent?.()
      if (
        !this.accessContexts.getStore()?.rendererId ||
        this.getActiveWorkspace() !== input.targetWorkspacePath
      )
        throw Error('请先切换到目标文件所在的本地项目')
    }
    check()
    const target = await this.validateWorkspaceTarget(
      input.targetWorkspacePath,
      input.targetDirectory,
      { allowWorkspaceRoot: true, write: true },
    )
    if ('png' in source) {
      const name = '截图 ' + new Date().toISOString().replaceAll(':', '-').slice(0, 19) + '.png'
      const destinationPath = await this.writeClipboardCopy(
        target.targetPath,
        name,
        source.png,
        check,
      )
      return { copied: [{ sourcePath: '', destinationPath }], errors: [] }
    }
    const result: ClipboardCopies = { copied: [], errors: [] }
    for (const path of source.paths) {
      check()
      try {
        const info = await this.inspectLocalFile(path, 'attachment')
        if (info.size > MAX_PASTE_FILE_BYTES) throw Error('单个文件超过粘贴上限 256 MiB')
        check()
        result.copied.push(await this.copyValidatedEntry(info.path, target.targetPath, check))
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        const reason =
          code === 'ENOENT'
            ? '原件已移动或删除'
            : code === 'EACCES' || code === 'EPERM'
              ? '没有访问权限'
              : code
                ? '复制失败'
                : (error as Error).message
        result.errors.push(basename(path) + '：' + reason)
      }
    }
    return result
  }

  private async writeClipboardCopy(
    directory: string,
    name: string,
    bytes: Buffer,
    check: () => void,
  ): Promise<string> {
    // Another paste can win the same name after lookup. Only exclusive creation
    // decides ownership, including cleanup of an interrupted write.
    while (true) {
      const candidate = await uniqueCopyPath(directory, name, false)
      check()
      try {
        return await this.writeAuthorizedFile(candidate, bytes, {
          exclusive: true,
          createParents: false,
        })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
  }

  /** 复制到系统剪贴板前，确认条目仍在所属工作空间内。 */
  async resolveClipboardEntry(workspacePath: string, path: string): Promise<string> {
    const { targetPath } = await this.validateWorkspaceTarget(workspacePath, path, {
      allowWorkspaceRoot: true,
    })
    await lstat(targetPath)
    return targetPath
  }

  /** 复制文件或目录；目标同名时生成不覆盖的“副本”名称。 */
  async copyEntry(input: FsCopyEntryInput, checkFileCopy?: () => void): Promise<FsCopyEntryResult> {
    const sourceScope = await this.validateWorkspaceTarget(
      input.sourceWorkspacePath,
      input.sourcePath,
      {
        allowWorkspaceRoot: true,
      },
    )
    const targetScope = await this.validateWorkspaceTarget(
      input.targetWorkspacePath,
      input.targetDirectory,
      { allowWorkspaceRoot: true, write: true },
    )
    if (sourceScope.targetPath === sourceScope.workspacePath) {
      throw new Error('不能复制工作区根目录')
    }

    return this.copyValidatedEntry(sourceScope.targetPath, targetScope.targetPath, checkFileCopy)
  }

  private async copyValidatedEntry(
    sourcePath: string,
    targetDirectory: string,
    checkPaste?: () => void,
  ): Promise<FsCopyEntryResult> {
    const [sourceStat, targetStat] = await Promise.all([lstat(sourcePath), stat(targetDirectory)])
    if (checkPaste && !sourceStat.isFile()) throw Error('仅支持粘贴普通文件')
    if (!targetStat.isDirectory()) throw new Error('ENOTDIR: 粘贴目标不是文件夹')
    if (
      sourceStat.isDirectory() &&
      (targetDirectory === sourcePath || targetDirectory.startsWith(`${sourcePath}${sep}`))
    ) {
      throw new Error('EINVAL: 文件夹不能复制到自身或其子目录')
    }

    if (checkPaste) {
      checkPaste()
      // Finder imports only the selected bytes, never a linked .assets directory.
      const data = await this.readAuthorizedFile(sourcePath, MAX_PASTE_FILE_BYTES)
      const destinationPath = await this.writeClipboardCopy(
        targetDirectory,
        basename(sourcePath),
        data.buffer,
        checkPaste,
      )
      return { sourcePath, destinationPath }
    }
    const markdownDocument = sourceStat.isFile() && isMarkdownDocumentPath(sourcePath)
    const destinationPath = markdownDocument
      ? await uniqueMarkdownCopyPath(targetDirectory, basename(sourcePath))
      : await uniqueCopyPath(targetDirectory, basename(sourcePath), sourceStat.isDirectory())
    if (markdownDocument) {
      const source = await this.readTextDocument(sourcePath)
      await this.saveMarkdownDocumentAs({
        sourcePath,
        targetPath: destinationPath,
        content: source.content,
      })
      return {
        sourcePath,
        destinationPath,
      }
    }
    try {
      await cp(sourcePath, destinationPath, {
        recursive: sourceStat.isDirectory(),
        force: false,
        errorOnExist: true,
        preserveTimestamps: true,
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        await rm(destinationPath, { recursive: true, force: true }).catch(() => {})
      }
      throw error
    }
    return {
      sourcePath,
      destinationPath,
    }
  }

  /** 删除文件 */
  async delete(filePath: string): Promise<void> {
    const safe = await this.validateEntryPath(filePath)
    await unlink(safe)
  }

  /** 监听目录变更 */
  async watchDir(
    dirPath: string,
    onChange: (event: 'add' | 'change' | 'unlink', filePath: string) => void,
    onInvalidated?: () => void,
    /** Path relative to the watched directory. */
    ignore?: (relativePath: string) => boolean,
  ): Promise<{ stop: () => void }> {
    const safe = await this.validatePath(dirPath)
    const watcher = watch(safe, { recursive: true }, (event, filename) => {
      if (filename) {
        if (ignore?.(filename)) return
        onChange(event === 'rename' ? 'add' : 'change', join(safe, filename))
      } else onInvalidated?.()
    })
    if (onInvalidated) watcher.on('error', onInvalidated)
    return {
      stop: () => watcher.close(),
    }
  }
}

/** 目录条目 */
export interface DirEntry {
  name: string
  path: string
  type: 'directory' | 'file'
  extension?: string
  symbolicLink?: { target?: string; rawTarget?: string; error?: string }
}

/** 文件元数据 */
export interface FileStat {
  name: string
  path: string
  type: 'directory' | 'file'
  extension?: string
  size: number
  modifiedAt: number
  createdAt: number
}

async function canonicalizeExistingOrParent(targetPath: string): Promise<string> {
  try {
    return await realpath(targetPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  let existingParent = dirname(targetPath)
  while (true) {
    try {
      const canonicalParent = await realpath(existingParent)
      const suffix = relative(existingParent, targetPath)
      return resolve(canonicalParent, suffix)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const next = dirname(existingParent)
      if (next === existingParent) throw error
      existingParent = next
    }
  }
}

function isPathWithin(rootPath: string, candidatePath: string): boolean {
  const fromRoot = relative(resolve(rootPath), resolve(candidatePath))
  return fromRoot === '' || (!fromRoot.startsWith('..') && !isAbsolute(fromRoot))
}

async function uniqueExtractDir(parentDir: string, baseName: string): Promise<string> {
  const safeBaseName = baseName.trim() || 'archive'
  let candidate = join(parentDir, safeBaseName)
  let index = 1
  while (await pathExists(candidate)) {
    candidate = join(parentDir, `${safeBaseName}-${index}`)
    index += 1
  }
  return candidate
}

async function uniqueCopyPath(
  targetDirectory: string,
  sourceName: string,
  isDirectory: boolean,
): Promise<string> {
  const original = join(targetDirectory, sourceName)
  if (!(await entryExists(original))) return original

  const parsed = isDirectory ? { name: sourceName, ext: '' } : parse(sourceName)
  let index = 1
  while (true) {
    const suffix = index === 1 ? ' 副本' : ` 副本 ${index}`
    const candidate = join(targetDirectory, `${parsed.name}${suffix}${parsed.ext}`)
    if (!(await entryExists(candidate))) return candidate
    index += 1
  }
}

async function uniqueMarkdownCopyPath(
  targetDirectory: string,
  sourceName: string,
): Promise<string> {
  const parsed = parse(sourceName)
  let index = 0
  while (true) {
    const suffix = index === 0 ? '' : index === 1 ? ' 副本' : ` 副本 ${index}`
    const candidate = join(targetDirectory, `${parsed.name}${suffix}${parsed.ext}`)
    const assetDirectory = join(targetDirectory, markdownAssetDirectoryName(candidate))
    if (!(await entryExists(candidate)) && !(await entryExists(assetDirectory))) return candidate
    index += 1
  }
}

async function entryExists(filePath: string): Promise<boolean> {
  try {
    await lstat(filePath)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function readTextDocumentIfExists(filePath: string): Promise<FsTextDocumentSnapshot | null> {
  try {
    const [buffer, fileStat] = await Promise.all([readFile(filePath), stat(filePath)])
    return textDocumentSnapshot(filePath, buffer, fileStat.mtimeMs)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function assertNotAltiumText(filePath: string): void {
  if (isAltiumFileExtension(extname(filePath))) {
    throw new Error('ALTIUM_READ_ONLY: Altium 文件仅支持只读预览，不能通过文本编辑器读取或保存')
  }
}

function saveTargetQueueKey(diskPath: string): string {
  const normalized = resolve(diskPath).normalize('NFC')
  return process.platform === 'darwin' || process.platform === 'win32'
    ? normalized.toLowerCase()
    : normalized
}

function textDocumentSnapshot(
  filePath: string,
  buffer: Buffer,
  modifiedAt: number,
): FsTextDocumentSnapshot {
  if (isMarkdownDocumentPath(filePath) && !isUtf8(buffer)) {
    throw new Error('Markdown 文件包含无效的 UTF-8 字节，已保护原件。请转换编码后再打开。')
  }
  return {
    path: filePath,
    content: buffer.toString('utf-8'),
    size: buffer.byteLength,
    modifiedAt,
    hash: createHash('sha256').update(buffer).digest('hex'),
  }
}

interface MarkdownIllustrationInsertion {
  alt: string
  relativePath: string
  anchorText?: string
  placement: 'before' | 'after' | 'end'
}

function preflightMarkdownIllustrationAnchors(
  source: string,
  illustrations: Array<{
    anchorText?: string
    placement: 'before' | 'after' | 'end'
  }>,
): void {
  for (const illustration of illustrations) {
    if (illustration.placement === 'end') continue
    const anchor = illustration.anchorText?.trim()
    if (!anchor) throw new Error('插图位置缺少 anchorText')
    const first = source.indexOf(anchor)
    if (first < 0) throw new Error(`未找到插图锚点: ${anchor.slice(0, 80)}`)
    if (source.indexOf(anchor, first + anchor.length) >= 0) {
      throw new Error(`插图锚点不唯一，请提供更长的附近文本: ${anchor.slice(0, 80)}`)
    }
  }
}

function insertMarkdownIllustrations(
  source: string,
  illustrations: MarkdownIllustrationInsertion[],
): string {
  preflightMarkdownIllustrationAnchors(source, illustrations)
  const grouped = new Map<number, string[]>()
  for (const illustration of illustrations) {
    const offset =
      illustration.placement === 'end'
        ? source.length
        : resolveMarkdownIllustrationOffset(
            source,
            illustration.anchorText!.trim(),
            illustration.placement,
          )
    const alt = illustration.alt.replace(/\\/g, '\\\\').replace(/\]/g, '\\]')
    const markdown = `![${alt}](<${illustration.relativePath.replace(/>/g, '%3E')}>)`
    grouped.set(offset, [...(grouped.get(offset) ?? []), markdown])
  }

  let content = source
  for (const [offset, markdownItems] of [...grouped.entries()].sort(([a], [b]) => b - a)) {
    const before = content.slice(0, offset)
    const after = content.slice(offset)
    const prefix =
      before.length === 0
        ? ''
        : before.endsWith('\n\n')
          ? ''
          : before.endsWith('\n')
            ? '\n'
            : '\n\n'
    const suffix =
      after.length === 0
        ? '\n'
        : after.startsWith('\n\n')
          ? ''
          : after.startsWith('\n')
            ? '\n'
            : '\n\n'
    content = `${before}${prefix}${markdownItems.join('\n\n')}${suffix}${after}`
  }
  return content
}

function resolveMarkdownIllustrationOffset(
  source: string,
  anchor: string,
  placement: 'before' | 'after',
): number {
  const index = source.indexOf(anchor)
  return placement === 'before' ? index : index + anchor.length
}

function imageExtensionForMimeType(mimeType: string): string | null {
  switch (mimeType.toLowerCase()) {
    case 'image/png':
      return '.png'
    case 'image/jpeg':
      return '.jpg'
    case 'image/gif':
      return '.gif'
    case 'image/webp':
      return '.webp'
    case 'image/svg+xml':
      return '.svg'
    case 'image/bmp':
      return '.bmp'
    default:
      return null
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath)
    return true
  } catch {
    return false
  }
}

async function extractZipToDirectory(filePath: string, targetDir: string): Promise<number> {
  const zipFile = await openZip(filePath)
  return new Promise((resolveExtracted, rejectExtracted) => {
    let extracted = 0
    let settled = false

    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      zipFile.close()
      rejectExtracted(error)
    }

    const finish = (): void => {
      if (settled) return
      settled = true
      zipFile.close()
      resolveExtracted(extracted)
    }

    zipFile.on('entry', (entry: Entry) => {
      void extractZipEntry(zipFile, entry, targetDir)
        .then((didExtractFile) => {
          if (didExtractFile) extracted += 1
          zipFile.readEntry()
        })
        .catch(fail)
    })
    zipFile.on('end', finish)
    zipFile.on('error', fail)
    zipFile.readEntry()
  })
}

async function extractZipEntry(
  zipFile: ZipFile,
  entry: Entry,
  targetDir: string,
): Promise<boolean> {
  const outputPath = resolve(targetDir, entry.fileName)
  if (outputPath !== targetDir && !outputPath.startsWith(targetDir + sep)) {
    throw new Error(`zip 包含非法路径，已停止解压: ${entry.fileName}`)
  }

  if (entry.fileName.endsWith('/')) {
    await mkdir(outputPath, { recursive: true })
    return false
  }

  await mkdir(dirname(outputPath), { recursive: true })
  await pipeline(await openZipEntryStream(zipFile, entry), createWriteStream(outputPath))
  return true
}
