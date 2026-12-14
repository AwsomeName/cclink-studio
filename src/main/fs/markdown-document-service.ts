import {
  copyFile,
  cp,
  link,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from 'fs/promises'
import type { RelocationEdits } from './relocation-batch'
import type { FsFileRelocationMove } from '../../shared/ipc/fs'
import { constants as fsConstants, createReadStream, createWriteStream } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, extname, join, parse, relative, resolve, sep } from 'node:path'
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import {
  collectMarkdownDestinations,
  decodeMarkdownPath,
  encodeMarkdownPath,
  isExternalMarkdownDestination,
  markdownAssetDirectoryName,
  markdownDocumentBaseName,
  markdownResourceManifestReference,
  parseCclinkMarkdownMetadata,
  rewriteMarkdownDestinations,
  splitMarkdownDestinationSuffix,
  stripCclinkMarkdownMetadata,
  withCclinkMarkdownMetadata,
} from '../../shared/markdown-document'
import type {
  FsDocumentAssetResult,
  FsMarkdownAssetManifestEntry,
  FsMarkdownDocumentInspection,
  FsMarkdownExportResult,
  FsMarkdownRelocateResult,
  FsMarkdownSaveAsResult,
  FsTextDocumentSnapshot,
} from '../../shared/ipc/fs'

const MANIFEST_FILE_NAME = 'manifest.json'
const MANIFEST_FORMAT = 'cclink-markdown-resources'

interface MarkdownAssetManifest {
  format: typeof MANIFEST_FORMAT
  version: 1
  document: string
  updatedAt: string
  assets: FsMarkdownAssetManifestEntry[]
}

/** What was copied out of a legacy asset directory, and so may be cleaned up after the save. */
interface LegacyAssetMigration {
  /** Legacy relative path → relative path in the visible asset directory. */
  rewrites: Map<string, string>
  /** Legacy relative path → sha256 of its migrated copy (for a Studio manifest, of itself). */
  hashes: Map<string, string>
}

interface PreparedMarkdownSave {
  content: string
  assetDir: string
  legacyAssetDir: string
  legacyMigration: LegacyAssetMigration | null
  assetCount: number
}

export class MarkdownDocumentService {
  constructor(
    private validateReferencePath: (filePath: string) => string | Promise<string> = (filePath) =>
      filePath,
  ) {}

  async importAsset(documentPath: string, sourcePath: string): Promise<FsDocumentAssetResult> {
    const target = await this.createAssetPath(documentPath, basename(sourcePath))
    await copyFile(sourcePath, target.path)
    await this.writeManifest(documentPath)
    return target
  }

  async saveAsset(
    documentPath: string,
    requestedName: string,
    content: Buffer,
  ): Promise<FsDocumentAssetResult> {
    const target = await this.createAssetPath(documentPath, requestedName)
    await writeFile(target.path, content)
    await this.writeManifest(documentPath)
    return target
  }

  async removeAssets(documentPath: string, assetPaths: string[]): Promise<void> {
    const assetDir = markdownAssetDirectoryPath(documentPath)
    for (const assetPath of assetPaths) {
      const safePath = resolve(assetPath)
      if (!isPathWithin(assetDir, safePath)) {
        throw new Error(`资源不属于当前 Markdown 文档: ${assetPath}`)
      }
      await unlink(safePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    }
    await this.writeManifest(documentPath)
    const remaining = await readdir(assetDir).catch(() => ['not-empty'])
    if (remaining.length === 0) await rm(assetDir, { recursive: true, force: true })
  }

  async prepareSave(documentPath: string, source: string): Promise<PreparedMarkdownSave> {
    const assetDir = markdownAssetDirectoryPath(documentPath)
    const legacyAssetDir = legacyMarkdownAssetDirectoryPath(documentPath)
    const metadata = parseCclinkMarkdownMetadata(source)
    const legacyMigration = (await isDirectory(legacyAssetDir))
      ? await mergeLegacyAssets(legacyAssetDir, assetDir)
      : null

    const assets = await this.writeManifest(documentPath)
    let content = stripCclinkMarkdownMetadata(source)
    if (legacyMigration) {
      content = rewriteLegacyAssetReferences(content, documentPath, legacyMigration.rewrites)
    }
    const shouldDeclareResources =
      assets.length > 0 || metadata !== null || referencesManagedAssets(content, documentPath)
    content = shouldDeclareResources ? withCclinkMarkdownMetadata(content, documentPath) : content

    return {
      content,
      assetDir,
      legacyAssetDir,
      legacyMigration,
      assetCount: assets.length,
    }
  }

  /**
   * Remove the migrated originals. Other programs can add or change files in the legacy directory
   * while the document is being saved, so anything without an identical migrated copy stays there
   * and the next save migrates it.
   */
  async finalizeSave(
    prepared: PreparedMarkdownSave,
    migratedAssetDir = prepared.assetDir,
  ): Promise<void> {
    const { legacyAssetDir, legacyMigration } = prepared
    if (!legacyMigration || !(await isDirectory(legacyAssetDir))) return
    await removeMigratedLegacyAssets(legacyAssetDir, migratedAssetDir, legacyMigration)
    await removeDirectoryIfEmpty(dirname(legacyAssetDir))
  }

  async inspect(documentPath: string): Promise<FsMarkdownDocumentInspection> {
    const source = await readFile(documentPath, 'utf-8')
    const assetDir = markdownAssetDirectoryPath(documentPath)
    const manifestPath = join(assetDir, MANIFEST_FILE_NAME)
    const legacyAssetDir = legacyMarkdownAssetDirectoryPath(documentPath)
    const assetDirectoryPresent = await isDirectory(assetDir)
    const legacyPresent = await isDirectory(legacyAssetDir)
    const metadata = parseCclinkMarkdownMetadata(source)
    const manifest = assetDirectoryPresent ? await readManifest(manifestPath) : null
    const manifestStatus: FsMarkdownDocumentInspection['manifestStatus'] = !assetDirectoryPresent
      ? 'missing'
      : manifest
        ? 'current'
        : (await pathExists(manifestPath))
          ? 'invalid'
          : 'missing'

    const references = collectMarkdownDestinations(source)
      .map((destination) => destination.value)
      .filter((destination) => !isExternalMarkdownDestination(destination))
    const missingAssets: string[] = []
    const unmanagedLocalAssets: string[] = []
    const referencedManagedFiles = new Set<string>()
    for (const reference of references) {
      const absolute = resolveMarkdownReference(documentPath, reference)
      if (!absolute) continue
      try {
        await this.validateReferencePath(absolute)
      } catch {
        missingAssets.push(reference)
        continue
      }
      if (!(await pathExists(absolute))) missingAssets.push(reference)
      if (isPathWithin(assetDir, absolute)) {
        referencedManagedFiles.add(normalizeRelativePath(relative(assetDir, absolute)))
      } else if (!isPathWithin(legacyAssetDir, absolute) && (await pathExists(absolute))) {
        unmanagedLocalAssets.push(reference)
      }
    }

    const actualAssets = assetDirectoryPresent ? await listAssetEntries(assetDir) : []
    const orphanAssets = actualAssets
      .map((entry) => entry.relativePath)
      .filter((filePath) => !referencedManagedFiles.has(filePath))
    const modifiedAssets: string[] = []
    if (manifest) {
      const actualByPath = new Map(actualAssets.map((entry) => [entry.relativePath, entry]))
      for (const entry of manifest.assets) {
        const actual = actualByPath.get(entry.path)
        if (!actual) continue
        if (
          actual.size !== entry.size ||
          (await sha256File(actual.absolutePath)) !== entry.sha256
        ) {
          modifiedAssets.push(entry.path)
        }
      }
    }

    const warnings: string[] = []
    if (metadata && !assetDirectoryPresent)
      warnings.push(`声明的资源目录不存在: ${metadata.metadata.resources}`)
    if (
      metadata &&
      metadata.metadata.resources !== markdownResourceManifestReference(documentPath)
    ) {
      warnings.push('资源声明与当前 Markdown 文件名不一致，将在下次保存时修正')
    }
    if (assetDirectoryPresent && manifestStatus === 'missing')
      warnings.push('资源清单缺失，可在下次保存时重建')
    if (manifestStatus === 'invalid') warnings.push('资源清单无效，可在下次保存时重建')
    if (legacyPresent) warnings.push('检测到旧版隐藏资源目录，将在下次保存时迁移')
    if (missingAssets.length > 0) warnings.push(`缺少 ${missingAssets.length} 个本地资源`)
    if (unmanagedLocalAssets.length > 0) {
      warnings.push(`${unmanagedLocalAssets.length} 个本地引用不在受管资源目录中`)
    }
    if (modifiedAssets.length > 0) warnings.push(`${modifiedAssets.length} 个资源已被外部修改`)
    if (orphanAssets.length > 0) warnings.push(`${orphanAssets.length} 个资源未被正文引用`)

    return {
      documentPath,
      assetDir,
      manifestPath,
      declarationPresent: metadata !== null,
      assetDirectoryPresent,
      manifestStatus,
      ...(legacyPresent ? { legacyAssetDir } : {}),
      referencedAssets: Array.from(referencedManagedFiles).sort(),
      unmanagedLocalAssets: uniqueSorted(unmanagedLocalAssets),
      missingAssets: uniqueSorted(missingAssets),
      modifiedAssets: uniqueSorted(modifiedAssets),
      orphanAssets: uniqueSorted(orphanAssets),
      warnings,
    }
  }

  async saveAs(input: {
    sourcePath?: string
    targetPath: string
    content: string
    save: (filePath: string, content: string) => Promise<FsTextDocumentSnapshot>
  }): Promise<FsMarkdownSaveAsResult> {
    const { sourcePath, targetPath } = input
    if (sourcePath && sourcePath === targetPath) {
      return {
        filePath: targetPath,
        copiedAssets: 0,
        snapshot: await input.save(targetPath, input.content),
      }
    }

    const targetAssetDir = markdownAssetDirectoryPath(targetPath)
    if (await pathExists(targetAssetDir)) throw new Error('EEXIST: 目标资源目录已存在')
    const sourcePrepared = sourcePath ? await this.prepareSave(sourcePath, input.content) : null
    const sourceAssetDir = sourcePrepared?.assetCount ? sourcePrepared.assetDir : null
    let copiedAssets = 0
    let createdTargetAssets = false
    try {
      if (sourceAssetDir) {
        await copyAssetDirectory(sourceAssetDir, targetAssetDir)
        createdTargetAssets = true
        copiedAssets = (await listAssetEntries(targetAssetDir)).length
      }

      const sourceContent = sourcePrepared?.content ?? input.content
      const metadata = parseCclinkMarkdownMetadata(sourceContent)
      let content = stripCclinkMarkdownMetadata(sourceContent)
      if (sourcePath && sourceAssetDir) {
        content = rewriteDocumentReferences(
          content,
          sourcePath,
          targetPath,
          sourceAssetDir,
          targetAssetDir,
        )
      }
      if (copiedAssets > 0 || metadata) content = withCclinkMarkdownMetadata(content, targetPath)
      const snapshot = await input.save(targetPath, content)
      return {
        filePath: targetPath,
        ...(copiedAssets > 0 ? { assetDir: targetAssetDir } : {}),
        copiedAssets,
        snapshot,
      }
    } catch (error) {
      if (createdTargetAssets) await rm(targetAssetDir, { recursive: true, force: true })
      throw error
    }
  }

  async relocate(input: {
    sourcePath: string
    targetPath: string
    batch?: { edits: RelocationEdits; companionMoves?: FsFileRelocationMove[] }
    save: (filePath: string, content: string) => Promise<FsTextDocumentSnapshot>
  }): Promise<FsMarkdownRelocateResult> {
    const { sourcePath, targetPath } = input
    if (input.batch) {
      // The batch owns undo for each disk effect. Save-time legacy migration and asset
      // garbage collection are inappropriate during a no-delete relocation.
      const { edits, companionMoves } = input.batch
      const companion = companionMoves?.[0]
      const original = await readFile(sourcePath)
      let content = original.toString('utf8')
      if (companion) {
        if (!Buffer.from(content).equals(original))
          throw new Error('EINVAL: 配套资源引用改写需要 UTF-8 Markdown')
        content = rewriteDocumentReferences(
          content,
          sourcePath,
          targetPath,
          companion.sourcePath,
          companion.targetPath,
          true,
        )
        if (parseCclinkMarkdownMetadata(content))
          content = withCclinkMarkdownMetadata(content, targetPath)
        await edits.move(companion.sourcePath, companion.targetPath)
        const manifestPath = join(companion.targetPath, MANIFEST_FILE_NAME)
        const manifest = await lstat(manifestPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
          return null
        })
        if (manifest?.isFile()) {
          const bytes = await readFile(manifestPath)
          const current = await readManifest(manifestPath)
          if (current && current.document !== '../' + basename(targetPath)) {
            current.document = '../' + basename(targetPath)
            await edits.rewrite(manifestPath, bytes, JSON.stringify(current, null, 2) + '\n')
          }
        }
      }
      // Publish the document last. Once the journal sees every destination, all
      // managed references and manifest edits must already be complete.
      if (content !== original.toString('utf8')) await edits.rewrite(sourcePath, original, content)
      await edits.move(sourcePath, targetPath)
      return {
        oldPath: sourcePath,
        newPath: targetPath,
        oldAssetDir: companion?.sourcePath,
        newAssetDir: companion?.targetPath,
        snapshot: textSnapshot(targetPath, Buffer.from(content), (await stat(targetPath)).mtimeMs),
      }
    }
    if (sourcePath === targetPath) {
      return {
        oldPath: sourcePath,
        newPath: targetPath,
        snapshot: textSnapshot(
          sourcePath,
          await readFile(sourcePath),
          (await stat(sourcePath)).mtimeMs,
        ),
      }
    }
    if (await pathExists(targetPath)) throw new Error('EEXIST: 目标文件已存在')

    const targetAssetDir = markdownAssetDirectoryPath(targetPath)
    if (await pathExists(targetAssetDir)) {
      throw new Error('EEXIST: 目标资源目录已存在')
    }

    const sourceContent = await readFile(sourcePath, 'utf-8')
    const sourcePrepared = await this.prepareSave(sourcePath, sourceContent)
    const sourceAssetDir = sourcePrepared.assetCount > 0 ? sourcePrepared.assetDir : null
    const metadata = parseCclinkMarkdownMetadata(sourcePrepared.content)
    let content = stripCclinkMarkdownMetadata(sourcePrepared.content)
    content = rewriteDocumentReferences(
      content,
      sourcePath,
      targetPath,
      sourceAssetDir,
      targetAssetDir,
    )
    if (sourceAssetDir || metadata) content = withCclinkMarkdownMetadata(content, targetPath)

    let movedAssets = false
    let movedDocument = false
    try {
      await mkdir(dirname(targetPath), { recursive: true })
      if (sourceAssetDir) {
        await rename(sourceAssetDir, targetAssetDir)
        movedAssets = true
      }
      await rename(sourcePath, targetPath)
      movedDocument = true
      const snapshot = await input.save(targetPath, content)
      await this.finalizeSave(sourcePrepared, sourceAssetDir ? targetAssetDir : undefined)
      return {
        oldPath: sourcePath,
        newPath: targetPath,
        ...(sourceAssetDir ? { oldAssetDir: sourceAssetDir, newAssetDir: targetAssetDir } : {}),
        snapshot,
      }
    } catch (error) {
      if (movedDocument && !(await pathExists(sourcePath))) {
        await rename(targetPath, sourcePath).catch(() => {})
      }
      if (movedAssets && sourceAssetDir && !(await pathExists(sourceAssetDir))) {
        await mkdir(dirname(sourceAssetDir), { recursive: true }).catch(() => {})
        await rename(targetAssetDir, sourceAssetDir).catch(() => {})
      }
      throw error
    }
  }

  async exportZip(documentPath: string, targetPath: string): Promise<FsMarkdownExportResult> {
    const rawContent = await readFile(documentPath, 'utf-8')
    const prepared = await this.prepareSave(documentPath, rawContent)
    if (prepared.assetCount > 0) await this.writeManifest(documentPath)
    const inspection = await this.inspectPrepared(documentPath, prepared.content)
    if (inspection.missingAssets.length > 0) {
      throw new Error(`无法导出: 缺少 ${inspection.missingAssets.length} 个本地资源`)
    }
    if (inspection.unmanagedLocalAssets.length > 0) {
      throw new Error(
        `无法导出: ${inspection.unmanagedLocalAssets.length} 个本地引用不在 ${markdownAssetDirectoryName(documentPath)} 中`,
      )
    }

    const rootName = sanitizeZipSegment(markdownDocumentBaseName(documentPath))
    const entries: ZipSourceEntry[] = [
      {
        archivePath: `${rootName}/${basename(documentPath)}`,
        content: Buffer.from(prepared.content, 'utf-8'),
      },
    ]
    if (prepared.assetCount > 0) {
      for (const asset of await listAssetEntries(prepared.assetDir, true)) {
        entries.push({
          archivePath: `${rootName}/${markdownAssetDirectoryName(documentPath)}/${asset.relativePath}`,
          filePath: asset.absolutePath,
        })
      }
    }
    await writeZipArchive(targetPath, entries)
    return { zipPath: targetPath, entries: entries.length }
  }

  async existingResourceDirectories(documentPath: string): Promise<string[]> {
    const candidates = [
      markdownAssetDirectoryPath(documentPath),
      legacyMarkdownAssetDirectoryPath(documentPath),
    ]
    const result: string[] = []
    for (const candidate of candidates) {
      if (await isDirectory(candidate)) result.push(candidate)
    }
    return result
  }

  private async inspectPrepared(
    documentPath: string,
    content: string,
  ): Promise<Pick<FsMarkdownDocumentInspection, 'missingAssets' | 'unmanagedLocalAssets'>> {
    const missingAssets: string[] = []
    const unmanagedLocalAssets: string[] = []
    const assetDir = markdownAssetDirectoryPath(documentPath)
    for (const destination of collectMarkdownDestinations(content)) {
      if (isExternalMarkdownDestination(destination.value)) continue
      const absolute = resolveMarkdownReference(documentPath, destination.value)
      if (!absolute) continue
      try {
        await this.validateReferencePath(absolute)
      } catch {
        missingAssets.push(destination.value)
        continue
      }
      if (!(await pathExists(absolute))) missingAssets.push(destination.value)
      else if (!isPathWithin(assetDir, absolute)) unmanagedLocalAssets.push(destination.value)
    }
    return {
      missingAssets: uniqueSorted(missingAssets),
      unmanagedLocalAssets: uniqueSorted(unmanagedLocalAssets),
    }
  }

  private async createAssetPath(
    documentPath: string,
    requestedName: string,
  ): Promise<FsDocumentAssetResult> {
    const assetDir = markdownAssetDirectoryPath(documentPath)
    await mkdir(assetDir, { recursive: true })
    const fileName = await uniqueFileName(assetDir, basename(requestedName))
    const targetPath = join(assetDir, fileName)
    return {
      path: targetPath,
      relativePath: normalizeRelativePath(relative(dirname(documentPath), targetPath)),
      fileName,
    }
  }

  private async writeManifest(documentPath: string): Promise<FsMarkdownAssetManifestEntry[]> {
    const assetDir = markdownAssetDirectoryPath(documentPath)
    if (!(await isDirectory(assetDir))) return []
    const files = await listAssetEntries(assetDir)
    const assets: FsMarkdownAssetManifestEntry[] = []
    for (const file of files) {
      assets.push({
        path: file.relativePath,
        mediaType: mediaTypeForPath(file.relativePath),
        size: file.size,
        sha256: await sha256File(file.absolutePath),
      })
    }
    if (assets.length === 0) {
      await unlink(join(assetDir, MANIFEST_FILE_NAME)).catch(() => {})
      return []
    }
    const manifest: MarkdownAssetManifest = {
      format: MANIFEST_FORMAT,
      version: 1,
      document: `../${basename(documentPath)}`,
      updatedAt: new Date().toISOString(),
      assets,
    }
    await atomicWriteFile(
      join(assetDir, MANIFEST_FILE_NAME),
      `${JSON.stringify(manifest, null, 2)}\n`,
    )
    return assets
  }
}

export function markdownAssetDirectoryPath(documentPath: string): string {
  return join(dirname(documentPath), markdownAssetDirectoryName(documentPath))
}

export function legacyMarkdownAssetDirectoryPath(documentPath: string): string {
  return join(dirname(documentPath), '.assets', markdownDocumentBaseName(documentPath))
}

function rewriteLegacyAssetReferences(
  source: string,
  documentPath: string,
  rewrites: Map<string, string>,
): string {
  const oldDirectory = `.assets/${markdownDocumentBaseName(documentPath)}`
  const newDirectory = markdownAssetDirectoryName(documentPath)
  return rewriteMarkdownDestinations(source, (destination) => {
    const { path, suffix } = splitMarkdownDestinationSuffix(destination)
    const normalized = decodeMarkdownPath(path).replace(/^\.\//, '').replace(/\\/g, '/')
    if (normalized !== oldDirectory && !normalized.startsWith(`${oldDirectory}/`))
      return destination
    const oldRelativePath = normalized.slice(oldDirectory.length).replace(/^\//, '')
    const nextRelativePath = rewrites.get(oldRelativePath) ?? oldRelativePath
    const next = `${newDirectory}/${nextRelativePath}`
    return `${encodeMarkdownPath(next)}${suffix}`
  })
}

function referencesManagedAssets(source: string, documentPath: string): boolean {
  const visibleDirectory = markdownAssetDirectoryName(documentPath)
  const legacyDirectory = `.assets/${markdownDocumentBaseName(documentPath)}`
  return collectMarkdownDestinations(source).some((destination) => {
    if (isExternalMarkdownDestination(destination.value)) return false
    const { path } = splitMarkdownDestinationSuffix(destination.value)
    const normalized = decodeMarkdownPath(path).replace(/^\.\//, '').replace(/\\/g, '/')
    return (
      normalized === visibleDirectory ||
      normalized.startsWith(`${visibleDirectory}/`) ||
      normalized === legacyDirectory ||
      normalized.startsWith(`${legacyDirectory}/`)
    )
  })
}

function rewriteDocumentReferences(
  source: string,
  sourcePath: string,
  targetPath: string,
  sourceAssetDir: string | null,
  targetAssetDir: string,
  managedOnly = false,
): string {
  return rewriteMarkdownDestinations(source, (destination) => {
    if (isExternalMarkdownDestination(destination)) return destination
    const { path, suffix } = splitMarkdownDestinationSuffix(destination)
    if (!path || path.startsWith('/')) return destination
    const decoded = decodeMarkdownPath(path)
    const absoluteSource = resolve(dirname(sourcePath), decoded)
    if (managedOnly && (!sourceAssetDir || !isPathWithin(sourceAssetDir, absoluteSource)))
      return destination
    const absoluteTarget =
      sourceAssetDir && isPathWithin(sourceAssetDir, absoluteSource)
        ? join(targetAssetDir, relative(sourceAssetDir, absoluteSource))
        : absoluteSource
    const next =
      normalizeRelativePath(relative(dirname(targetPath), absoluteTarget)) ||
      basename(absoluteTarget)
    // Keep the author's spelling (e.g. unencoded Chinese names) when the link still resolves.
    if (next === normalizeRelativePath(decoded)) return destination
    return `${encodeMarkdownPath(next)}${suffix}`
  })
}

function resolveMarkdownReference(documentPath: string, destination: string): string | null {
  if (isExternalMarkdownDestination(destination)) return null
  const { path } = splitMarkdownDestinationSuffix(destination)
  if (!path) return null
  return resolve(dirname(documentPath), decodeMarkdownPath(path))
}

async function copyAssetDirectory(source: string, target: string): Promise<void> {
  await cp(source, target, {
    recursive: true,
    errorOnExist: true,
    force: false,
    filter: (sourcePath) => basename(sourcePath) !== MANIFEST_FILE_NAME,
  })
}

async function mergeLegacyAssets(source: string, target: string): Promise<LegacyAssetMigration> {
  const rewrites = new Map<string, string>()
  const hashes = new Map<string, string>()
  for (const file of await listAssetEntries(source, true)) {
    if (basename(file.relativePath) === MANIFEST_FILE_NAME) {
      // Manifests are rebuilt, not migrated. One Studio did not write is the user's: leave it.
      const hash = await sha256File(file.absolutePath)
      if (await readManifest(file.absolutePath)) hashes.set(file.relativePath, hash)
      continue
    }
    let targetPath = join(target, file.relativePath)
    await mkdir(dirname(targetPath), { recursive: true })
    if (await pathExists(targetPath)) {
      const [sourceHash, targetHash] = await Promise.all([
        sha256File(file.absolutePath),
        sha256File(targetPath),
      ])
      if (sourceHash !== targetHash) {
        const fileName = await uniqueFileName(dirname(targetPath), basename(targetPath))
        targetPath = join(dirname(targetPath), fileName)
      }
    }
    if (!(await pathExists(targetPath))) await copyFile(file.absolutePath, targetPath)
    rewrites.set(file.relativePath, normalizeRelativePath(relative(target, targetPath)))
    // Hash the copy, not the source: the source may have changed while it was being copied.
    hashes.set(file.relativePath, await sha256File(targetPath))
  }
  return { rewrites, hashes }
}

async function removeMigratedLegacyAssets(
  legacyAssetDir: string,
  migratedAssetDir: string,
  { rewrites, hashes }: LegacyAssetMigration,
): Promise<void> {
  const staged = new Set<string>()
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        // Another program removed it; the document itself is already saved.
        if (error.code === 'ENOENT') return []
        throw error
      },
    )
    for (const entry of entries) {
      const absolutePath = join(directory, entry.name)
      if (staged.has(absolutePath)) continue
      if (entry.isDirectory()) {
        await visit(absolutePath)
        continue
      }
      const relativePath = normalizeRelativePath(relative(legacyAssetDir, absolutePath))
      const hash = hashes.get(relativePath)
      if (!entry.isFile() || hash === undefined) continue
      const migratedPath = rewrites.get(relativePath)
      if (
        migratedPath !== undefined &&
        (await sha256IfExists(join(migratedAssetDir, migratedPath))) !== hash
      ) {
        continue
      }
      if ((await sha256IfExists(absolutePath)) !== hash) continue
      // Atomically move the file aside before hashing it: hashing in place and unlinking by path
      // would delete a replacement written between the two steps.
      let tempPath = join(directory, `${randomUUID()}-${entry.name}`)
      while (await pathExists(tempPath)) {
        tempPath = join(directory, `${randomUUID()}-${entry.name}`)
      }
      staged.add(tempPath)
      try {
        await rename(absolutePath, tempPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
      const movedHash = await sha256IfExists(tempPath)
      if (movedHash === null) continue
      if (movedHash === hash || (await publishNewFile(tempPath, absolutePath))) {
        await unlink(tempPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        })
      }
    }
    await removeDirectoryIfEmpty(directory)
  }
  await visit(legacyAssetDir)
}

/** Publish `tempPath` as `diskPath` without ever replacing a file; false when one is there. */
export async function publishNewFile(tempPath: string, diskPath: string): Promise<boolean> {
  try {
    try {
      await link(tempPath, diskPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error
      // Some volumes (exFAT, network shares) have no hard links.
      await copyFile(tempPath, diskPath, fsConstants.COPYFILE_EXCL)
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

/** rmdir refuses a non-empty directory, so a file that arrives meanwhile is never removed. */
async function removeDirectoryIfEmpty(directory: string): Promise<void> {
  await rmdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code ?? '')) throw error
  })
}

interface AssetFileEntry {
  absolutePath: string
  relativePath: string
  size: number
}

async function listAssetEntries(
  assetDir: string,
  includeManifest = false,
): Promise<AssetFileEntry[]> {
  const result: AssetFileEntry[] = []
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolutePath = join(directory, entry.name)
      if (entry.isSymbolicLink()) throw new Error(`资源目录不允许符号链接: ${entry.name}`)
      if (entry.isDirectory()) {
        await visit(absolutePath)
        continue
      }
      if (!entry.isFile() || (!includeManifest && entry.name === MANIFEST_FILE_NAME)) continue
      const fileStat = await stat(absolutePath)
      result.push({
        absolutePath,
        relativePath: normalizeRelativePath(relative(assetDir, absolutePath)),
        size: fileStat.size,
      })
    }
  }
  await visit(assetDir)
  return result.sort((left, right) => left.relativePath.localeCompare(right.relativePath))
}

async function readManifest(filePath: string): Promise<MarkdownAssetManifest | null> {
  try {
    const value = JSON.parse(await readFile(filePath, 'utf-8')) as Partial<MarkdownAssetManifest>
    if (
      value.format !== MANIFEST_FORMAT ||
      value.version !== 1 ||
      typeof value.document !== 'string' ||
      !Array.isArray(value.assets)
    ) {
      return null
    }
    return value as MarkdownAssetManifest
  } catch {
    return null
  }
}

async function atomicWriteFile(filePath: string, content: string | Buffer): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tempPath = join(dirname(filePath), `.${basename(filePath)}.${randomUUID()}.tmp`)
  try {
    await writeFile(tempPath, content)
    await rename(tempPath, filePath)
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    throw error
  }
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const input = createReadStream(filePath)
    input.on('data', (chunk) => hash.update(chunk as Buffer))
    input.once('end', resolvePromise)
    input.once('error', rejectPromise)
  })
  return hash.digest('hex')
}

async function sha256IfExists(filePath: string): Promise<string | null> {
  try {
    return await sha256File(filePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await lstat(filePath)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function isDirectory(filePath: string): Promise<boolean> {
  try {
    return (await lstat(filePath)).isDirectory()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function uniqueFileName(directory: string, requested: string): Promise<string> {
  const parsed = parse(requested)
  const base = parsed.name || 'asset'
  const extension = parsed.ext
  let candidate = `${base}${extension}`
  let index = 1
  while (await pathExists(join(directory, candidate))) {
    candidate = `${base}-${index}${extension}`
    index += 1
  }
  return candidate
}

function isPathWithin(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + sep)
}

function normalizeRelativePath(value: string): string {
  return value.split(sep).join('/')
}

function uniqueSorted(values: string[]): string[] {
  return Array.from(new Set(values)).sort()
}

function mediaTypeForPath(filePath: string): string | null {
  const types: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.bmp': 'image/bmp',
    '.pdf': 'application/pdf',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
  }
  return types[extname(filePath).toLowerCase()] ?? null
}

function textSnapshot(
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

interface ZipSourceEntry {
  archivePath: string
  filePath?: string
  content?: Buffer
}

async function writeZipArchive(targetPath: string, entries: ZipSourceEntry[]): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true })
  const tempPath = join(dirname(targetPath), `.${basename(targetPath)}.${randomUUID()}.tmp`)
  const output = createWriteStream(tempPath, { flags: 'wx' })
  let settled = false
  const completion = new Promise<void>((resolvePromise, rejectPromise) => {
    output.once('finish', () => {
      settled = true
      resolvePromise()
    })
    output.once('error', (error) => {
      settled = true
      rejectPromise(error)
    })
  })
  const zip = new Zip((error, data, final) => {
    if (error) {
      output.destroy(error)
      return
    }
    output.write(Buffer.from(data))
    if (final) output.end()
  })

  try {
    for (const entry of entries) {
      const archivePath = normalizeZipPath(entry.archivePath)
      const compressed = shouldStoreZipEntry(archivePath)
        ? new ZipPassThrough(archivePath)
        : new ZipDeflate(archivePath, { level: 6 })
      zip.add(compressed)
      if (entry.content) {
        compressed.push(entry.content, true)
        continue
      }
      if (!entry.filePath) throw new Error(`ZIP 条目缺少来源: ${archivePath}`)
      await new Promise<void>((resolvePromise, rejectPromise) => {
        const input = createReadStream(entry.filePath!)
        input.on('data', (chunk) => compressed.push(Buffer.from(chunk as Buffer), false))
        input.once('end', () => {
          compressed.push(new Uint8Array(0), true)
          resolvePromise()
        })
        input.once('error', rejectPromise)
      })
    }
    zip.end()
    await completion
    await rename(tempPath, targetPath)
  } catch (error) {
    if (!settled) output.destroy()
    await unlink(tempPath).catch(() => {})
    throw error
  }
}

function normalizeZipPath(value: string): string {
  const normalized = value.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!normalized || normalized.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`非法 ZIP 条目路径: ${value}`)
  }
  return normalized
}

function sanitizeZipSegment(value: string): string {
  const sanitized = value.replace(/[\\/:*?"<>|]/g, '-').trim()
  return sanitized || 'document'
}

function shouldStoreZipEntry(filePath: string): boolean {
  return /\.(?:png|jpe?g|gif|webp|zip|pdf|mp4|mov|webm|mp3|m4a|aac|flac|ogg|opus)$/i.test(filePath)
}
