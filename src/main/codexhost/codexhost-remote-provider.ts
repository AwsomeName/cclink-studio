import { readHostGit, gitFailure } from './codexhost-git'
import { FirstClone, type CloneExecutor } from './codexhost-first-clone'
import type { RemoteGitRequest, RemoteGitResult } from '../../shared/git'
import { detectImagePreview } from '../fs/image-preview'
import { renderSharedPreview, unsupportedPreview } from '../fs/preview-results'
import { resolveRemoteWorkspaceFilePath } from '../../shared/remote-file-path'
import { inlineGltfAssets } from '../remote/gltf-assets'
import type { RemoteFilePreview } from '../../shared/remote-protocol'
import { CodexHostFolderBrowser, FolderError, folderError } from './codexhost-folder-browser'
import { CodexHostMedia, PREVIEW_CHUNK } from './codexhost-media'
import { fileFormat } from '../../shared/file-types'
import type { AltiumRenderOptions } from '../../shared/altium-preview'
import { gerberPreview } from '../remote/text-preview'
import { realpath, stat as fsStat, writeFile, rename, rm } from 'node:fs/promises'
import { posix, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { parseCodexHostOrigin } from './codexhost-origin'
import type {
  CodexHostAttachedFile,
  CodexHostDirectory,
  CodexHostPrepareOpenResult,
  CodexHostSearch,
} from '../../shared/codexhost-workspace'
import type { CclinkTreeNode } from '../../shared/cclink'
import { REMOTE_ERROR_CODE, type RemoteError } from '../../shared/remote-error'
import type {
  RemoteCapabilitySet,
  RemoteDiagnosticReport,
  RemoteFileMutationResult,
  RemoteFileReadRequest,
  RemoteFileReadResult,
  RemoteFileTreeRequest,
  RemoteFileTreeResult,
  RemoteProvider,
  RemoteStatus,
} from '../../shared/remote-protocol'
import {
  isCodexHostAttachmentPath,
  type CodexHostMachine,
  type CodexHostProjectList,
} from '../../shared/codexhost-workspace'
import type { CodexHostLinkState } from '../../shared/codexhost-session'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import {
  CodexHostClient,
  verifyCodexHostRpc,
  OfficePreviewError,
  CodexHostError,
  type CodexHostManifestDetails,
  type CodexHostWorkspaceFileResult,
  record,
} from './codexhost-client'
import type { CodexHostConnection, CodexHostConnectionSummary } from './codexhost-connection-store'
import {
  childPath,
  isInsideRealRoot,
  normalizeRoot,
  realRootFrom,
  relativeInsideRoot,
} from './codexhost-path-fence'

/**
 * RemoteProvider for `transport: 'codexhost'` (ADR 0045).
 *
 * Owns the file scope of each CodexHost workspace and the path fence. Files are read-only: the
 * Host has no write API. Tokens and scope Thread ids never leave this module.
 */

export const CODEXHOST_REMOTE_CAPABILITIES: RemoteCapabilitySet = {
  file: {
    preview: true,
    download: true,
    search: true,
    tree: true,
    read: true,
    write: false,
    create: false,
    rename: false,
    delete: false,
  },
  shell: { pty: false },
  agent: { session: true, stream: true },
}

const NO_CAPABILITIES: RemoteCapabilitySet = {
  file: { tree: false, read: false, write: false, create: false, rename: false, delete: false },
  shell: { pty: false },
  agent: { session: false, stream: false },
}

/** Maximum UTF-8 prefix transferred to the read-only viewer. */
export const CODEXHOST_MAX_TEXT_BYTES = 2 * 1024 * 1024
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024
const MAX_TREE_ENTRIES = 2000
const MANIFEST_TTL_MS = 10_000
const MAX_BORROWED_THREADS = 3
const CONTROL_CHAR = /[\u0000-\u001f\u007f]/u

export interface CodexHostConnections {
  list(): CodexHostConnectionSummary[]
  get(id: string): CodexHostConnection | null
}

export interface CodexHostRemoteProviderOptions {
  firstClone?: CloneExecutor
  connections: CodexHostConnections
  checkAccess?: (machineId: string) => void
  verifyProjects?: (connection: CodexHostConnection) => Promise<void>
  createClient?: (connection: CodexHostConnection) => CodexHostClient
  /** Most recently active Studio session Thread of a workspace (ADR 0045 §4, first choice). */
  studioScopeThread?: (ref: RemoteWorkspaceRef) => string | undefined
  /** Local CAD conversion of a remote STEP's bytes to STL; absent when CAD is not loaded. */
  convertStep?: (
    bytes: Buffer,
    fileName: string,
    identity: { project: string; path: string; verify: () => Promise<void> },
  ) => Promise<CodexHostStepConversion>
  now?: () => number
}

export type CodexHostStepConversion =
  | { ok: true; stl: Buffer; cached: boolean }
  | { ok: false; message: string }

type ScopeSource = 'studio' | 'borrowed' | 'scope-thread'

interface WorkspaceScope {
  threadId: string
  source: ScopeSource
  root: string
  realRoot: string
  /**
   * `realRoot` came from a resolved file. An empty root cannot show its real path (macOS `/tmp`
   * is `/private/tmp`), so it is assumed to be `root` until a file appears (§5).
   */
  realRootVerified: boolean
}

class ProviderFailure extends Error {
  constructor(readonly remoteError: RemoteError) {
    super(remoteError.message)
  }
}

export class CodexHostRemoteProvider implements RemoteProvider {
  readonly firstClone = new FirstClone({
    executor: () => this.options.firstClone,
    connection: (id) => this.connection(id),
    prepare: (id, path) => this.prepareClone(id, path),
    status: (ref, signal) => this.readGit({ ref, action: 'status' }, signal),
  })
  readonly media = new CodexHostMedia()
  readonly treeLimit = MAX_TREE_ENTRIES
  readonly transport = 'codexhost' as const
  private readonly browsers = new Map<number, CodexHostFolderBrowser>()
  private readonly scopes = new Map<string, Promise<WorkspaceScope>>()
  private readonly manifests = new Map<string, { at: number; value: CodexHostManifestDetails }>()
  private readonly createClient: (connection: CodexHostConnection) => CodexHostClient
  private readonly now: () => number

  constructor(private readonly options: CodexHostRemoteProviderOptions) {
    this.createClient = options.createClient ?? ((connection) => new CodexHostClient(connection))
    this.now = options.now ?? Date.now
  }

  listMachines(): CodexHostMachine[] {
    return this.options.connections.list().map((connection) => ({
      id: connection.id,
      name: connection.name,
      originKind: connection.originKind,
    }))
  }

  diagnosticLines(
    linkFor: (id: string) => {
      state: CodexHostLinkState
      epoch?: string
      retries: number
      lastDisconnect?: string
      lastSend?: string
      resets?: number
      lagResets?: number
      sessions?: Record<'rows' | 'more' | 'pinned' | 'pinnedMissing' | 'restarts', number>
    },
  ) {
    return this.options.connections.list().map(({ id }, index) => {
      const manifest = this.manifests.get(id)?.value
      const link = linkFor(id)
      const epoch = link.epoch ?? manifest?.epoch ?? ''
      const version = manifest?.version ?? ''
      const safeEpoch = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(epoch) ? epoch : '?'
      const safeVersion = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version) ? version : '?'
      return [
        `CodexHost #${index + 1}`,
        `state=${link.state}`,
        `version=${safeVersion}`,
        `epoch=${safeEpoch}`,
        `workspaceFiles=${manifest?.workspaceFiles ?? '?'}`,
        `officePreview=${manifest?.officePreview ?? '?'}`,
        `reconnectAttempts=${link.retries}`,
        `resets=${link.resets ?? 0}`,
        `lagResets=${link.lagResets ?? 0}`,
        ...(link.sessions
          ? [
              `sessionList=${link.sessions.rows}`,
              `olderPages=${link.sessions.more}`,
              `listRestarts=${link.sessions.restarts}`,
              `pinned=${link.sessions.pinned}`,
              `pinnedMissing=${link.sessions.pinnedMissing}`,
            ]
          : []),
        `disconnect=${link.lastDisconnect ?? '-'}`,
        `send=${link.lastSend ?? '-'}`,
      ].join(' · ')
    })
  }

  private async onlineManifest(
    connection: CodexHostConnection,
    fresh: boolean,
    check?: () => void,
  ) {
    const manifest = await this.manifest(connection, fresh)
    check?.()
    if (!connection.studioPeer) {
      if (this.options.verifyProjects) await this.options.verifyProjects(connection)
      else await verifyCodexHostRpc(this.createClient(connection))
    }
    this.checkCurrent(connection)
    return manifest
  }

  async listProjects(machineId: string, check?: () => void): Promise<CodexHostProjectList> {
    const connection = this.connection(machineId)
    const manifest = await this.onlineManifest(connection, true, check)
    return {
      machineId,
      machineName: connection.name,
      hostname: manifest.hostname,
      version: manifest.version,
      ...(manifest.homeDir ? { homeDir: manifest.homeDir } : {}),
      ...(connection.studioPeer ? { sharedFolder: true } : {}),
      ...(this.options.firstClone?.supports(connection) &&
      !connection.studioPeer &&
      manifest.workspaceFiles
        ? { firstClone: true }
        : {}),
      filesAvailable: manifest.workspaceFiles,
      projects: manifest.projects.map((project) => ({
        name: project.name,
        path: project.path,
        threadCount: project.threadIds.length,
      })),
    }
  }

  /**
   * Verifies a candidate workspace folder before Studio commits it to the project strip or recent
   * list, delegating scope resolution and caching to `this.scoped`.
   */
  async prepareOpen(
    machineId: string,
    requestedPath: string,
    owner?: number,
    resolveOnly = false,
    check?: () => void,
  ): Promise<CodexHostPrepareOpenResult> {
    const connection = this.options.connections.get(machineId)
    if (!connection) {
      return {
        ok: false,
        code: 'NOT_CONFIGURED',
        message: '这台电脑的连接已移除，请到「设置 → CodexHost」重新添加',
      }
    }
    const cleanName = stripLocalSuffix(connection.name)
    const raw = requestedPath.trim()
    const isTilde = raw === '~' || raw.startsWith('~/')
    if (!raw || (!raw.startsWith('/') && !isTilde)) {
      return {
        ok: false,
        code: 'INVALID_PATH',
        message: '请输入完整的文件夹路径（需以 / 或 ~/ 开头，目前仅支持 macOS 与 Linux 电脑）',
      }
    }
    if (raw.includes('\\') || CONTROL_CHAR.test(raw) || raw.split('/').includes('..')) {
      return {
        ok: false,
        code: 'INVALID_PATH',
        message: '路径格式无效（不能包含 ..、反斜杠或控制字符）',
      }
    }

    let manifest: CodexHostManifestDetails
    try {
      manifest = await this.manifest(connection, false)
    } catch (error) {
      return mapPrepareConnectionError(error, cleanName)
    }

    let expanded = raw
    if (isTilde) {
      const home = manifest.homeDir ? normalizeRoot(manifest.homeDir) : null
      if (!home) {
        return {
          ok: false,
          code: 'INVALID_PATH',
          message: '无法确定这台电脑的主目录（~），请输入以 / 开头的完整路径',
        }
      }
      expanded = raw === '~' ? home : `${home === '/' ? '' : home}/${raw.slice(2)}`
    }

    const fenced = relativeInsideRoot('/', expanded)
    const root = normalizeRoot(expanded)
    if (!fenced.ok || !root) {
      return {
        ok: false,
        code: 'INVALID_PATH',
        message: '请输入有效的完整文件夹路径',
      }
    }

    if (parseCodexHostOrigin(connection.origin).kind === 'loopback') {
      const localStat = await fsStat(root).catch(() => null)
      if (localStat && !localStat.isDirectory()) {
        return notADirectoryResult(root)
      }
    }

    if (!manifest.workspaceFiles) {
      return {
        ok: false,
        code: 'FILES_SERVICE_UNAVAILABLE',
        message: '这台电脑暂未开启文件预览服务，暂时无法确认文件夹内容。',
      }
    }

    // A permission preview may resolve ~, but must not create a workspace scope thread.
    if (resolveOnly)
      return { ok: true, path: root, machineName: connection.name, filesAvailable: true }
    const ref: RemoteWorkspaceRef = {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: machineId,
      workspaceId: root,
      path: root,
    }

    try {
      const home = manifest.homeDir && normalizeRoot(manifest.homeDir)
      if (
        home &&
        home !== '/' &&
        parseCodexHostOrigin(connection.origin).kind !== 'loopback' &&
        relativeInsideRoot(home, root).ok
      ) {
        check?.()
        await this.browser(connection, home, owner).verify(root, check)
      }
      // Opening again is an explicit re-check. Never reuse an earlier successful list as proof.
      const key = scopeKey(ref)
      const cached = this.scopes.get(key)
      if (cached) {
        const scope = await cached
        check?.()
        const listed = await this.createClient(connection).workspaceFiles(
          'workspaceFiles/list',
          scope.threadId,
          { path: '.' },
        )
        if (!listed.ok || !Array.isArray(listed.value.entries)) {
          if (this.scopes.get(key) === cached) this.scopes.delete(key)
          if (!listed.ok && listed.code !== 'gateway/lookup-not-found')
            throw folderError(listed.code, listed.message)
        }
      }
      check?.()
      await this.scoped(ref, check)
      return { ok: true, path: root, machineName: connection.name, filesAvailable: true }
    } catch (error) {
      return mapPrepareError(error, root, cleanName)
    }
  }

  /**
   * Checks a clone parent (ADR 0090). Opening a folder accepts aliases; writing below one does not.
   * A folder without regular files cannot reveal its real path here, so the executor must still
   * compare the physical path before it creates anything.
   */
  async prepareClone(machineId: string, parent: string): Promise<CodexHostPrepareOpenResult> {
    const prepared = await this.prepareOpen(machineId, parent)
    if (!prepared.ok) return prepared
    const root = prepared.path
    const linked = {
      ok: false as const,
      code: 'INVALID_PATH' as const,
      message: '所选父目录经过链接，请选择它的实际位置后重试。',
    }
    try {
      if (parseCodexHostOrigin(this.connection(machineId).origin).kind === 'loopback') {
        const physical = await realpath(root).catch(() => null)
        if (physical !== null && physical !== root) return linked
      }
      const { client, scope } = await this.scoped({
        kind: 'remote',
        transport: 'codexhost',
        endpointId: machineId,
        workspaceId: root,
        path: root,
      })
      // The cached scope of a remote machine only assumes its real root. Learn it from a file.
      const actual = await this.tryScope(client, root, scope.threadId, scope.source, true)
      if (!actual)
        return { ok: false, code: 'UNVERIFIED_PATH', message: '无法核验父目录的实际位置，请重试。' }
      return actual.realRoot === root ? prepared : linked
    } catch (error) {
      return mapPrepareError(error, root, stripLocalSuffix(prepared.machineName))
    }
  }

  closeDirectories(owner: number): void {
    this.browsers.get(owner)?.close()
    this.browsers.delete(owner)
  }

  private browser(connection: CodexHostConnection, home: string, owner?: number) {
    const prior = owner === undefined ? undefined : this.browsers.get(owner)
    if (prior?.machineId === connection.id && prior.home === home) return prior
    const browser = new CodexHostFolderBrowser(connection.id, home, this.createClient(connection))
    if (owner !== undefined) {
      this.closeDirectories(owner)
      this.browsers.set(owner, browser)
    }
    return browser
  }

  async directories(machineId: string, path: string, owner?: number): Promise<CodexHostDirectory> {
    const connection = this.connection(machineId)
    const manifest = await this.manifest(connection, false)
    const home = manifest.homeDir && normalizeRoot(manifest.homeDir)
    if (!home || home === '/' || !relativeInsideRoot(home, path).ok)
      throw new FolderError('INVALID_PATH', '只能浏览远端主目录以内的文件夹。')
    if (!manifest.workspaceFiles)
      throw new FolderError('FILES_SERVICE_UNAVAILABLE', '远端文件服务不可用，请恢复后刷新。')
    if (parseCodexHostOrigin(connection.origin).kind !== 'loopback') {
      try {
        return await this.browser(connection, home, owner).directories(
          normalizeRoot(path)!,
          MAX_TREE_ENTRIES,
        )
      } catch (error) {
        if (error instanceof CodexHostError) {
          const mapped = mapPrepareConnectionError(error, connection.name)
          throw new FolderError(mapped.code, mapped.message)
        }
        throw error
      }
    }
    const root = await realpath(home)
    const resolved = await realpath(path)
    if (!isInsideRealRoot(root, resolved)) throw new Error('目录链接指向主目录外')
    const dir = normalizeRoot(path)!
    const value = await this.createClient(connection).directories(dir)
    if ((await realpath(path)) !== resolved || value.path !== dir || !Array.isArray(value.entries))
      throw new Error('无法核验远端目录')
    const children: string[] = []
    for (const entry of value.entries.slice(0, MAX_TREE_ENTRIES)) {
      if (
        entry?.kind === 'directory' &&
        typeof entry.name === 'string' &&
        childPath(dir, entry.name) === entry.path
      )
        children.push(entry.name)
    }
    return { path: dir, parent: dir === normalizeRoot(home) ? null : posix.dirname(dir), children }
  }

  /** Copies one local file to the Host's attachment folder and returns where the AI can read it. */
  async attachFile(
    ref: RemoteWorkspaceRef,
    name: string,
    bytes: Buffer,
  ): Promise<CodexHostAttachedFile> {
    const connection = this.connection(ref.endpointId)
    const manifest = await this.manifest(connection, false)
    if (!manifest.attachments || !manifest.homeDir)
      throw new CodexHostError('incompatible', '主机的 CodexHost 版本不支持接收文件，请先更新')
    const client = this.createClient(connection)
    const stored = await client.uploadAttachment(name, bytes)
    this.checkCurrent(connection)
    // The Host names the file but not its folder; a custom data folder must not yield a dead path.
    const separator = /^[a-z]:/iu.test(manifest.homeDir) ? '\\' : '/'
    const folder = [
      manifest.homeDir.replace(/[\\/]+$/u, ''),
      '.codexhost',
      'web',
      'attachments',
      'files',
      stored.sha256,
    ].join(separator)
    const path = folder + separator + stored.name
    // The dirs endpoint lists subdirectories only. The upload receipt identifies the file.
    const listing = isCodexHostAttachmentPath(path)
      ? await client.directories(folder).catch(() => null)
      : null
    this.checkCurrent(connection)
    if (listing?.path !== folder || !Array.isArray(listing.entries))
      throw new CodexHostError('incompatible', '文件已上传，但无法确认它在主机上的位置，未附加')
    return { path, name: stored.name, bytes: bytes.length }
  }

  private async checkedFile(ref: RemoteWorkspaceRef, path: string) {
    const relative = this.fence(ref, path)
    const { client, scope } = await this.scoped(ref)
    let statScope = scope
    const stat = await this.withScopeRetry(ref, scope, (current) => {
      statScope = current
      return client.workspaceFiles('workspaceFiles/stat', current.threadId, { path: relative })
    })
    if (!stat.ok) {
      if (stat.code === 'workspace-file/not-found') throw fileFailure(stat)
      throw new Error('无法读取文件信息')
    }
    const current = await this.insideScope(ref, statScope, stat.value.absolutePath)
    const bytes = stat.value.bytes
    if (
      typeof bytes !== 'number' ||
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      typeof stat.value.version !== 'string'
    )
      throw new Error('文件元数据无效')
    const version = stat.value.version
    const absolutePath = stat.value.absolutePath
    const key = scopeKey(ref)
    const pinnedScope = this.scopes.get(key)
    if ((await pinnedScope) !== current) throw new Error('工作空间已变化，请重新读取')
    const requireCurrentScope = () => {
      if (!pinnedScope || this.scopes.get(key) !== pinnedScope)
        throw new Error('工作空间已变化，请重新读取')
    }
    const read = async (range?: { offset: number; length: number }, signal?: AbortSignal) => {
      signal?.throwIfAborted()
      requireCurrentScope()
      const result = await client.readBytes(
        current.threadId,
        relative,
        range?.length ?? bytes,
        range,
        signal,
      )
      signal?.throwIfAborted()
      requireCurrentScope()
      this.requireInside(current, result.value.absolutePath)
      if (
        result.value.absolutePath !== absolutePath ||
        result.value.version !== version ||
        result.value.offset !== (range?.offset ?? 0) ||
        result.value.bytes !== bytes ||
        result.value.eof !== ((range ? range.offset + range.length : bytes) === bytes) ||
        result.data.length !== (range?.length ?? bytes)
      )
        throw new Error('文件已变化，请刷新')
      return result.data
    }
    async function readPrefix(size: number, signal?: AbortSignal) {
      signal?.throwIfAborted()
      const buffer = Buffer.allocUnsafe(size)
      for (let offset = 0; offset < size; offset += PREVIEW_CHUNK) {
        const chunk = await read({ offset, length: Math.min(PREVIEW_CHUNK, size - offset) }, signal)
        chunk.copy(buffer, offset)
      }
      return buffer
    }
    return {
      client,
      scope: current,
      relative,
      bytes,
      version,
      absolutePath,
      read,
      readPrefix,
      requireCurrentScope,
    }
  }

  private optionalFile(ref: RemoteWorkspaceRef, path: string) {
    return this.checkedFile(ref, path).catch((error: unknown) => {
      if (
        error instanceof ProviderFailure &&
        error.remoteError.code === REMOTE_ERROR_CODE.FILE_NOT_FOUND
      )
        return null
      throw error
    })
  }

  async stat(ref: RemoteWorkspaceRef, path: string) {
    const file = await this.optionalFile(ref, path)
    return file && { size: file.bytes, version: file.version }
  }

  async readDocumentAsset(
    ref: RemoteWorkspaceRef,
    path: string,
    limit: number,
    signal?: AbortSignal,
  ) {
    const file = await this.optionalFile(ref, path)
    if (!file) return null
    if (file.bytes > Math.min(limit, MAX_DOWNLOAD_BYTES))
      throw new Error('附件超过读取限制（最大 64 MiB）')
    return file.readPrefix(file.bytes, signal)
  }

  async preview(
    ref: RemoteWorkspaceRef,
    path: string,
    options?: AltiumRenderOptions,
    owner?: number,
  ): Promise<RemoteFilePreview> {
    const file = await this.checkedFile(ref, path)
    const { read, relative, bytes, readPrefix } = file
    const format = fileFormat(relative)
    const fileName = posix.basename(relative)
    const placeholder = (reason: string) => unsupportedPreview(path, fileName, reason, bytes)
    const preview = await renderSharedPreview({
      kind: 'remote',
      path,
      fileName,
      format,
      options,
      bytes,
      readBytes: () => readPrefix(bytes),
      revalidate: file.requireCurrentScope,
      verifyReference: async (name) => {
        const target = resolveRemoteWorkspaceFilePath(ref, posix.dirname(path) + '/' + name)
        if (!target) throw Error()
        const child = await this.checkedFile(ref, target)
        if (child.scope !== file.scope) throw Error()
        return target
      },
      openStream: (mime) => {
        if (bytes > MAX_DOWNLOAD_BYTES) return '媒体超过 64 MiB'
        if (owner === undefined) return '媒体预览需要打开工作台'
        return this.media.open(ref.endpointId, owner, bytes, mime, read)
      },
      convertOffice: async (limit) => {
        try {
          if (!(await this.manifest(this.connection(ref.endpointId), false)).officePreview)
            return '对端未提供 Office 预览'
          file.requireCurrentScope()
          const pdf = await file.client.renderOffice(file.scope.threadId, relative, limit)
          if (
            pdf.value.absolutePath !== file.absolutePath ||
            pdf.value.version !== file.version ||
            pdf.value.bytes !== pdf.data.length ||
            pdf.value.offset !== 0 ||
            pdf.value.eof !== true
          )
            return '无法核验 PDF 或源文件已变化'
          return pdf.data
        } catch (error) {
          return error instanceof OfficePreviewError
            ? error.message
            : error instanceof Error && error.name === 'TimeoutError'
              ? 'Office 预览超时'
              : '读取 PDF 失败或超过 10 MiB'
        }
      },
    })
    if (preview) return preview
    const ext = posix.extname(relative).toLowerCase()
    if (format === 'model') {
      if (!bytes) return placeholder('模型文件为空')
      if (bytes > MAX_DOWNLOAD_BYTES) return placeholder('模型超过 64 MiB，请下载到本机查看')
      if (ext === '.gltf') {
        if (bytes > 10 * 1024 * 1024) return placeholder('glTF 描述文件超过 10 MiB')
        try {
          const data = await inlineGltfAssets(
            ref,
            path,
            await readPrefix(bytes),
            async (target, limit) => {
              const asset = await this.checkedFile(ref, target)
              if (asset.scope !== file.scope || asset.bytes > limit) throw Error()
              return asset.readPrefix(asset.bytes)
            },
          )
          return { kind: 'model', extension: ext, content: data.toString('base64') }
        } catch {
          return placeholder('glTF 格式无效，或缓冲区、贴图缺失、越界或超过限制')
        }
      }
      if (ext !== '.step' && ext !== '.stp')
        return {
          kind: 'model',
          content: (await readPrefix(bytes)).toString('base64'),
          extension: ext,
        }
      // STEP is converted to STL by this machine's CAD backend (FreeCAD / OpenCascade).
      const convert = this.options.convertStep
      if (!convert) return placeholder('CAD 转换未加载，请下载到本机后打开')
      const result = await convert(await readPrefix(bytes), fileName, {
        project: JSON.stringify([ref.transport, ref.endpointId, ref.workspaceId, ref.path]),
        path: relative,
        verify: async () => {
          file.requireCurrentScope()
          const latest = await this.stat(ref, path)
          file.requireCurrentScope()
          if (latest?.version !== file.version || latest.size !== bytes)
            throw Error('文件已变化，请刷新')
        },
      })
      file.requireCurrentScope()
      if (!result.ok)
        return placeholder(
          `${result.message}（在 设置 > 硬件与 CAD 启用本机 CAD 转换后点“重新读取”）`,
        )
      if (result.stl.length > MAX_DOWNLOAD_BYTES)
        return placeholder('STEP 转换后的网格超过 64 MiB，请下载到本机查看')
      return { kind: 'model', content: result.stl.toString('base64'), extension: '.stl' }
    }
    if (format === 'gerber') {
      if (bytes > PREVIEW_CHUNK) return placeholder('Gerber 层超过 2 MiB')
      const content = decodeText(await readPrefix(bytes))
      if (content === null) return placeholder('无法识别 Gerber 层')
      return gerberPreview(path, fileName, content)
    }
    const truncated = bytes > CODEXHOST_MAX_TEXT_BYTES
    const data = await readPrefix(truncated ? CODEXHOST_MAX_TEXT_BYTES : bytes)
    const image = !truncated && detectImagePreview(path, fileName, data)
    if (image) return image
    const text = decodeText(data, truncated)
    if (text !== null) {
      const bom = data.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 3 : 0
      return {
        kind: 'text',
        complete: !truncated,
        text,
        ...(truncated ? { prefix: { shown: Buffer.byteLength(text) + bom, total: bytes } } : {}),
      }
    }
    return placeholder('二进制或非 UTF-8 文本')
  }

  closeMedia(owner: number, id?: string): void {
    this.media.close(owner, id)
  }

  async download(
    ref: RemoteWorkspaceRef,
    path: string,
    choose: () => Promise<string | undefined>,
  ): Promise<boolean> {
    const file = await this.checkedFile(ref, path)
    if (file.bytes > MAX_DOWNLOAD_BYTES) throw new Error('下载上限为 64 MiB')
    const destination = await choose()
    if (!destination) return false
    const data = await file.client.downloadBytes(file.scope.threadId, file.relative, file.bytes)
    // download has no resolved-path field. Bind its contents to range reads that do carry it.
    for (let offset = 0; offset < file.bytes; offset += PREVIEW_CHUNK) {
      const length = Math.min(PREVIEW_CHUNK, file.bytes - offset)
      const verified = await file.read({ offset, length })
      if (!data.subarray(offset, offset + length).equals(verified))
        throw new Error('下载期间文件已变化，请重试')
    }
    const after = await this.checkedFile(ref, path)
    if (
      data.length !== file.bytes ||
      after.absolutePath !== file.absolutePath ||
      after.version !== file.version ||
      after.scope.threadId !== file.scope.threadId
    )
      throw new Error('下载期间文件已变化，请重试')
    const temp = join(dirname(destination), '.studio-download-' + randomUUID())
    try {
      await writeFile(temp, data, { flag: 'wx', mode: 0o600 })
      await rename(temp, destination)
    } finally {
      await rm(temp, { force: true })
    }
    return true
  }

  async search(ref: RemoteWorkspaceRef, query: string): Promise<CodexHostSearch> {
    // Root listing renews a forgotten temporary scope before using the HTTP search endpoint.
    const root = await this.listFileTree({ ref, path: ref.path, depth: 1 })
    if (!root.success || !root.tree) throw new Error('无法搜索远端项目')
    const { client, scope } = await this.scoped(ref)
    const result: CodexHostSearch = { hits: [], partial: false }
    const directories = [ref.path]
    const seen = new Set<string>()
    const needle = query.toLowerCase()
    for (const relative of await client.searchPaths(scope.threadId, query)) {
      if (
        relative.startsWith('/') ||
        relative.split('/').some((segment) => !childPath('/', segment))
      )
        continue
      const path = posix.join(ref.path, relative)
      if (!relativeInsideRoot(ref.path, path).ok || seen.has(path)) continue
      try {
        await this.checkedFile(ref, path)
      } catch {
        result.partial = true
        continue
      }
      seen.add(path)
      result.hits.push({ path })
    }
    let remaining = 200
    let byteBudget = 16 * 1024 * 1024
    while (directories.length) {
      const dir = directories.shift()!
      const tree = dir === ref.path ? root : await this.listFileTree({ ref, path: dir, depth: 1 })
      if (!tree.success || !tree.tree) {
        result.partial = true
        continue
      }
      for (const entry of tree.tree.children ?? []) {
        if (--remaining < 0 || result.hits.length >= 100) {
          result.partial = true
          return result
        }
        if (entry.type === 'directory') {
          if (!['.git', 'node_modules'].includes(entry.name)) directories.push(entry.path)
          continue
        }
        try {
          const file = await this.checkedFile(ref, entry.path)
          if (!seen.has(entry.path) && entry.name.toLowerCase().includes(needle))
            result.hits.push({ path: entry.path })
          if (file.bytes > CODEXHOST_MAX_TEXT_BYTES || file.bytes > byteBudget) {
            result.partial = true
            continue
          }
          byteBudget -= file.bytes
          const contents = decodeText(await file.read())
          if (contents === null) continue
          let line = 0
          for (const text of contents.split('\n')) {
            line++
            if (text.toLowerCase().includes(needle)) result.hits.push({ path: entry.path, line })
            if (result.hits.length >= 100) {
              result.partial = true
              return result
            }
          }
        } catch {
          result.partial = true
        }
      }
    }
    return result
  }

  async readGit(input: RemoteGitRequest, signal: AbortSignal): Promise<RemoteGitResult> {
    const { ref } = input
    try {
      const connection = this.connection(ref.endpointId)
      if (
        connection.studioPeer ||
        ref.transport !== 'codexhost' ||
        ref.workspaceId !== ref.path ||
        normalizeRoot(ref.path) !== ref.path
      )
        return { kind: 'error', code: 'unsupported' }
      const key = scopeKey(ref)
      for (let attempt = 0; attempt < 2; attempt++) {
        signal.throwIfAborted()
        const { client, scope } = await this.scoped(ref)
        const pending = this.scopes.get(key)
        const check = () => {
          signal.throwIfAborted()
          this.checkCurrent(connection)
          if (!pending || this.scopes.get(key) !== pending)
            throw new CodexHostError('cancelled', '工作空间已切换')
        }
        if (!pending || (await pending) !== scope || scope.root !== ref.path)
          return { kind: 'error', code: 'changed' }
        check()
        try {
          return await readHostGit(client, scope, input, signal, check)
        } catch (error) {
          if (!(error instanceof CodexHostError) || error.code !== 'not-ready' || attempt)
            throw error
          check()
          this.scopes.delete(key)
        }
      }
    } catch (error) {
      return gitFailure(error)
    }
    return { kind: 'error', code: 'failed' }
  }

  private terminalRouteReason(
    connection: CodexHostConnection,
    ref: RemoteWorkspaceRef,
  ): string | undefined {
    if (connection.studioPeer) return '共享文件夹未提供远程终端'
    if (
      connection.routePending ||
      connection.relayTransport ||
      parseCodexHostOrigin(connection.origin).kind === 'relay-v2'
    )
      return '当前线路不支持远程终端，请切换到直连地址'
    if (
      ref.transport !== 'codexhost' ||
      ref.workspaceId !== ref.path ||
      normalizeRoot(ref.path) !== ref.path
    )
      return '请重新打开远程项目后再新建终端'
    return undefined
  }

  private async terminalCapability(
    connection: CodexHostConnection,
    ref: RemoteWorkspaceRef,
    manifest: CodexHostManifestDetails,
  ): Promise<RemoteCapabilitySet['shell']> {
    const disabled = (unavailableReason: string) => ({ pty: false, unavailableReason })
    const reason = this.terminalRouteReason(connection, ref)
    if (reason) return disabled(reason)
    if (
      !manifest.nodeId ||
      (connection.remoteNodeId && connection.remoteNodeId !== manifest.nodeId)
    )
      return disabled('无法核对终端主机身份，请检查 CodexHost 版本和配对')
    try {
      const client = this.createClient(connection)
      const signal = AbortSignal.timeout(4000)
      // A fresh, nonexistent id exercises only the list method. Never open a draft while probing.
      const list = await client.terminalRequest(
        'terminal/list',
        { sessionId: 'draft-' + randomUUID() },
        signal,
      )
      if (list.ok !== true || !Array.isArray(list.value) || list.value.length !== 0)
        return disabled('当前连接未提供兼容的 CodexHost 终端接口')
      const catalog = await client.terminalRequest(
        'session/modelCatalog',
        { request: { refresh: false } },
        signal,
      )
      const groups = record(catalog.value).groups
      if (
        catalog.ok !== true ||
        !Array.isArray(groups) ||
        !groups.some((group) => {
          const { id, models } = record(group)
          return id === 'codex' && Array.isArray(models) && models.length > 0
        })
      )
        return disabled('远端没有可用的会话环境，请在 CodexHost 检查模型配置后重试')
      return { pty: true }
    } catch {
      return disabled('无法确认远程终端能力，请刷新项目后重试')
    }
  }

  /** Resolve the active, identity-checked route again for every open and reattach. */
  async terminalConnection(ref: RemoteWorkspaceRef) {
    const connection = this.connection(ref.endpointId)
    const reason = this.terminalRouteReason(connection, ref)
    if (reason) throw new Error(reason)
    const manifest = await this.onlineManifest(connection, true)
    const nodeId = manifest.nodeId
    if (!nodeId) throw new Error('无法核对终端主机身份')
    const check = () => {
      const current = this.checkCurrent(connection)
      if (
        current.routePending ||
        current.studioPeer ||
        (current.remoteNodeId && current.remoteNodeId !== nodeId)
      )
        throw new Error('终端主机已变化，请重新检查连接')
    }
    check()
    return {
      origin: connection.origin,
      token: connection.token,
      nodeId,
      check,
      checkPeer: connection.checkPeer,
      fetchImpl: connection.fetchImpl,
    }
  }

  async getStatus(ref: RemoteWorkspaceRef): Promise<RemoteStatus> {
    const base = {
      ref,
      workspacePath: ref.path,
      compatibility: 'unknown' as const,
      ...(ref.endpointName ? { endpointName: ref.endpointName } : {}),
    }
    try {
      const connection = this.connection(ref.endpointId)
      const manifest = await this.onlineManifest(connection, false)
      const shell = await this.terminalCapability(connection, ref, manifest)
      this.checkCurrent(connection)
      return {
        ...base,
        state: 'online',
        endpointName: connection.name,
        agentVersion: manifest.version,
        runtime: 'codexhost',
        compatibility: 'compatible',
        capabilities: {
          ...CODEXHOST_REMOTE_CAPABILITIES,
          shell,
          ...(!manifest.workspaceFiles ? { file: NO_CAPABILITIES.file } : {}),
          ...(manifest.chat === false ? { agent: NO_CAPABILITIES.agent } : {}),
          ...(manifest.workspaceFiles && !connection.studioPeer ? { git: { read: true } } : {}),
        },
      }
    } catch (error) {
      return {
        ...base,
        state: 'offline',
        capabilities: NO_CAPABILITIES,
        remoteError: toRemoteError(error),
      }
    }
  }

  async diagnose(ref: RemoteWorkspaceRef): Promise<RemoteDiagnosticReport> {
    const status = await this.getStatus(ref)
    const scope = await this.scopes.get(scopeKey(ref))?.catch(() => undefined)
    return {
      ref,
      generatedAt: this.now(),
      status,
      checks: [
        {
          id: 'codexhost.connection',
          label: 'CodexHost 连接',
          status: status.state === 'online' ? 'pass' : 'fail',
          message:
            status.state === 'online'
              ? `已连接，CodexHost ${status.agentVersion ?? ''}`.trim()
              : (status.remoteError?.message ?? '离线'),
        },
        {
          id: 'codexhost.files',
          label: '文件服务与作用域',
          status: !status.capabilities.file.tree ? 'warn' : scope ? 'pass' : 'warn',
          message: !status.capabilities.file.tree
            ? '这台电脑的 CodexHost 未启用文件服务'
            : scope
              ? `作用域来源：${scope.source}`
              : '尚未建立文件作用域',
        },
      ],
      recentErrors: [],
    }
  }

  async listFileTree(request: RemoteFileTreeRequest): Promise<RemoteFileTreeResult> {
    try {
      const directory = request.path ?? request.ref.path
      const fenced = this.fence(request.ref, directory)
      const { client, scope } = await this.scoped(request.ref)
      const result = await this.withScopeRetry(request.ref, scope, (current) =>
        client.workspaceFiles('workspaceFiles/list', current.threadId, { path: fenced }),
      )
      if (!result.ok) throw fileFailure(result)
      const entries = result.value['entries']
      if (!Array.isArray(entries)) throw Error('远端目录响应不完整')
      const base = normalizeRoot(directory) ?? directory
      const children: CclinkTreeNode[] = []
      for (const entry of entries.slice(0, MAX_TREE_ENTRIES)) {
        const item = entry as {
          name?: unknown
          type?: unknown
          size?: unknown
          bytes?: unknown
          lastModified?: unknown
          mtimeMs?: unknown
          modifiedAt?: unknown
        }
        const name = typeof item.name === 'string' ? item.name : ''
        // Symlinks are listed as `other`; they could point outside the workspace (§5).
        if (item.type !== 'file' && item.type !== 'directory') continue
        const path = childPath(base, name)
        if (!path) continue
        const size = item.bytes ?? item.size
        const lastModified = item.lastModified ?? item.mtimeMs ?? item.modifiedAt
        children.push({
          ...(typeof size === 'number' && Number.isSafeInteger(size) && size >= 0 && { size }),
          ...(typeof lastModified === 'number' &&
            Number.isFinite(lastModified) && { lastModified }),
          id: path,
          name,
          type: item.type,
          path,
          modifiedByAgent: false,
          ...(item.type === 'directory' ? { children: [] } : {}),
        })
      }
      children.sort((left, right) =>
        left.type === right.type
          ? left.name.localeCompare(right.name)
          : left.type === 'directory'
            ? -1
            : 1,
      )
      return {
        success: true,
        workspaceId: request.ref.workspaceId,
        treeLimit: MAX_TREE_ENTRIES,
        ...((result.value['truncated'] === true || entries.length >= MAX_TREE_ENTRIES) && {
          truncated: true,
        }),
        tree: {
          id: base,
          name:
            base === normalizeRoot(request.ref.path)
              ? (request.ref.label ?? base)
              : base.split('/').pop() || base,
          type: 'directory',
          path: base,
          modifiedByAgent: false,
          children,
        },
      }
    } catch (error) {
      const remoteError = toRemoteError(error)
      return { success: false, error: remoteError.message, remoteError }
    }
  }

  async readFile(request: RemoteFileReadRequest): Promise<RemoteFileReadResult> {
    try {
      const relative = this.fence(request.ref, request.path)
      if (relative === '.')
        throw failure(
          'file-provider',
          REMOTE_ERROR_CODE.FILE_FAILED,
          '这是工作空间根目录，不是文件',
        )
      const { client, scope } = await this.scoped(request.ref)
      // Stat first: it returns the resolved path without the content (§5, step 2).
      const stat = await this.withScopeRetry(request.ref, scope, (current) =>
        client.workspaceFiles('workspaceFiles/stat', current.threadId, { path: relative }),
      )
      if (!stat.ok) throw fileFailure(stat)
      const current = await this.scoped(request.ref)
      current.scope = await this.insideScope(request.ref, current.scope, stat.value['absolutePath'])
      const bytes = typeof stat.value['bytes'] === 'number' ? stat.value['bytes'] : 0
      if (bytes > CODEXHOST_MAX_TEXT_BYTES) {
        throw failure(
          'file-provider',
          REMOTE_ERROR_CODE.FILE_TOO_LARGE,
          `文件有 ${(bytes / 1024 / 1024).toFixed(1)} MB，超过 2 MB，暂不在 Studio 中预览`,
        )
      }
      const read = await client.workspaceFiles('workspaceFiles/read', current.scope.threadId, {
        path: relative,
      })
      if (!read.ok) throw fileFailure(read)
      // Check again after reading: the file could have been swapped for a symlink in between.
      this.requireInside(current.scope, read.value['absolutePath'])
      const content = read.value['text']
      if (typeof content !== 'string') throw Error('远端文件响应不完整')
      return {
        success: true,
        file: {
          path: request.path,
          content,
          totalLines: content.length === 0 ? 0 : content.split('\n').length,
          complete: read.value['eof'] !== false,
        },
      }
    } catch (error) {
      const remoteError = toRemoteError(error)
      return { success: false, error: remoteError.message, remoteError }
    }
  }

  async writeFile(): Promise<RemoteFileMutationResult> {
    return unsupported()
  }
  async createFile(): Promise<RemoteFileMutationResult> {
    return unsupported()
  }
  async renameFile(): Promise<RemoteFileMutationResult> {
    return unsupported()
  }
  async deleteFile(): Promise<RemoteFileMutationResult> {
    return unsupported()
  }

  /** Forgets cached scopes and manifests, e.g. after a connection was removed or changed. */
  reset(machineId?: string): void {
    this.firstClone.reset(machineId)
    this.media.reset(machineId)
    for (const [owner, browser] of this.browsers)
      if (!machineId || browser.machineId === machineId) this.closeDirectories(owner)
    for (const key of [...this.scopes.keys()]) {
      if (!machineId || key.startsWith(`${machineId}\n`)) this.scopes.delete(key)
    }
    if (machineId) this.manifests.delete(machineId)
    else this.manifests.clear()
  }

  private connection(machineId: string): CodexHostConnection {
    this.options.checkAccess?.(machineId)
    const connection = this.options.connections.get(machineId)
    if (!connection) {
      throw failure(
        'account',
        REMOTE_ERROR_CODE.NOT_CONFIGURED,
        '这台电脑的连接已移除，请到「设置 → CodexHost」重新添加',
      )
    }
    return connection
  }

  private checkCurrent(connection: CodexHostConnection): CodexHostConnection {
    const current = this.connection(connection.id)
    if (current.origin !== connection.origin || current.token !== connection.token)
      throw new CodexHostError('cancelled', '主机连接已更新，请重新检查')
    return current
  }

  private async manifest(
    connection: CodexHostConnection,
    fresh: boolean,
  ): Promise<CodexHostManifestDetails> {
    this.options.checkAccess?.(connection.id)
    const cached = this.manifests.get(connection.id)
    if (!fresh && cached && this.now() - cached.at < MANIFEST_TTL_MS) return cached.value
    const value = await this.createClient(connection).manifestDetails()
    this.checkCurrent(connection)
    if (cached && cached.value.epoch !== value.epoch) {
      this.reset(connection.id)
    }
    this.manifests.set(connection.id, { at: this.now(), value })
    return value
  }

  private fence(ref: RemoteWorkspaceRef, path: string): string {
    const result = relativeInsideRoot(ref.path, path)
    if (!result.ok) throw failure('workspace', REMOTE_ERROR_CODE.FILE_FAILED, result.reason)
    return result.relative
  }

  /**
   * Fences a resolved path. A scope whose real root was only assumed is re-resolved once, now
   * that the workspace has files, before a path is refused.
   */
  private async insideScope(
    ref: RemoteWorkspaceRef,
    scope: WorkspaceScope,
    resolved: unknown,
  ): Promise<WorkspaceScope> {
    if (
      scope.realRootVerified ||
      (typeof resolved === 'string' && isInsideRealRoot(scope.realRoot, resolved))
    ) {
      this.requireInside(scope, resolved)
      return scope
    }
    // Same Thread, same root: only its real path is learned again from a regular root file.
    const { client } = await this.scoped(ref)
    const fresh = await this.tryScope(client, scope.root, scope.threadId, scope.source, true)
    if (!fresh?.realRootVerified) {
      this.requireInside(scope, resolved)
      return scope
    }
    const key = scopeKey(ref)
    const cached = this.scopes.get(key)
    if (cached && (await cached.catch(() => null)) === scope) {
      this.scopes.set(key, Promise.resolve(fresh))
    }
    this.requireInside(fresh, resolved)
    return fresh
  }

  private requireInside(scope: WorkspaceScope, resolved: unknown): void {
    if (typeof resolved !== 'string' || !isInsideRealRoot(scope.realRoot, resolved)) {
      throw failure(
        'workspace',
        REMOTE_ERROR_CODE.FILE_FAILED,
        '只能查看工作空间以内的文件（这个路径经链接指向了工作空间外）',
      )
    }
  }

  private async scoped(
    ref: RemoteWorkspaceRef,
    check?: () => void,
  ): Promise<{ client: CodexHostClient; scope: WorkspaceScope }> {
    const connection = this.connection(ref.endpointId)
    const client = this.createClient(connection)
    const key = scopeKey(ref)
    let pending = this.scopes.get(key)
    if (!pending) {
      pending = this.resolveScope(ref, connection, client, check)
      this.scopes.set(key, pending)
      pending.catch(() => {
        if (this.scopes.get(key) === pending) this.scopes.delete(key)
      })
    }
    return { client, scope: await pending }
  }

  /** Re-resolves the scope once when the Host no longer knows the scope Thread (§4). */
  private async withScopeRetry(
    ref: RemoteWorkspaceRef,
    scope: WorkspaceScope,
    call: (scope: WorkspaceScope) => Promise<CodexHostWorkspaceFileResult>,
  ): Promise<CodexHostWorkspaceFileResult> {
    const result = await call(scope)
    if (result.ok || result.code !== 'gateway/lookup-not-found') return result
    this.scopes.delete(scopeKey(ref))
    const { scope: fresh } = await this.scoped(ref)
    return call(fresh)
  }

  private async resolveScope(
    ref: RemoteWorkspaceRef,
    connection: CodexHostConnection,
    client: CodexHostClient,
    check?: () => void,
  ): Promise<WorkspaceScope> {
    const root = normalizeRoot(ref.path)
    if (!root)
      throw failure(
        'workspace',
        REMOTE_ERROR_CODE.FILE_FAILED,
        '仅支持 macOS 或 Linux 上的 CodexHost 工作空间',
      )
    const manifest = await this.manifest(connection, false)
    if (!manifest.workspaceFiles) {
      throw failure(
        'file-provider',
        REMOTE_ERROR_CODE.CAPABILITY_UNAVAILABLE,
        '这台电脑的 CodexHost 未启用文件服务',
      )
    }
    const local = parseCodexHostOrigin(connection.origin).kind === 'loopback'
    const candidates: Array<{ threadId: string; source: ScopeSource }> = []
    const studio = this.options.studioScopeThread?.(ref)
    if (studio) candidates.push({ threadId: studio, source: 'studio' })
    const project = manifest.projects.find((item) => normalizeRoot(item.path) === root)
    for (const threadId of [...(project?.threadIds ?? [])]
      .reverse()
      .slice(0, MAX_BORROWED_THREADS)) {
      candidates.push({ threadId, source: 'borrowed' })
    }
    for (const candidate of candidates) {
      if (candidate.source === 'borrowed') {
        check?.()
        // Not `snapshot`: it would take the Thread's writer away from Codex Desktop (ADR 0058 §3).
        const read = await client
          .call('thread/read', { threadId: candidate.threadId, includeTurns: false })
          .catch((error) => {
            // A transport failure says nothing about the Thread. Do not walk the rest
            // of the history or start a scope Thread while the Host is reconnecting.
            if (
              error instanceof CodexHostError &&
              error.code !== 'remote-error' &&
              error.code !== 'incompatible'
            )
              throw error
            return null
          })
        if (record(record(read)['thread'])['cwd'] !== root) continue
      }
      const scope = await this.tryScope(
        client,
        root,
        candidate.threadId,
        candidate.source,
        false,
        local,
        check,
      )
      if (scope) return scope
    }
    let threadId: string
    check?.()
    try {
      threadId = await client.startScopeThread(root)
    } catch (error) {
      if (error instanceof CodexHostError && error.code !== 'remote-error') {
        throw error
      }
      throw folderError('', error instanceof Error ? error.message : '')
    }
    const scope = await this.tryScope(client, root, threadId, 'scope-thread', true, local, check)
    if (!scope) throw new FolderError('UNVERIFIED_PATH', '无法核验远端工作目录。')
    return scope
  }

  /**
   * Accepts a Thread as scope when its root is this workspace: list the root, then resolve one
   * regular file to learn the real root (it also absorbs aliases such as macOS `/tmp`).
   */
  private async tryScope(
    client: CodexHostClient,
    root: string,
    threadId: string,
    source: ScopeSource,
    trustRoot = false,
    allowRootAlias = true,
    check?: () => void,
  ): Promise<WorkspaceScope | null> {
    check?.()
    const listed = await client.workspaceFiles('workspaceFiles/list', threadId, { path: '.' })
    if (!listed.ok) {
      if (trustRoot) throw folderError(listed.code, listed.message)
      return null
    }
    if (!Array.isArray(listed.value.entries)) return null
    if (!allowRootAlias) return { threadId, source, root, realRoot: root, realRootVerified: true }
    const entries = Array.isArray(listed.value['entries']) ? listed.value['entries'] : []
    const file = entries.find(
      (entry) =>
        (entry as { type?: unknown }).type === 'file' &&
        typeof (entry as { name?: unknown }).name === 'string',
    ) as { name: string } | undefined
    if (!file) {
      // An empty root proves nothing about where it is; only trust a Thread made for this path.
      return trustRoot || source === 'studio'
        ? { threadId, source, root, realRoot: root, realRootVerified: false }
        : null
    }
    check?.()
    const stat = await client.workspaceFiles('workspaceFiles/stat', threadId, { path: file.name })
    const resolved = stat.ok ? stat.value['absolutePath'] : undefined
    const realRoot = typeof resolved === 'string' ? realRootFrom(resolved, file.name) : null
    if (!realRoot) return null
    // The Thread's root must be this workspace, under its own name or its real path.
    // `realRoot` may carry an alias prefix, e.g. macOS `/private` in front of `/tmp`.
    if (realRoot !== root && !trustRoot && !realRoot.endsWith(root)) {
      return null
    }
    return { threadId, source, root, realRoot, realRootVerified: true }
  }
}

function decodeText(bytes: Buffer, truncated = false): string | null {
  // NUL means binary; a few stray control bytes (e.g. inside bundled string literals) do not.
  let control = 0
  for (const byte of bytes) {
    if (byte === 0) return null
    if (byte < 9 || (byte > 13 && byte < 32)) control++
  }
  if (control > Math.max(1, bytes.length / 1000)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated })
  } catch {
    return null
  }
}

function scopeKey(ref: RemoteWorkspaceRef): string {
  return `${ref.endpointId}\n${normalizeRoot(ref.path) ?? ref.path}`
}

function failure(
  layer: RemoteError['layer'],
  code: string,
  message: string,
  context?: RemoteError['context'],
): ProviderFailure {
  return new ProviderFailure({
    layer,
    code,
    message,
    retryable: false,
    ...(context ? { context } : {}),
  })
}

function fileFailure(
  result: Extract<CodexHostWorkspaceFileResult, { ok: false }>,
): ProviderFailure {
  if (result.code === 'workspace-file/not-found')
    return failure('file-provider', REMOTE_ERROR_CODE.FILE_NOT_FOUND, '文件不存在')
  const message =
    result.code === 'workspace-file/outside-workspace'
      ? '只能查看工作空间以内的文件'
      : result.code === 'workspace-file/not-regular-file'
        ? '这是链接或特殊文件，不能在 Studio 中打开'
        : result.message
  return failure('file-provider', REMOTE_ERROR_CODE.FILE_FAILED, message)
}

function unsupported(): RemoteFileMutationResult {
  const remoteError: RemoteError = {
    layer: 'file-provider',
    code: REMOTE_ERROR_CODE.CAPABILITY_UNAVAILABLE,
    message: 'CodexHost 工作空间是只读的，修改文件请在会话里让 AI 执行',
    retryable: false,
  }
  return { success: false, error: remoteError.message, unavailable: true, remoteError }
}

function toRemoteError(error: unknown): RemoteError {
  if (error instanceof ProviderFailure) return error.remoteError
  if (error instanceof CodexHostError) {
    const transport =
      error.code === 'unreachable' || error.code === 'timeout' || error.code === 'not-ready'
    return {
      layer:
        error.code === 'auth' || error.code === 'local-token-rejected'
          ? 'account'
          : transport
            ? 'transport'
            : 'unknown',
      code:
        error.code === 'timeout'
          ? REMOTE_ERROR_CODE.REQUEST_TIMEOUT
          : transport
            ? REMOTE_ERROR_CODE.TRANSPORT_UNAVAILABLE
            : error.code === 'incompatible'
              ? REMOTE_ERROR_CODE.PROTOCOL_INCOMPATIBLE
              : `CODEXHOST_${error.code.toUpperCase().replace(/-/gu, '_')}`,
      message: error.message,
      retryable: transport,
    }
  }
  return {
    layer: 'unknown',
    code: REMOTE_ERROR_CODE.UNEXPECTED_RESPONSE,
    message: error instanceof Error ? error.message : String(error),
    retryable: false,
  }
}

function stripLocalSuffix(name: string): string {
  const trimmed = name.trim()
  const cleaned = trimmed.replace(/\.local$/iu, '')
  return cleaned || trimmed
}

function notADirectoryResult(root: string): Extract<CodexHostPrepareOpenResult, { ok: false }> {
  return {
    ok: false,
    code: 'NOT_A_DIRECTORY',
    message: '这是一个文件，不是文件夹。请选择该文件所在的上一级文件夹作为工作空间打开。',
    parentDir: posix.dirname(root),
  }
}

function mapPrepareError(
  error: unknown,
  root: string,
  cleanName: string,
): Extract<CodexHostPrepareOpenResult, { ok: false }> {
  if (error instanceof FolderError) {
    if (error.code === 'NOT_A_DIRECTORY') return notADirectoryResult(root)
    return { ok: false, code: error.code, message: error.message }
  }
  if (
    error instanceof ProviderFailure &&
    error.remoteError.code === REMOTE_ERROR_CODE.CAPABILITY_UNAVAILABLE
  )
    return { ok: false, code: 'FILES_SERVICE_UNAVAILABLE', message: '远端文件服务不可用。' }
  return mapPrepareConnectionError(error, cleanName)
}

function mapPrepareConnectionError(
  error: unknown,
  cleanName: string,
): Extract<CodexHostPrepareOpenResult, { ok: false }> {
  if (error instanceof CodexHostError) {
    switch (error.code) {
      case 'unreachable':
        return {
          ok: false,
          code: 'UNREACHABLE',
          message: `连不上“${cleanName}”，请确认那台电脑已开机并正在运行 CodexHost。`,
          ...(error.detail.networkCode ? { networkCode: error.detail.networkCode } : {}),
        }
      case 'timeout':
        return {
          ok: false,
          code: 'TIMEOUT',
          message: `连接“${cleanName}”超时，请稍后重试。`,
        }
      case 'not-ready':
        return {
          ok: false,
          code: 'NOT_READY',
          message: `“${cleanName}”上的 CodexHost 尚未就绪，请稍后重试。`,
        }
      case 'auth':
        return {
          ok: false,
          code: 'AUTH_FAILED',
          message: `“${cleanName}”的登录链接已失效，请更新连接后重试。`,
        }
      case 'local-token-rejected':
        return {
          ok: false,
          code: 'LOCAL_TOKEN_REJECTED',
          message: '当前保存的是本机专用凭据，无法跨电脑使用，请更新为远程登录链接。',
        }
      case 'rate-limited': {
        const sec = error.detail.retryAfterSec ?? 60
        return {
          ok: false,
          code: 'RATE_LIMITED',
          message: `验证太频繁，请等待 ${sec} 秒后重试。`,
          retryAfterSec: sec,
        }
      }
      case 'incompatible':
        return {
          ok: false,
          code: 'INCOMPATIBLE',
          message: `“${cleanName}”上的 CodexHost 版本不支持，请先升级到最新版本。`,
        }
      default:
        return {
          ok: false,
          code: 'REMOTE_ERROR',
          message: `无法与“${cleanName}”完成文件夹检查，请稍后重试。`,
        }
    }
  }
  return {
    ok: false,
    code: 'REMOTE_ERROR',
    message: `无法与“${cleanName}”完成文件夹检查，请稍后重试。`,
  }
}
