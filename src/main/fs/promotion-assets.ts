import { realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  ASSET_LIBRARY,
  ASSET_METADATA,
  FEATURE_DOCUMENT,
  assetKind,
  assetMetadataSchema,
  assetNameSchema,
  featureTemplate,
  promotionAssetsInputSchema,
  type PromotionAssetSummary,
  type PromotionAsset,
  type PromotionAssetsInput,
  type PromotionAssetsResult,
  type PromotionLibrary,
} from '../../shared/promotion-assets'
import type { FileService } from './file-service'
import { isEnoent, resolveSafeFile, resolveSafeSubdir, withFeatureLock } from './product-fs-guard'

type Command = PromotionAssetsInput['command']
type Selected = NonNullable<PromotionLibrary['selected']>
const metadataProblem = '无法读取 .assets-meta.json，过期状态未知。请修复或移走该文件后刷新。'
const changed = '文件已变化，请刷新素材库后重试。'

function message(error: unknown) {
  if ((error as NodeJS.ErrnoException)?.code === 'EEXIST')
    return '已有同名文件或目录，请换一个名称。'
  return error instanceof Error ? error.message : '素材库操作失败'
}

function assetReader(
  fs: FileService,
  root: string,
  workspacePath: string,
  current: () => void,
  warnings: string[],
) {
  const libraryPath = join(workspacePath, ASSET_LIBRARY)
  async function directory(folder: string) {
    current()
    if (!(await resolveSafeSubdir(root, [ASSET_LIBRARY, folder], false)))
      throw Error('功能文件夹已移动或删除，请刷新素材库')
    return join(libraryPath, folder)
  }
  async function file(folder: string, name: string) {
    current()
    if (!(await resolveSafeFile(root, [ASSET_LIBRARY, folder], name, false)))
      throw Error('功能文件夹已移动或删除，请刷新素材库')
    return join(libraryPath, folder, name)
  }
  async function text(folder: string, name: string) {
    const path = await file(folder, name)
    try {
      return await fs.readTextDocument(path, 4 * 1024 * 1024)
    } catch (error) {
      if (isEnoent(error)) return null
      throw error
    }
  }
  async function metadata(folder: string, entries?: { name: string }[]) {
    const items = entries ?? (await fs.readDir(await directory(folder), { showHiddenFiles: true }))
    const matches = items.filter((item) => item.name.toLowerCase() === ASSET_METADATA)
    // Use the actual directory entry for both reading and marking, even on case-sensitive disks.
    if (matches.length > 1) throw Error(metadataProblem)
    if (!matches.length) return { name: ASSET_METADATA, outdated: [], hash: null }
    const name = matches[0].name
    const snapshot = await text(folder, name)
    if (!snapshot) throw Error(changed)
    const { outdated } = assetMetadataSchema.parse(JSON.parse(snapshot.content))
    return { name, outdated, hash: snapshot.hash }
  }
  async function inspect(folder: string, name: string) {
    const path = await file(folder, name)
    const { size, modifiedAt, createdAt } = await fs.stat(path)
    return { path, name, size, revision: [size, modifiedAt, createdAt].join('-') }
  }
  // Only the library view opens a feature document. Topic scans need summaries alone.
  async function scan(selection?: { folder?: string }) {
    const result: PromotionLibrary = { folders: [], selected: null }
    const summaries: PromotionAssetSummary[] = []
    if (!(await resolveSafeSubdir(root, [ASSET_LIBRARY], false)))
      return { library: result, summaries, exists: false }
    const entries = (await fs.readDir(libraryPath)).filter(
      (entry) =>
        entry.type === 'directory' &&
        !entry.symbolicLink &&
        assetNameSchema.safeParse(entry.name).success,
    )
    const selected = !selection
      ? undefined
      : (entries.find(
          (entry) => entry.name.normalize('NFC') === selection.folder?.normalize('NFC'),
        ) ?? entries[0])
    for (const entry of entries) {
      const folder = entry.name
      const counts = { image: 0, gif: 0, video: 0 }
      const available = { ...counts }
      const assets: PromotionAsset[] = []
      let outdatedCount = 0
      let metadataError: string | undefined
      try {
        const items = await fs.readDir(await directory(folder), { showHiddenFiles: true })
        const marked = new Map<string, string>()
        try {
          for (const { name, revision } of (await metadata(folder, items)).outdated)
            marked.set(name, revision)
        } catch {
          metadataError = metadataProblem
        }
        for (const item of items) {
          const kind = assetKind(item.name)
          if (
            !kind ||
            !item.extension ||
            item.symbolicLink ||
            !assetNameSchema.safeParse(item.name).success
          )
            continue
          let outdated = false
          // Only stat marked items outside the open folder. Replaced files lose their flag.
          if (selected === entry || marked.has(item.name)) {
            try {
              const asset = await inspect(folder, item.name)
              outdated = marked.get(item.name) === asset.revision
              if (outdated) outdatedCount++
              if (selected === entry) assets.push({ ...asset, kind, outdated })
            } catch (error) {
              warnings.push(`${item.name} · ${message(error)}`)
              continue
            }
          }
          counts[kind]++
          if (!outdated && !metadataError) available[kind]++
        }
      } catch (error) {
        result.unreadableFolders ??= []
        result.unreadableFolders.push(folder)
        warnings.push(`${folder} · ${message(error)}`)
        continue
      }
      summaries.push({ name: folder, available, outdatedCount, metadataError })
      result.folders.push({ name: folder, counts, ...(outdatedCount && { outdatedCount }) })
      if (selected !== entry) continue
      const detail: Selected = { folder, document: null, assets }
      try {
        const doc = await text(folder, FEATURE_DOCUMENT)
        if (doc) detail.document = { hash: doc.hash, content: doc.content }
      } catch (error) {
        detail.documentError = message(error)
      }
      if (metadataError) detail.metadataError = metadataError
      result.selected = detail
    }
    return { library: result, summaries, exists: true }
  }
  return { directory, file, metadata, inspect, scan }
}

// Revalidate both the asset revision and the user's choice to insert an old version under the S01 lock.
export async function verifyPromotionAsset(
  fs: FileService,
  root: string,
  workspacePath: string,
  current: () => void,
  folder: string,
  name: string,
  revision: string,
  outdated = false,
) {
  const reader = assetReader(fs, root, workspacePath, current, [])
  const meta = await reader.metadata(folder).catch(() => {
    throw Error(metadataProblem)
  })
  const asset = await reader.inspect(folder, name)
  const marked = meta.outdated.some((entry) => entry.name === name && entry.revision === revision)
  if (asset.revision !== revision || marked !== outdated) throw Error(changed)
  return asset.path
}

export function readPromotionAssetSummaries(
  fs: FileService,
  root: string,
  assertCurrent: () => void,
) {
  return fs.withAccess(
    { trustedWorkspace: { kind: 'local', rootPath: root }, assertCurrent },
    async () => {
      const warnings: string[] = []
      const { summaries, exists } = await assetReader(
        fs,
        root,
        root,
        assertCurrent,
        warnings,
      ).scan()
      return { summaries, exists, warnings }
    },
  )
}

/** Names are single segments. Resolve the whole chain without following directory grants,
 * then keep all actual I/O on the active workspace's FileService and its original path. */
export async function runPromotionAssets(
  fs: FileService,
  input: PromotionAssetsInput,
  confirmTrash: (relativePath: string) => Promise<boolean>,
  assertCurrent: () => void,
): Promise<PromotionAssetsResult> {
  const parsed = promotionAssetsInputSchema.safeParse(input)
  if (!parsed.success)
    return { success: false, error: { code: 'INVALID_INPUT', message: '功能目录或素材参数无效' } }
  const { workspacePath, command } = parsed.data
  const current = () => {
    assertCurrent()
    if (workspacePath !== fs.getCurrentAccessRoot()) throw Error('请在当前本地项目中操作素材库')
  }
  try {
    current()
    const root = await realpath(workspacePath)
    const libraryPath = join(workspacePath, ASSET_LIBRARY)
    const warnings: string[] = []
    const { directory, file, metadata, inspect, scan } = assetReader(
      fs,
      root,
      workspacePath,
      current,
      warnings,
    )
    async function save(folder: string, content: string, hash: string | null) {
      const path = await file(folder, FEATURE_DOCUMENT)
      // Preserve the exact Markdown. This document does not own a sibling .assets manifest.
      const result = await fs.saveTaskMarkdown(path, content, hash)
      if (result.status === 'conflict')
        throw Error('功能说明已在其他位置修改，请保留草稿并刷新后核对。')
    }
    async function mutate(cmd: Exclude<Command, { action: 'scan' }>) {
      current()
      const { folder } = cmd
      if (cmd.action === 'create') {
        if (!(await resolveSafeSubdir(root, [ASSET_LIBRARY], false))) await fs.mkdir(libraryPath)
        if (!(await resolveSafeSubdir(root, [ASSET_LIBRARY], false)))
          throw Error('素材库目录已变化')
        await fs.mkdir(join(libraryPath, folder), false)
        await save(folder, featureTemplate(folder), null)
        return
      }
      const target = await directory(folder)
      if (cmd.action === 'save') return save(folder, cmd.content, cmd.expectedHash)
      if (cmd.action === 'import') {
        const paths = [...new Set(cmd.paths)]
        for (const path of paths) {
          if (!assetNameSchema.safeParse(basename(path)).success || !assetKind(basename(path)))
            throw Error('请选择受支持的效果图、动图或视频')
        }
        const copies = await fs.importPickedFiles(workspacePath, target, paths)
        warnings.push(...copies.errors)
        return
      }
      const verify = async () => {
        const asset = await inspect(folder, cmd.name)
        if (asset.revision !== cmd.revision) throw Error(changed)
        return asset.path
      }
      await verify()
      if (cmd.action === 'trash') {
        if (!(await confirmTrash([ASSET_LIBRARY, folder, cmd.name].join('/')))) return
        const targetPath = await verify()
        current()
        await fs.trashPath({ workspacePath, targetPath })
        return
      }
      const meta = await metadata(folder).catch(() => {
        throw Error(metadataProblem)
      })
      const outdated = meta.outdated.filter((entry) => entry.name !== cmd.name)
      if (cmd.outdated) outdated.push({ name: cmd.name, revision: cmd.revision })
      const content = JSON.stringify({ version: 1, outdated }, null, 2) + '\n'
      await verify()
      const saved = await fs.saveTextDocument({
        filePath: await file(folder, meta.name),
        content,
        expectedHash: meta.hash,
      })
      if (saved.status !== 'saved') throw Error(changed)
    }
    if (command.action === 'scan') {
      const { library } = await scan(command)
      current()
      return { success: true, library, warnings }
    }
    await withFeatureLock(join(root, ASSET_LIBRARY), () => mutate(command))
    current()
    return { success: true, warnings }
  } catch (error) {
    return {
      success: false,
      error: {
        code: (error as NodeJS.ErrnoException)?.code ?? 'ASSET_LIBRARY',
        message: message(error),
      },
    }
  }
}
