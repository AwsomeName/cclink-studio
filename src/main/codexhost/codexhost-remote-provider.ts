import { CodexHostFolderBrowser, FolderError, folderError } from './codexhost-folder-browser'
import { CodexHostMedia, PREVIEW_CHUNK } from './codexhost-media'
import {
  isModelFileExtension,
  isNativeMediaPreviewFileExtension,
  isVideoFileExtension,
  mediaMimeTypeForExtension,
} from '../../shared/file-types'
import { ALTIUM_MAX_FILE_BYTES, type AltiumRenderOptions } from '../../shared/altium-preview'
import { renderAltiumPreview } from '../altium/altium-preview'
import { parseGerberLayerGeometry } from '../hardware/gerber-geometry'
import { isGerberFileExtension } from '../../shared/gerber-files'
import { realpath, stat as fsStat, writeFile, rename, rm } from 'node:fs/promises'
import { posix, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { parseCodexHostOrigin } from './codexhost-origin'
import type {
  CodexHostPreview,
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
import type { CodexHostMachine, CodexHostProjectList } from '../../shared/codexhost-workspace'
import type { CodexHostLinkState } from '../../shared/codexhost-session'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import {
  CodexHostClient,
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
  file: { tree: true, read: true, write: false, create: false, rename: false, delete: false },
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
  connections: CodexHostConnections
  createClient?: (connection: CodexHostConnection) => CodexHostClient
  /** Most recently active Studio session Thread of a workspace (ADR 0045 §4, first choice). */
  studioScopeThread?: (ref: RemoteWorkspaceRef) => string | undefined
  /** Local CAD conversion of a remote STEP's bytes to STL; absent when CAD is not loaded. */
  convertStep?: (bytes: Buffer, fileName: string) => Promise<CodexHostStepConversion>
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
  readonly media = new CodexHostMedia()
  readonly transport = 'codexhost' as const
  private readonly browsers = new Map<number, CodexHostFolderBrowser>()
  private readonly scopes = new Map<string, Promise<WorkspaceScope>>()
  private readonly manifests = new Map<string, { at: number; value: CodexHostManifestDetails }>()
  private readonly createClient: (connection: CodexHostConnection) => CodexHostClient
  private readonly now: () => number

  constructor(private readonly options: CodexHostRemoteProviderOptions) {
    this.createClient =
      options.createClient ??
      ((connection) => new CodexHostClient({ origin: connection.origin, token: connection.token }))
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
      ].join(' · ')
    })
  }

  async listProjects(machineId: string): Promise<CodexHostProjectList> {
    const connection = this.connection(machineId)
    const manifest = await this.manifest(connection, true)
    return {
      machineId,
      machineName: connection.name,
      hostname: manifest.hostname,
      version: manifest.version,
      ...(manifest.homeDir ? { homeDir: manifest.homeDir } : {}),
      ...(connection.studioPeer ? { sharedFolder: true } : {}),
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
  ): Promise<CodexHostPrepareOpenResult> {
    const connection = this.options.connections.get(machineId)
    if (!connection) {
      return {
        ok: false,
        code: 'NOT_CONFIGURED',
        message: '这台电脑的连接已移除，请到「设置 → 远程设备与主机」重新添加',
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
        await this.browser(connection, home, owner).verify(root)
      }
      // Opening again is an explicit re-check. Never reuse an earlier successful list as proof.
      const key = scopeKey(ref)
      const cached = this.scopes.get(key)
      if (cached) {
        const scope = await cached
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
      await this.scoped(ref)
      return { ok: true, path: root, machineName: connection.name, filesAvailable: true }
    } catch (error) {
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

  private async checkedFile(ref: RemoteWorkspaceRef, path: string) {
    const relative = this.fence(ref, path)
    const { client, scope } = await this.scoped(ref)
    let statScope = scope
    const stat = await this.withScopeRetry(ref, scope, (current) => {
      statScope = current
      return client.workspaceFiles('workspaceFiles/stat', current.threadId, { path: relative })
    })
    if (!stat.ok) throw new Error('无法读取文件信息')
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
    const read = async (range?: { offset: number; length: number }) => {
      requireCurrentScope()
      const result = await client.readBytes(
        current.threadId,
        relative,
        range?.length ?? bytes,
        range,
      )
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
    return { client, scope: current, relative, bytes, version, absolutePath, read }
  }

  async preview(
    ref: RemoteWorkspaceRef,
    path: string,
    options?: AltiumRenderOptions,
    owner?: number,
  ): Promise<CodexHostPreview> {
    const file = await this.checkedFile(ref, path)
    const { read, relative, bytes } = file
    if (/\.(docx?|xlsx?|pptx?)$/iu.test(relative)) {
      const limit = 10 * 1024 * 1024
      if (bytes > limit) return { kind: 'placeholder', bytes, reason: 'Office 文件超过 10 MiB' }
      try {
        if (!(await this.manifest(this.connection(ref.endpointId), false)).officePreview)
          throw new OfficePreviewError('对端未提供 Office 预览')
        const pdf = await file.client.renderOffice(file.scope.threadId, relative, limit)
        if (
          pdf.value.absolutePath !== file.absolutePath ||
          pdf.value.version !== file.version ||
          pdf.value.bytes !== pdf.data.length ||
          pdf.value.offset !== 0 ||
          pdf.value.eof !== true ||
          pdf.data.subarray(0, 5).toString('ascii') !== '%PDF-'
        )
          throw new OfficePreviewError('无法核验 PDF 或源文件已变化')
        return { kind: 'pdf', content: pdf.data.toString('base64') }
      } catch (error) {
        return {
          kind: 'placeholder',
          bytes,
          reason:
            error instanceof OfficePreviewError
              ? error.message
              : error instanceof Error && error.name === 'TimeoutError'
                ? 'Office 预览超时'
                : '读取 PDF 失败或超过 10 MiB',
        }
      }
    }
    const ext = posix.extname(relative).toLowerCase()
    const fileName = posix.basename(relative)
    const placeholder = (reason: string): CodexHostPreview => ({
      kind: 'placeholder',
      bytes,
      reason,
    })
    if (isNativeMediaPreviewFileExtension(ext)) {
      if (bytes > MAX_DOWNLOAD_BYTES) return placeholder('媒体超过 64 MiB')
      if (owner === undefined) return placeholder('媒体预览需要打开工作台')
      return {
        kind: 'media',
        mediaKind: isVideoFileExtension(ext) ? 'video' : 'audio',
        ...this.media.open(ref.endpointId, owner, bytes, mediaMimeTypeForExtension(ext)!, read),
      }
    }
    async function readPrefix(size: number) {
      const buffer = Buffer.allocUnsafe(size)
      for (let offset = 0; offset < size; offset += PREVIEW_CHUNK) {
        const chunk = await read({ offset, length: Math.min(PREVIEW_CHUNK, size - offset) })
        chunk.copy(buffer, offset)
      }
      return buffer
    }
    if (isModelFileExtension(ext)) {
      if (bytes > MAX_DOWNLOAD_BYTES) return placeholder('模型超过 64 MiB，请下载到本机查看')
      if (ext !== '.step' && ext !== '.stp')
        return {
          kind: 'model',
          content: (await readPrefix(bytes)).toString('base64'),
          extension: ext,
        }
      // STEP is converted to STL by this machine's CAD backend (FreeCAD / OpenCascade).
      const convert = this.options.convertStep
      if (!convert) return placeholder('CAD 转换未加载，请下载到本机后打开')
      const result = await convert(await readPrefix(bytes), fileName)
      if (!result.ok)
        return placeholder(
          `${result.message}（在 设置 > 硬件与 CAD 启用本机 CAD 转换后点“重新读取”）`,
        )
      if (result.stl.length > MAX_DOWNLOAD_BYTES)
        return placeholder('STEP 转换后的网格超过 64 MiB，请下载到本机查看')
      return { kind: 'model', content: result.stl.toString('base64'), extension: '.stl' }
    }
    if (ext === '.pdf') {
      if (bytes > 32 * 1024 * 1024) return placeholder('PDF 超过 32 MiB')
      const data = await readPrefix(bytes)
      return data.subarray(0, 5).toString('ascii') === '%PDF-'
        ? { kind: 'pdf', content: data.toString('base64') }
        : placeholder('无法识别 PDF')
    }
    if (ext === '.pcbdoc' || ext === '.schdoc') {
      if (bytes > ALTIUM_MAX_FILE_BYTES) return placeholder('Altium 文件超过 32 MiB')
      const data = await readPrefix(bytes)
      try {
        const drawing = await renderAltiumPreview({ bytes: data, fileName, path, options })
        if (drawing.kind === 'altium-drawing') return { kind: 'altium', drawing }
      } catch {
        /* The worker can reject malformed or overly complex drawings. */
      }
      return placeholder('图纸无法解析或超过解析资源上限')
    }
    if (isGerberFileExtension(ext)) {
      if (bytes > PREVIEW_CHUNK) return placeholder('Gerber 层超过 2 MiB')
      const content = decodeText(await readPrefix(bytes))
      if (content === null) return placeholder('无法识别 Gerber 层')
      return {
        kind: 'gerber',
        geometry: parseGerberLayerGeometry({
          packagePath: path,
          entry: fileName,
          content,
          truncated: false,
        }),
      }
    }
    const imageName = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/iu.test(relative)
    if (imageName && bytes > 10 * 1024 * 1024) return placeholder('图片超过 10 MiB')
    const truncated = !imageName && bytes > CODEXHOST_MAX_TEXT_BYTES
    const data = await readPrefix(truncated ? CODEXHOST_MAX_TEXT_BYTES : bytes)
    const mime = !truncated && imageMime(data, relative)
    if (mime)
      return { kind: 'image', url: 'data:image/' + mime + ';base64,' + data.toString('base64') }
    if (imageName) return placeholder('无法识别图片格式')
    const text = decodeText(data, truncated)
    if (text !== null) {
      const bom = data.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 3 : 0
      return {
        kind: 'text',
        text,
        ...(truncated ? { prefix: { shown: Buffer.byteLength(text) + bom, total: bytes } } : {}),
      }
    }
    return { kind: 'placeholder', bytes, reason: '二进制或非 UTF-8 文本' }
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

  async getStatus(ref: RemoteWorkspaceRef): Promise<RemoteStatus> {
    const base = {
      ref,
      workspacePath: ref.path,
      compatibility: 'unknown' as const,
      ...(ref.endpointName ? { endpointName: ref.endpointName } : {}),
    }
    try {
      const connection = this.connection(ref.endpointId)
      const manifest = await this.manifest(connection, false)
      return {
        ...base,
        state: 'online',
        endpointName: connection.name,
        agentVersion: manifest.version,
        runtime: 'codexhost',
        compatibility: 'compatible',
        capabilities: manifest.workspaceFiles
          ? manifest.chat === false
            ? { ...CODEXHOST_REMOTE_CAPABILITIES, agent: NO_CAPABILITIES.agent }
            : CODEXHOST_REMOTE_CAPABILITIES
          : { ...CODEXHOST_REMOTE_CAPABILITIES, file: NO_CAPABILITIES.file },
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
      const entries = Array.isArray(result.value['entries']) ? result.value['entries'] : []
      const base = normalizeRoot(directory) ?? directory
      const children: CclinkTreeNode[] = []
      for (const entry of entries.slice(0, MAX_TREE_ENTRIES)) {
        const item = entry as { name?: unknown; type?: unknown }
        const name = typeof item.name === 'string' ? item.name : ''
        // Symlinks are listed as `other`; they could point outside the workspace (§5).
        if (item.type !== 'file' && item.type !== 'directory') continue
        const path = childPath(base, name)
        if (!path) continue
        children.push({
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
      const content = typeof read.value['text'] === 'string' ? read.value['text'] : ''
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
    const connection = this.options.connections.get(machineId)
    if (!connection) {
      throw failure(
        'account',
        REMOTE_ERROR_CODE.NOT_CONFIGURED,
        '这台电脑的连接已移除，请到「设置 → 远程设备与主机」重新添加',
      )
    }
    return connection
  }

  private async manifest(
    connection: CodexHostConnection,
    fresh: boolean,
  ): Promise<CodexHostManifestDetails> {
    const cached = this.manifests.get(connection.id)
    if (!fresh && cached && this.now() - cached.at < MANIFEST_TTL_MS) return cached.value
    const value = await this.createClient(connection).manifestDetails()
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
  ): Promise<{ client: CodexHostClient; scope: WorkspaceScope }> {
    const connection = this.connection(ref.endpointId)
    const client = this.createClient(connection)
    const key = scopeKey(ref)
    let pending = this.scopes.get(key)
    if (!pending) {
      pending = this.resolveScope(ref, connection, client)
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
        // Not `snapshot`: it would take the Thread's writer away from Codex Desktop (ADR 0058 §3).
        const read = await client
          .call('thread/read', { threadId: candidate.threadId, includeTurns: false })
          .catch(() => null)
        if (record(record(read)['thread'])['cwd'] !== root) continue
      }
      const scope = await this.tryScope(
        client,
        root,
        candidate.threadId,
        candidate.source,
        false,
        local,
      )
      if (scope) return scope
    }
    let threadId: string
    try {
      threadId = await client.startScopeThread(root)
    } catch (error) {
      if (error instanceof CodexHostError && error.code !== 'remote-error') {
        throw error
      }
      throw folderError('', error instanceof Error ? error.message : '')
    }
    const scope = await this.tryScope(client, root, threadId, 'scope-thread', true, local)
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
  ): Promise<WorkspaceScope | null> {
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

function imageMime(bytes: Buffer, path: string): string | undefined {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png'
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpeg'
  const header = bytes.subarray(0, 32).toString('latin1')
  if (/^GIF8[79]a/u.test(header)) return 'gif'
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'webp'
  if (header.startsWith('BM') && bytes.length >= 54) return 'bmp'
  if (header.slice(4, 8) === 'ftyp' && /avif|avis/u.test(header.slice(8))) return 'avif'
  if (/\.svg$/iu.test(path) && /<svg(?:\s|>)/iu.test(bytes.subarray(0, 8192).toString('utf8')))
    return 'svg+xml'
  return undefined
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
          message: `“${cleanName}”上的 CodexHost 正在启动，请稍等几秒后重试。`,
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
