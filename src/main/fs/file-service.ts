import { assertAgentTarget } from '../agent-core/tools/space-source-protection'
import { resolveProjectedSymlinkTarget } from './projected-realpath'
import { machineEntryProtected, machineWriteProtected } from './machine-access'
import { deskContainsProtected, deskPathAccess } from '../owner/owner-desk-files'
import { readWorkspaceSettings } from '../workspace/workspace-settings-files'
import { PPTX_MAX_FILE_BYTES, presentationPreviewSchema } from '../../shared/ipc/fs-schema'
import {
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
import { tmpdir } from 'os'
import { pipeline } from 'stream/promises'
import { shell } from 'electron'
import { createHash, randomUUID } from 'crypto'
import yauzl, { type Entry, type ZipFile } from 'yauzl'
import { XMLParser } from 'fast-xml-parser'
import {
  imageMimeTypeForExtension,
  isAltiumFileExtension,
  isAppleIWorkFileExtension,
  isArchiveFileExtension,
  isBinaryFileExtension,
  isImageFileExtension,
  isMediaFileExtension,
  isNativeMediaPreviewFileExtension,
  isOfficeFileExtension,
  isVideoFileExtension,
  mediaMimeTypeForExtension,
} from '../../shared/file-types'
import type {
  FsDocumentAssetResult,
  FsBeginFileRelocationInput,
  FsCommitFileRelocationInput,
  FsFileRelocationJournalEntry,
  FsCopyEntryInput,
  FsCopyEntryResult,
  FsExtractZipResult,
  FsOfficePreviewBlock,
  FsRenderOptions,
  FsRenderResult,
  FsSaveTextDocumentResult,
  FsSearchWorkspaceInput,
  FsSearchWorkspaceResult,
  FsTextDocumentSnapshot,
} from '../../shared/ipc/fs'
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
import { ALTIUM_MAX_FILE_BYTES, type AltiumProjectPreview } from '../../shared/altium-preview'
import { renderAltiumPreview } from '../altium/altium-preview'
import { KicadCli } from '../kicad/kicad-cli'
import {
  isKicadFileExtension,
  KICAD_MAX_FILE_BYTES,
  type KicadExportResult,
  type KicadProjectPreview,
} from '../../shared/kicad-preview'
import { buildXlsxPreview, isXlsxPreviewEntry } from './xlsx-preview'

const MAX_INLINE_VIDEO_BYTES = 300 * 1024 * 1024
const MAX_OFFICE_PREVIEW_BLOCKS = 400
const MAX_OFFICE_TABLE_ROWS = 80
const MAX_PPTX_SLIDES = 120
const MAX_PPTX_LINES_PER_SLIDE = 80
const MAX_ZIP_TEXT_ENTRY_BYTES = 12 * 1024 * 1024
const OOXML_PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  removeNSPrefix: true,
  textNodeName: '#text',
  trimValues: false,
})

const FILE_PICKER_CAPABILITY_TTL_MS = 2 * 60 * 1000
const FILE_PICKER_CAPABILITY_MAX_USES = 32
const SEARCH_IGNORED_DIRECTORIES = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
])
const DEFAULT_SEARCH_RESULT_LIMIT = 200

export interface FileAccessContext {
  /** Internal, exact target for a compiled edit. Never populated by Agent tools or IPC. */
  spaceEdit?: { path: string; active: () => boolean }
  ownerDeskFiles?: import('../owner/owner-identity-context').OwnerDeskFiles
  rendererId?: number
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
  path: string
  kind: 'workspace' | 'file-read' | 'file-write'
  expiresAt: number
  remainingUses: number
}

type FileAccessIntent = 'read' | 'write' | 'workspace-browse'

class PreviewSizeLimitError extends Error {}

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
  private readonly getActiveWorkspace: () => string | null
  private readonly listRegisteredWorkspaces: () => string[]
  private readonly now: () => number
  private readonly relocationJournal: FileRelocationJournal | null
  private readonly linkedDirectories: LinkedDirectoryGrants
  private readonly pendingLinkApprovals = new Set<string>()
  private readonly textSaveQueues = new Map<string, Promise<void>>()
  private readonly kicad: KicadCli

  constructor(options: FileServiceOptions) {
    this.getActiveWorkspace = options.getActiveWorkspace
    this.listRegisteredWorkspaces = options.listRegisteredWorkspaces ?? (() => [])
    this.kicad = options.kicad ?? new KicadCli()
    this.now = options.now ?? Date.now
    this.linkedDirectories = new LinkedDirectoryGrants(options.linkedDirectoryGrantsPath)
    this.markdownDocuments = new MarkdownDocumentService((filePath) => this.validatePath(filePath))
    this.relocationJournal = options.relocationJournalPath
      ? new FileRelocationJournal(options.relocationJournalPath, this.now)
      : null
  }

  withAccess<T>(context: FileAccessContext, operation: () => T): T {
    return this.accessContexts.run(context, operation)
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
    const existing = this.getLivePickerCapabilities(rendererId)
    for (const selectedPath of paths) {
      const path = resolve(selectedPath)
      const previous = existing.find(
        (capability) => capability.path === path && capability.kind === kind,
      )
      if (previous) {
        previous.expiresAt = expiresAt
        previous.remainingUses = FILE_PICKER_CAPABILITY_MAX_USES
      } else {
        existing.push({
          path,
          kind,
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

  releaseRendererCapabilities(rendererId: number): void {
    this.pickerCapabilities.delete(rendererId)
    this.activatedWorkspacePaths.delete(rendererId)
  }

  /**
   * The project that contains `candidate`, as the workbench renderer knows it: a project in the
   * registry, or one this renderer activated or was handed by a main-process create/import flow
   * that has not reached the registry yet. Activation and file reads share this one rule (ADR 0052).
   */
  private findKnownWorkspaceRoot(rendererId: number, candidate: string): string | null {
    let found: string | null = null
    const roots = [
      ...this.listRegisteredWorkspaces().map((root) => resolve(root)),
      ...(this.activatedWorkspacePaths.get(rendererId) ?? []),
    ]
    for (const root of roots) {
      if (isPathWithin(root, candidate) && (!found || root.length > found.length)) found = root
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
    if (intent === 'write' && context?.spaceEdit) {
      const target = await resolveProjectedSymlinkTarget(resolved)
      if (target !== context.spaceEdit.path || target !== resolved || !context.spaceEdit.active())
        throw Error('空间源码路径或会话已变化')
    }
    if (intent === 'write' && (context?.trustedWorkspace || context?.ownerDeskFiles))
      await assertAgentTarget(resolved)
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
    if (!trustedRoot && !pickerCapability && !fullAccess) {
      throw new Error('OUTSIDE_WORKSPACE: 当前操作没有可信本地工作空间或文件选择器授权')
    }
    const canonical = context?.ownerDeskFiles
      ? await resolveProjectedSymlinkTarget(resolved)
      : await canonicalizeExistingOrParent(resolved)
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
      const allowed = (access: ReturnType<typeof deskPathAccess>) => {
        return intent === 'write' ? access === 'write' : access !== 'deny'
      }
      if (
        !allowed(deskPathAccess(desk, resolved, 'lexical', fullAccess)) ||
        !allowed(deskPathAccess(desk, canonical, 'physical', fullAccess))
      )
        throw Error('OUTSIDE_WORKSPACE: Bot 只能写本项目，只能读取自己的交办目录')
      return canonicalResult ? canonical : resolved
    }
    if (trustedRoot && !pickerCapability && !fullAccess) {
      const canonicalRoot = await realpath(trustedRoot)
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
    if (pickerCapability) pickerCapability.remainingUses -= 1
    return canonicalResult ? canonical : resolved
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
    options: { allowWorkspaceRoot: boolean; entryOnly?: boolean },
  ): Promise<{ workspacePath: string; targetPath: string }> {
    const safeWorkspacePath = await this.validatePath(workspacePath)
    const safeTargetPath = options.entryOnly
      ? await this.validateEntryPath(targetPath)
      : await this.validatePath(targetPath)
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
      (capability) => capability.expiresAt > this.now() && capability.remainingUses > 0,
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
        if (capability.kind === 'workspace') {
          return intent === 'workspace-browse' && isPathWithin(capability.path, targetPath)
        }
        if (capability.path !== targetPath) return false
        return capability.kind === 'file-write' || intent === 'read'
      }) ?? null
    )
  }

  private async readAuthorizedFile(
    filePath: string,
    maxBytes = Infinity,
  ): Promise<{
    path: string
    buffer: Buffer
    fileStat: Awaited<ReturnType<typeof stat>>
  }> {
    const safe = await this.validatePath(filePath, 'read')
    const before = await lstat(safe)
    if (!before.isFile()) throw new Error('文件不是普通文件')
    const handle = await open(
      safe,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    )
    try {
      const opened = await handle.stat()
      if (before.dev !== opened.dev || before.ino !== opened.ino) {
        throw new Error('OUTSIDE_WORKSPACE: 文件在安全检查后被替换')
      }
      const after = await stat(safe)
      if (after.dev !== opened.dev || after.ino !== opened.ino) {
        throw new Error('OUTSIDE_WORKSPACE: 文件路径在打开后发生变化')
      }
      await this.validatePath(safe, 'read')
      if (!opened.isFile()) throw new Error('文件不是普通文件')
      if (opened.size > maxBytes)
        throw new PreviewSizeLimitError(`文件超过预览大小限制（${maxBytes / 1024 / 1024} MB）`)
      let buffer: Buffer
      if (Number.isFinite(maxBytes)) {
        // Bound the read even if another process grows the file after stat().
        const data = Buffer.alloc(opened.size + 1)
        let offset = 0
        while (offset < data.length) {
          const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
          if (!bytesRead) break
          offset += bytesRead
        }
        buffer = data.subarray(0, offset)
      } else {
        buffer = await handle.readFile()
      }
      const [openedAfterRead, pathAfterRead] = await Promise.all([handle.stat(), stat(safe)])
      if (
        openedAfterRead.dev !== opened.dev ||
        openedAfterRead.ino !== opened.ino ||
        openedAfterRead.size !== opened.size ||
        openedAfterRead.mtimeMs !== opened.mtimeMs ||
        openedAfterRead.ctimeMs !== opened.ctimeMs ||
        pathAfterRead.dev !== opened.dev ||
        pathAfterRead.ino !== opened.ino ||
        pathAfterRead.size !== opened.size ||
        pathAfterRead.mtimeMs !== opened.mtimeMs ||
        pathAfterRead.ctimeMs !== opened.ctimeMs
      ) {
        throw new Error('SOURCE_CHANGED: 文件在读取期间发生变化')
      }
      await this.validatePath(safe, 'read')
      return { path: safe, buffer, fileStat: openedAfterRead }
    } finally {
      await handle.close()
    }
  }

  async readBoundedUtf8(filePath: string, maxBytes: number): Promise<string> {
    const { buffer } = await this.readAuthorizedFile(filePath, maxBytes)
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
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
    options: { exclusive?: boolean } = {},
  ): Promise<string> {
    const safe = await this.validatePath(filePath, 'write')
    // Pin the authorized parent before creating/truncating anything through a directory link.
    const diskPath = await this.authorizedWriteTarget(safe)
    await mkdir(dirname(diskPath), { recursive: true })
    await this.validatePath(safe, 'write')
    const parentBefore = await realpath(dirname(diskPath))
    const flags =
      fsConstants.O_WRONLY |
      fsConstants.O_CREAT |
      fsConstants.O_NOFOLLOW |
      (options.exclusive ? fsConstants.O_EXCL : fsConstants.O_TRUNC)
    const handle = await open(diskPath, flags, 0o600)
    const opened = await handle.stat()
    let published = false
    try {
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
      await handle.close()
      if (!published) {
        try {
          const current = await lstat(diskPath)
          if (current.dev === opened.dev && current.ino === opened.ino) await unlink(diskPath)
        } catch {
          // 只清理由本次独占创建且身份未变化的文件。
        }
      }
    }
  }

  private async authorizedWriteTarget(path: string): Promise<string> {
    const canonical = await this.validatePath(path, 'write', true)
    try {
      if ((await lstat(path)).isSymbolicLink()) {
        throw new Error('LINK_NOT_FILE: 不支持直接写入文件符号链接')
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    return canonical
  }

  /** 读取目录内容（options.showHiddenFiles 为真时不过滤 . 开头的隐藏文件） */
  async readDir(dirPath: string, options?: { showHiddenFiles?: boolean }): Promise<DirEntry[]> {
    const safe = await this.validatePath(dirPath, 'workspace-browse')
    const root = this.getCurrentAccessRoot()
    if (root && safe !== resolve(root)) await this.assertNoDirectoryCycle(root, safe)
    const directory = await this.validatePath(safe, 'workspace-browse', true)
    const entries = await readdir(directory, { withFileTypes: true })
    const desk = this.accessContexts.getStore()?.ownerDeskFiles

    return (
      await Promise.all(
        entries
          .filter(
            (e) =>
              !desk ||
              deskPathAccess(
                desk,
                join(directory, e.name),
                'physical',
                this.hasFullAgentAccess(),
              ) !== 'deny',
          )
          .filter((e) => options?.showHiddenFiles || !e.name.startsWith('.'))
          .map(async (e): Promise<DirEntry> => {
            const path = join(safe, e.name)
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
                  symbolicLink: { target, error: '暂不支持直接打开文件符号链接' },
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
                        : code === 'EACCES'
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
  async searchWorkspace(input: FsSearchWorkspaceInput): Promise<FsSearchWorkspaceResult> {
    const root = resolve(input.workspaceKey)
    const activeRoot = this.getCurrentAccessRoot()
    if (!activeRoot || resolve(activeRoot) !== root) {
      throw new Error('STALE_WORKSPACE: 搜索请求不属于当前工作空间')
    }
    const safeRoot = await this.validatePath(root)
    const canonicalRoot = await realpath(safeRoot)
    const query = input.query.trim().toLocaleLowerCase()
    const limit = input.maxResults ?? DEFAULT_SEARCH_RESULT_LIMIT
    const results: FsSearchWorkspaceResult['results'] = []
    let scannedEntries = 0
    let truncated = false
    const pending = [safeRoot]

    while (pending.length > 0) {
      const active = this.getCurrentAccessRoot()
      if (!active || resolve(active) !== root) {
        throw new Error('STALE_WORKSPACE: 搜索期间工作空间已切换')
      }
      const directory = pending.pop()!
      const canonicalDirectory = await realpath(directory)
      if (!isPathWithin(canonicalRoot, canonicalDirectory)) {
        throw new Error('OUTSIDE_WORKSPACE: 搜索目录逃逸工作空间')
      }
      const entries = await readdir(directory, { withFileTypes: true })
      for (const entry of entries) {
        scannedEntries += 1
        const entryPath = join(directory, entry.name)
        if (entry.isSymbolicLink()) continue
        const type = entry.isDirectory() ? ('directory' as const) : ('file' as const)
        if (entry.name.toLocaleLowerCase().includes(query)) {
          if (results.length >= limit) {
            truncated = true
            break
          }
          results.push({
            name: entry.name,
            path: entryPath,
            type,
            extension: entry.isFile() ? extname(entry.name).toLowerCase() : undefined,
          })
        }
        if (entry.isDirectory() && !SEARCH_IGNORED_DIRECTORIES.has(entry.name)) {
          pending.push(entryPath)
        }
      }
      if (truncated) break
    }

    return { ...input, query: input.query.trim(), results, truncated, scannedEntries }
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
      (deskPathAccess(desk, canonical, 'physical', this.hasFullAgentAccess()) !== 'write' ||
        deskContainsProtected(desk, canonical))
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

  /** Manufacturing files for a KiCad board, written to a new folder beside it. */
  async exportKicadManufacturing(pcbPath: string): Promise<KicadExportResult> {
    const safe = await this.validatePath(pcbPath, 'read')
    if (extname(safe).toLowerCase() !== '.kicad_pcb') {
      throw new Error('只有 KiCad 电路板文件（.kicad_pcb）可以导出生产文件')
    }
    await this.readAuthorizedFile(safe, KICAD_MAX_FILE_BYTES)
    await this.validatePath(dirname(safe), 'write')
    return this.kicad.exportManufacturing(safe)
  }

  async readTextDocument(filePath: string): Promise<FsTextDocumentSnapshot> {
    assertNotAltiumText(filePath)
    const { path: safe, buffer, fileStat } = await this.readAuthorizedFile(filePath)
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

    if (isKicadFileExtension(ext)) {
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

    if (isAltiumFileExtension(ext)) {
      const { buffer } = await this.readAuthorizedFile(safe, ALTIUM_MAX_FILE_BYTES)
      const result = await renderAltiumPreview({
        bytes: buffer,
        path: safe,
        fileName: parsed.base,
        options,
      })
      // Parsing can outlive a workspace switch. Recheck the original access context before returning.
      await this.validatePath(safe, 'read')
      if (result.kind !== 'project-references') return result
      const documents: AltiumProjectPreview['documents'] = []
      for (const name of result.references) {
        const normalized = name.replace(/\\/g, '/')
        if (
          !normalized ||
          normalized.includes('\0') ||
          isAbsolute(normalized) ||
          /^[a-z]:/i.test(normalized)
        ) {
          documents.push({
            name,
            status: 'unavailable',
            reason: '不自动打开绝对路径或无效工程引用',
          })
          continue
        }
        try {
          const target = await this.validatePath(resolve(dirname(safe), normalized), 'read')
          if (!(await stat(target)).isFile()) throw new Error('not a file')
          if (!['.schdoc', '.pcbdoc'].includes(extname(target).toLowerCase())) {
            documents.push({ name, status: 'unsupported', reason: '当前只预览原理图和 PCB 图纸' })
          } else {
            documents.push({ name, path: target, status: 'ready' })
          }
        } catch {
          documents.push({
            name,
            status: 'unavailable',
            reason: '文件缺失或不在当前工作区授权范围内',
          })
        }
      }
      return { kind: 'altium-project', fileName: parsed.base, path: safe, documents }
    }

    const mimeType = imageMimeTypeForExtension(ext)
    if (isImageFileExtension(ext) && mimeType) {
      const buffer = await readFile(safe)
      return {
        kind: 'image',
        content: buffer.toString('base64'),
        encoding: 'base64',
        mimeType,
        fileName: parsed.base,
        path: safe,
      }
    }

    if (ext === '.pdf') {
      const buffer = await readFile(safe)
      return {
        kind: 'pdf',
        // Send bytes as-is: base64 would block the main thread and inflate IPC by a third.
        content: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
        encoding: 'binary',
        mimeType: 'application/pdf',
        fileName: parsed.base,
        path: safe,
      }
    }

    if (isMediaFileExtension(ext)) {
      const playable = isNativeMediaPreviewFileExtension(ext)
      const mediaMimeType = mediaMimeTypeForExtension(ext)
      const fileStat = await stat(safe)
      const videoTooLarge = isVideoFileExtension(ext) && fileStat.size > MAX_INLINE_VIDEO_BYTES
      return {
        kind: 'media',
        mediaKind: isVideoFileExtension(ext) ? 'video' : 'audio',
        playable: playable && !videoTooLarge,
        ...(playable && !videoTooLarge
          ? {
              content: (await readFile(safe)).toString('base64'),
              encoding: 'base64' as const,
            }
          : {}),
        mimeType: mediaMimeType,
        fileName: parsed.base,
        path: safe,
        ...(playable && !videoTooLarge
          ? {}
          : {
              reason: videoTooLarge
                ? '视频超过 300MB，本地内嵌预览暂不加载。可用系统播放器打开，或后续改为流式预览。'
                : '该媒体格式未纳入本轮内嵌预览。可用系统播放器打开，或转码为 mp4/mov/webm/m4v 后预览。',
            }),
      }
    }

    if (ext === '.docx') {
      return renderDocxPreview(safe, parsed.base)
    }

    if (ext === '.pptx') {
      try {
        const { buffer } = await this.readAuthorizedFile(safe, PPTX_MAX_FILE_BYTES)
        return renderPptxPreview(safe, parsed.base, buffer)
      } catch (error) {
        if (!(error instanceof PreviewSizeLimitError)) throw error
        return unsupportedOfficePreview(
          safe,
          parsed.base,
          'PPTX 超过 32 MB 预览上限，请用系统应用打开。',
        )
      }
    }

    if (ext === '.xlsx' || ext === '.xlsm') {
      return renderXlsxPreview(safe, parsed.base)
    }

    if (isOfficeFileExtension(ext)) {
      return {
        kind: 'unsupported',
        reason:
          '该 Office/OpenDocument 文件暂不做内置预览。docx/pptx/xlsx 已支持只读内容预览，旧版 doc/xls/ppt 请另存为新格式或用系统应用打开。',
        fileName: parsed.base,
        path: safe,
      }
    }

    if (ext === '.zip') {
      return {
        kind: 'unsupported',
        reason: 'zip 文件不做内置预览。请在文件树中右键选择“解压到同名文件夹”。',
        fileName: parsed.base,
        path: safe,
      }
    }

    if (isAppleIWorkFileExtension(ext)) {
      return {
        kind: 'unsupported',
        reason:
          'Apple iWork 文件当前不内置解析器。请用系统应用打开，或导出为 docx/xlsx/pptx 后再预览。',
        fileName: parsed.base,
        path: safe,
      }
    }

    if (isArchiveFileExtension(ext)) {
      return {
        kind: 'unsupported',
        reason: '该压缩格式本轮不做内置预览。可用系统应用打开，或转换为 zip 后使用右键解压。',
        fileName: parsed.base,
        path: safe,
      }
    }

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

    const targetDir = await uniqueExtractDir(dirname(safe), basename(safe, extname(safe)))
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
  async saveTextDocument(input: {
    filePath: string
    content: string
    expectedHash?: string | null
    force?: boolean
  }): Promise<FsSaveTextDocumentResult> {
    assertNotAltiumText(input.filePath)
    const callerContext = this.accessContexts.getStore()
    const initialSafe = await this.validatePath(input.filePath, 'write')
    const initialDiskPath = await this.authorizedWriteTarget(initialSafe)
    const queueKey = saveTargetQueueKey(initialDiskPath)

    return this.enqueueTextSave(queueKey, callerContext, async () => {
      const safe = await this.validatePath(input.filePath, 'write')
      const diskPath = await this.authorizedWriteTarget(safe)
      if (saveTargetQueueKey(diskPath) !== queueKey) {
        throw new Error('LINK_CHANGED: 保存排队期间目标路径发生变化')
      }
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

      // Task files (ADR 0035) start with YAML properties; the Markdown asset pipeline would put
      // its metadata comment in front of them and create an asset manifest beside the task.
      const prepared =
        isMarkdownDocumentPath(safe) && !/\.(?:work|longterm)\.md$/i.test(safe)
          ? await this.markdownDocuments.prepareSave(safe, input.content)
          : null
      const content = prepared?.content ?? input.content
      const tempPath = join(dirname(diskPath), `.${basename(safe)}.${randomUUID()}.tmp`)
      try {
        await writeFile(tempPath, content, 'utf-8')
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
        if (!input.force && input.expectedHash === null) {
          const published = await publishNewFile(tempPath, diskPath)
          await unlink(tempPath).catch(() => {})
          if (!published) {
            return { status: 'conflict', current: await readTextDocumentIfExists(safe) }
          }
        } else {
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
        if (deskContainsProtected(desk, canonical))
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

  async saveMarkdownDocumentAs(input: {
    sourcePath?: string
    targetPath: string
    content: string
  }) {
    const sourcePath = input.sourcePath ? await this.validatePath(input.sourcePath) : undefined
    const targetPath = await this.validatePath(input.targetPath, 'write')
    if (!isMarkdownDocumentPath(targetPath)) throw new Error('目标必须是 Markdown 文件')
    return this.markdownDocuments.saveAs({
      sourcePath,
      targetPath,
      content: input.content,
      save: async (filePath, content) => {
        const result = await this.saveTextDocument({ filePath, content, force: true })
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
    return this.markdownDocuments.relocate({
      batch,
      sourcePath,
      targetPath,
      save: async (filePath, content) => {
        const result = await this.saveTextDocument({ filePath, content, force: true })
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
    const saved = await this.saveTextDocument({
      filePath: documentPath,
      content: current.content,
      expectedHash: current.hash,
      force: true,
    })
    if (saved.status !== 'saved') throw new Error('导出前保存 Markdown 资源组失败')
    return this.markdownDocuments.exportZip(documentPath, targetPath)
  }

  async trashMarkdownDocument(input: {
    workspacePath: string
    documentPath: string
    includeAssets: boolean
  }) {
    const { targetPath: documentPath } = await this.validateWorkspaceTarget(
      input.workspacePath,
      input.documentPath,
      { allowWorkspaceRoot: false },
    )
    if (!isMarkdownDocumentPath(documentPath)) throw new Error('仅支持删除 Markdown 文档资源组')
    const resourceDirectories = input.includeAssets
      ? await this.markdownDocuments.existingResourceDirectories(documentPath)
      : []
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

  async trashPath(input: { workspacePath: string; targetPath: string }) {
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

  async openPath(targetPath: string): Promise<void> {
    const safe = await this.validatePath(targetPath)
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
  async mkdir(dirPath: string): Promise<void> {
    const safe = await this.validatePath(dirPath, 'write')
    await mkdir(safe, { recursive: true })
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

  /** 复制文件或目录；目标同名时生成不覆盖的“副本”名称。 */
  async copyEntry(input: FsCopyEntryInput): Promise<FsCopyEntryResult> {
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
      { allowWorkspaceRoot: true },
    )
    if (sourceScope.targetPath === sourceScope.workspacePath) {
      throw new Error('不能复制工作区根目录')
    }

    const [sourceStat, targetStat] = await Promise.all([
      lstat(sourceScope.targetPath),
      stat(targetScope.targetPath),
    ])
    if (!targetStat.isDirectory()) throw new Error('ENOTDIR: 粘贴目标不是文件夹')
    if (
      sourceStat.isDirectory() &&
      (targetScope.targetPath === sourceScope.targetPath ||
        targetScope.targetPath.startsWith(`${sourceScope.targetPath}${sep}`))
    ) {
      throw new Error('EINVAL: 文件夹不能复制到自身或其子目录')
    }

    const markdownDocument = sourceStat.isFile() && isMarkdownDocumentPath(sourceScope.targetPath)
    const destinationPath = markdownDocument
      ? await uniqueMarkdownCopyPath(targetScope.targetPath, basename(sourceScope.targetPath))
      : await uniqueCopyPath(
          targetScope.targetPath,
          basename(sourceScope.targetPath),
          sourceStat.isDirectory(),
        )
    if (markdownDocument) {
      const source = await this.readTextDocument(sourceScope.targetPath)
      await this.saveMarkdownDocumentAs({
        sourcePath: sourceScope.targetPath,
        targetPath: destinationPath,
        content: source.content,
      })
      return {
        sourcePath: sourceScope.targetPath,
        destinationPath,
      }
    }
    try {
      await cp(sourceScope.targetPath, destinationPath, {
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
      sourcePath: sourceScope.targetPath,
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
  ): Promise<{ stop: () => void }> {
    const safe = await this.validatePath(dirPath)
    const watcher = watch(safe, { recursive: true }, (event, filename) => {
      if (filename) {
        onChange(event === 'rename' ? 'add' : 'change', join(safe, filename))
      }
    })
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

function openZipEntryStream(zipFile: ZipFile, entry: Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolveStream, rejectStream) => {
    zipFile.openReadStream(entry, (error, stream) => {
      if (error || !stream) {
        rejectStream(error ?? new Error(`无法读取 ${entry.fileName}`))
        return
      }
      resolveStream(stream)
    })
  })
}

function openZip(filePath: string | Buffer): Promise<ZipFile> {
  return new Promise((resolveZip, rejectZip) => {
    const onOpen = (error: Error | null, zipFile?: ZipFile): void => {
      if (error) {
        rejectZip(error)
        return
      }
      if (!zipFile) {
        rejectZip(new Error('无法打开 zip 压缩包'))
        return
      }
      resolveZip(zipFile)
    }
    if (typeof filePath === 'string') yauzl.open(filePath, { lazyEntries: true }, onOpen)
    else yauzl.fromBuffer(filePath, { lazyEntries: true }, onOpen)
  })
}

async function renderDocxPreview(filePath: string, fileName: string): Promise<FsRenderResult> {
  const entries = await readZipTextEntries(
    filePath,
    (entryName) => entryName === 'word/document.xml',
  )
  const documentXml = entries.get('word/document.xml')
  if (!documentXml) {
    return unsupportedOfficePreview(
      filePath,
      fileName,
      'docx 文件缺少 word/document.xml，无法生成预览。',
    )
  }

  try {
    const parsed = OOXML_PARSER.parse(documentXml)
    const body = parsed?.document?.body
    const children = objectChildren(body).filter(
      (child) => child.key === 'p' || child.key === 'tbl',
    )
    const blocks: FsOfficePreviewBlock[] = []
    let truncated = false

    for (const child of children) {
      if (blocks.length >= MAX_OFFICE_PREVIEW_BLOCKS) {
        truncated = true
        break
      }

      if (child.key === 'p') {
        const block = docxParagraphToBlock(child.value)
        if (block) blocks.push(block)
        continue
      }

      if (child.key === 'tbl') {
        const table = docxTableToBlock(child.value)
        if (table) blocks.push(table)
      }
    }

    return {
      kind: 'office-preview',
      officeKind: 'word',
      blocks,
      truncated,
      warning: '这是 docx 只读内容预览，不代表最终 S 级所见即所得保真效果。',
      fileName,
      path: filePath,
    }
  } catch (error) {
    return unsupportedOfficePreview(
      filePath,
      fileName,
      `docx XML 解析失败: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

async function renderPptxPreview(
  filePath: string,
  fileName: string,
  buffer: Buffer,
): Promise<FsRenderResult> {
  const result = {
    kind: 'presentation' as const,
    digest: createHash('sha256').update(buffer).digest('hex'),
    path: filePath,
    fileName,
    size: buffer.length,
    bytes: new Uint8Array(buffer),
  }
  let slideEntries: Map<string, string>
  try {
    slideEntries = await readZipTextEntries(
      buffer,
      (name) => /^ppt\/slides\/slide\d+\.xml$/.test(name),
      MAX_PPTX_SLIDES,
    )
  } catch {
    return presentationPreviewSchema.parse({
      ...result,
      blocks: [],
      truncated: false,
      warning: '无法抽取幻灯片文字。',
    })
  }
  const blocks: Extract<FsOfficePreviewBlock, { type: 'slide' }>[] = []
  let truncated = false
  const sortedSlides = [...slideEntries.entries()].sort(
    ([a], [b]) => slideIndexFromEntry(a) - slideIndexFromEntry(b),
  )

  for (const [entryName, xml] of sortedSlides) {
    if (blocks.length >= MAX_OFFICE_PREVIEW_BLOCKS) {
      truncated = true
      break
    }

    try {
      const parsed = OOXML_PARSER.parse(xml)
      const extracted = extractPptxTextLines(parsed)
      if (extracted.length > MAX_PPTX_LINES_PER_SLIDE) truncated = true
      const lines = extracted.slice(0, MAX_PPTX_LINES_PER_SLIDE)
      if (lines.length === 0) continue
      const title = lines[0] ?? `幻灯片 ${slideIndexFromEntry(entryName)}`
      blocks.push({
        type: 'slide',
        index: slideIndexFromEntry(entryName),
        title,
        lines: lines.slice(1),
      })
    } catch {
      blocks.push({
        type: 'slide',
        index: slideIndexFromEntry(entryName),
        title: `幻灯片 ${slideIndexFromEntry(entryName)}`,
        lines: ['该页 XML 解析失败，已跳过内容抽取。'],
      })
    }
  }

  return presentationPreviewSchema.parse({
    ...result,
    blocks,
    truncated: truncated || slideEntries.size >= MAX_PPTX_SLIDES,
  })
}

async function renderXlsxPreview(filePath: string, fileName: string): Promise<FsRenderResult> {
  const oversized = new Set<string>()
  let entries: Map<string, string>
  try {
    entries = await readZipTextEntries(
      filePath,
      isXlsxPreviewEntry,
      Number.POSITIVE_INFINITY,
      oversized,
    )
  } catch (error) {
    return unsupportedOfficePreview(
      filePath,
      fileName,
      `xlsx 文件无法读取: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  const preview = buildXlsxPreview(entries, oversized)
  if (preview.error) return unsupportedOfficePreview(filePath, fileName, preview.error)

  return {
    kind: 'spreadsheet-preview',
    sheets: preview.sheets,
    sheetsTruncated: preview.sheetsTruncated,
    warning: '只读数据视图：显示单元格的值和公式缓存结果，不还原字体、颜色、图表与条件格式。',
    fileName,
    path: filePath,
  }
}

function unsupportedOfficePreview(
  filePath: string,
  fileName: string,
  reason: string,
): FsRenderResult {
  return {
    kind: 'unsupported',
    reason,
    fileName,
    path: filePath,
  }
}

function docxParagraphToBlock(paragraph: unknown): FsOfficePreviewBlock | null {
  const text = normalizePreviewText(collectText(paragraph))
  if (!text) return null

  const paragraphRecord = firstRecord(paragraph)
  const pPr = childRecord(paragraphRecord, 'pPr')
  const pStyle = childRecord(pPr, 'pStyle')
  const style = stringValue(pStyle?.val)
  const headingMatch = /^Heading([1-6])$/i.exec(style)
  if (headingMatch) {
    return {
      type: 'heading',
      level: Number(headingMatch[1]),
      text,
    }
  }

  if (hasNode(pPr, 'numPr') || /ListParagraph/i.test(style)) {
    return {
      type: 'list-item',
      text,
    }
  }

  return {
    type: 'paragraph',
    text,
  }
}

function docxTableToBlock(table: unknown): FsOfficePreviewBlock | null {
  const tableRecord = firstRecord(table)
  const rows = asArray(tableRecord?.tr)
    .slice(0, MAX_OFFICE_TABLE_ROWS)
    .map((row) =>
      asArray(firstRecord(row)?.tc)
        .map((cell) => normalizePreviewText(collectText(cell)))
        .filter((text) => text.length > 0),
    )
    .filter((row) => row.length > 0)

  if (rows.length === 0) return null
  return { type: 'table', rows }
}

function extractPptxTextLines(parsed: unknown): string[] {
  const txBodies = collectNodesByKey(parsed, 'txBody')
  const lines: string[] = []

  for (const txBody of txBodies) {
    for (const paragraph of asArray(firstRecord(txBody)?.p)) {
      const text = normalizePreviewText(collectText(paragraph))
      if (text) lines.push(text)
    }
  }

  return lines
}

async function readZipTextEntries(
  filePath: string | Buffer,
  shouldRead: (entryName: string) => boolean,
  maxEntries = Number.POSITIVE_INFINITY,
  oversizedEntries?: Set<string>,
): Promise<Map<string, string>> {
  const zipFile = await openZip(filePath)
  return new Promise((resolveEntries, rejectEntries) => {
    const results = new Map<string, string>()
    let settled = false

    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      zipFile.close()
      rejectEntries(error)
    }

    const finish = (): void => {
      if (settled) return
      settled = true
      zipFile.close()
      resolveEntries(results)
    }

    let remainingBytes = typeof filePath === 'string' ? Infinity : MAX_ZIP_TEXT_ENTRY_BYTES
    zipFile.on('entry', (entry: Entry) => {
      if (!shouldRead(entry.fileName) || results.size >= maxEntries) {
        zipFile.readEntry()
        return
      }

      void openZipEntryStream(zipFile, entry)
        .then((stream) =>
          readStreamToBuffer(stream, Math.min(remainingBytes, MAX_ZIP_TEXT_ENTRY_BYTES)),
        )
        .then((buffer) => {
          remainingBytes -= buffer.byteLength
          results.set(entry.fileName, buffer.toString('utf-8'))
          zipFile.readEntry()
        })
        .catch((error: unknown) => {
          if (oversizedEntries && error instanceof ZipEntryTooLargeError) {
            oversizedEntries.add(entry.fileName)
            zipFile.readEntry()
            return
          }
          fail(error instanceof Error ? error : new Error(String(error)))
        })
    })
    zipFile.on('end', finish)
    zipFile.on('error', fail)
    zipFile.readEntry()
  })
}

class ZipEntryTooLargeError extends Error {}

function readStreamToBuffer(stream: NodeJS.ReadableStream, maxBytes: number): Promise<Buffer> {
  return new Promise((resolveBuffer, rejectBuffer) => {
    const chunks: Buffer[] = []
    let size = 0

    stream.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > maxBytes) {
        const destroyable = stream as NodeJS.ReadableStream & { destroy?: (error?: Error) => void }
        destroyable.destroy?.(
          new ZipEntryTooLargeError(`zip entry 超过预览大小限制: ${maxBytes} bytes`),
        )
        return
      }
      chunks.push(buffer)
    })
    stream.on('end', () => resolveBuffer(Buffer.concat(chunks)))
    stream.on('error', rejectBuffer)
  })
}

function objectChildren(value: unknown): Array<{ key: string; value: unknown }> {
  if (!isRecord(value)) return []
  const children: Array<{ key: string; value: unknown }> = []
  for (const [key, child] of Object.entries(value)) {
    for (const item of asArray(child)) {
      children.push({ key, value: item })
    }
  }
  return children
}

function collectText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return ''
  if (Array.isArray(value)) return value.map(collectText).join('')
  if (!isRecord(value)) return ''

  const pieces: string[] = []
  if (value.t !== undefined) pieces.push(collectTextValue(value.t))
  if (value.tab !== undefined) pieces.push('\t')
  if (value.br !== undefined || value.cr !== undefined) pieces.push('\n')

  for (const [key, child] of Object.entries(value)) {
    if (key === 't' || key === 'tab' || key === 'br' || key === 'cr') continue
    pieces.push(collectText(child))
  }

  return pieces.join('')
}

function collectTextValue(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(collectTextValue).join('')
  if (!isRecord(value)) return ''
  const directText = value['#text']
  if (typeof directText === 'string' || typeof directText === 'number') return String(directText)
  return Object.values(value).map(collectTextValue).join('')
}

function collectNodesByKey(value: unknown, targetKey: string): unknown[] {
  if (Array.isArray(value)) return value.flatMap((item) => collectNodesByKey(item, targetKey))
  if (!isRecord(value)) return []

  const nodes: unknown[] = []
  for (const [key, child] of Object.entries(value)) {
    if (key === targetKey) nodes.push(...asArray(child))
    nodes.push(...collectNodesByKey(child, targetKey))
  }
  return nodes
}

function normalizePreviewText(text: string): string {
  return text
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

function slideIndexFromEntry(entryName: string): number {
  const match = /slide(\d+)\.xml$/.exec(entryName)
  return match ? Number(match[1]) : 0
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

function hasNode(value: unknown, key: string): boolean {
  return isRecord(value) && value[key] !== undefined
}

function stringValue(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

function firstRecord(value: unknown): Record<string, unknown> | null {
  const first = asArray(value)[0]
  return isRecord(first) ? first : null
}

function childRecord(
  parent: Record<string, unknown> | null,
  key: string,
): Record<string, unknown> | null {
  if (!parent) return null
  return firstRecord(parent[key])
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
