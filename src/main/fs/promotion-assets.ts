import { realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  ASSET_LIBRARY,
  ASSET_METADATA,
  FEATURE_DOCUMENT,
  libraryPath as relativeAssetPath,
  assetMetadataSchema,
  assetNameSchema,
  featureTemplate,
  promotionAssetsInputSchema,
  scanPromotionAssets,
  metadataProblem,
  type PromotionAssetsInput,
  type PromotionAssetsResult,
} from '../../shared/promotion-assets'
import type { FileService } from './file-service'
import { isEnoent, resolveSafeFile, resolveSafeSubdir, withFeatureLock } from './product-fs-guard'

type Command = PromotionAssetsInput['command']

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
  const segments = (folder: string) => (folder ? [ASSET_LIBRARY, folder] : [ASSET_LIBRARY])
  async function directory(folder: string) {
    current()
    if (!(await resolveSafeSubdir(root, segments(folder), false)))
      throw Error('功能文件夹已移动或删除，请刷新素材库')
    return join(libraryPath, folder)
  }
  async function file(folder: string, name: string) {
    current()
    if (!(await resolveSafeFile(root, segments(folder), name, false)))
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
  const scan = (selection?: { folder?: string; includeFiles?: boolean }) =>
    scanPromotionAssets(
      {
        async folders() {
          if (!(await resolveSafeSubdir(root, [ASSET_LIBRARY], false))) return null
          return fs.readDir(libraryPath, { showHiddenFiles: selection?.includeFiles })
        },
        async items(folder) {
          return fs.readDir(await directory(folder), { showHiddenFiles: true })
        },
        metadata,
        inspect,
        text,
        warnings,
      },
      selection,
    )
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
    async function save(
      folder: string,
      content: string,
      hash: string | null,
      name = FEATURE_DOCUMENT,
    ) {
      const path = await file(folder, name)
      // Preserve the exact Markdown. This document does not own a sibling .assets manifest.
      const result = await fs.saveTaskMarkdown(path, content, hash)
      if (result.status === 'conflict' || result.snapshot.content !== content)
        throw Error('文档已在其他位置修改，请保留草稿并刷新后核对。')
      return { savedHash: result.snapshot.hash }
    }
    async function mutate(cmd: Exclude<Command, { action: 'scan' }>) {
      current()
      const { folder } = cmd
      if (cmd.action === 'import') {
        fs.assertPickedFiles(workspacePath, cmd.paths)
        for (const path of cmd.paths)
          if (!assetNameSchema.safeParse(basename(path)).success) throw Error('素材名称无效')
      }
      if (cmd.action === 'create' || (cmd.action === 'import' && !folder)) {
        if (!(await resolveSafeSubdir(root, [ASSET_LIBRARY], false))) await fs.mkdir(libraryPath)
        if (!(await resolveSafeSubdir(root, [ASSET_LIBRARY], false)))
          throw Error('素材库目录已变化')
      }
      if (cmd.action === 'create') {
        await fs.mkdir(join(libraryPath, folder), false)
        await save(folder, featureTemplate(folder), null)
        return
      }
      const target = await directory(folder)
      if (cmd.action === 'save') return save(folder, cmd.content, cmd.expectedHash, cmd.name)
      if (cmd.action === 'import') {
        const paths = [...new Set(cmd.paths)]
        const copies = await fs.importPickedFiles(workspacePath, target, paths)
        warnings.push(...copies.errors)
        return { importedPaths: copies.copied.map((copy) => copy.destinationPath) }
      }
      const verify = async () => {
        const asset = await inspect(folder, cmd.name)
        if (asset.revision !== cmd.revision) throw Error(changed)
        return asset.path
      }
      await verify()
      if (cmd.action === 'trash') {
        if (!(await confirmTrash(relativeAssetPath(cmd)))) return { trashed: false }
        const targetPath = await verify()
        current()
        await fs.trashPath({ workspacePath, targetPath })
        return { trashed: true }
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
    const outcome = await withFeatureLock(join(root, ASSET_LIBRARY), () => mutate(command))
    current()
    return { success: true, warnings, ...outcome }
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
