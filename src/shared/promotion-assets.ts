import { z } from 'zod'
import { fsPathSchema } from './ipc/fs-schema'
import { MAX_PASTE_FILES } from './local-open'

export const ASSET_LIBRARY = '宣发素材库'
export const FEATURE_DOCUMENT = '功能说明.md'
export const ASSET_METADATA = '.assets-meta.json'
export const ASSET_EXTENSIONS = {
  image: ['png', 'jpg', 'jpeg', 'webp', 'svg'],
  gif: ['gif'],
  video: ['mp4', 'webm', 'mov'],
}
export type AssetKind = keyof typeof ASSET_EXTENSIONS

export type PromotionAssetSummary = {
  name: string
  available: Record<AssetKind, number>
  outdatedCount: number
  metadataError?: string
}

export function assetKind(name: string): AssetKind | undefined {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  if (name.lastIndexOf('.') < 1) return
  return (Object.keys(ASSET_EXTENSIONS) as AssetKind[]).find((kind) =>
    ASSET_EXTENSIONS[kind].includes(extension),
  )
}

export const assetNameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(
    (name) =>
      !name.startsWith('.') &&
      name === name.trim() &&
      !name.endsWith('.') &&
      !/[/\\:*?"<>|\p{Cc}]/u.test(name) &&
      !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name),
    '请填写有效的单层文件夹或文件名',
  )
const mediaName = assetNameSchema.refine((name) => !!assetKind(name), '不支持此素材格式')
const folder = assetNameSchema
const revision = z.string().min(1).max(128)
export const assetMetadataSchema = z.strictObject({
  version: z.literal(1),
  outdated: z.array(z.strictObject({ name: mediaName, revision })),
})
export const promotionAssetsInputSchema = z.strictObject({
  workspacePath: fsPathSchema,
  command: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('scan'), folder: folder.optional() }),
    z.strictObject({ action: z.literal('create'), folder }),
    z.strictObject({
      action: z.literal('save'),
      folder,
      content: z.string().max(1024 * 1024),
      expectedHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .nullable(),
    }),
    z.strictObject({
      action: z.literal('import'),
      folder,
      paths: z.array(fsPathSchema).min(1).max(MAX_PASTE_FILES),
    }),
    z.strictObject({
      action: z.literal('mark'),
      folder,
      name: mediaName,
      revision,
      outdated: z.boolean(),
    }),
    z.strictObject({ action: z.literal('trash'), folder, name: mediaName, revision }),
  ]),
})

const folderSummary = z.object({
  name: folder,
  counts: z.object({ image: z.number(), gif: z.number(), video: z.number() }),
  outdatedCount: z.number().int().positive().optional(),
})
const asset = z.object({
  name: mediaName,
  kind: z.enum(['image', 'gif', 'video']),
  path: fsPathSchema,
  size: z.number(),
  lastModified: z.number().optional(),
  revision,
  outdated: z.boolean(),
})
const library = z.object({
  folders: z.array(folderSummary),
  unreadableFolders: z.array(folder).optional(),
  selected: z
    .object({
      folder,
      assets: z.array(asset),
      document: z.object({ content: z.string(), hash: z.string() }).nullable(),
      documentError: z.string().optional(),
      metadataError: z.string().optional(),
    })
    .nullable(),
})
export const promotionAssetsResultSchema = z.discriminatedUnion('success', [
  z.object({
    success: z.literal(true),
    library: library.optional(),
    warnings: z.array(z.string()),
  }),
  z.object({
    success: z.literal(false),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
])
export type PromotionAssetsInput = z.infer<typeof promotionAssetsInputSchema>
export type PromotionAssetsResult = z.infer<typeof promotionAssetsResultSchema>
export type PromotionLibrary = z.infer<typeof library>
export type PromotionAsset = z.infer<typeof asset>

export function featureTemplate(name: string) {
  return `# ${name}\n\n## 核心卖点\n- \n\n## 宣发红线\n- \n`
}

export const metadataProblem =
  '无法读取 .assets-meta.json，过期状态未知。请修复或移走该文件后刷新。'
type AssetEntry = { type: string; name: string; extension?: string; symbolicLink?: unknown }
type Selected = NonNullable<PromotionLibrary['selected']>
export async function scanPromotionAssets(
  {
    folders,
    items: readItems,
    metadata,
    inspect,
    text,
    warnings,
  }: {
    folders(): Promise<AssetEntry[] | null>
    items(folder: string): Promise<AssetEntry[]>
    metadata(
      folder: string,
      items: AssetEntry[],
    ): Promise<{ outdated: { name: string; revision: string }[] }>
    inspect(
      folder: string,
      name: string,
      marked?: string,
    ): Promise<Omit<PromotionAsset, 'kind' | 'outdated'>>
    text(folder: string, name: string): Promise<{ content: string; hash: string } | null>
    warnings: string[]
  },
  selection?: { folder?: string },
) {
  const result: PromotionLibrary = { folders: [], selected: null }
  const summaries: PromotionAssetSummary[] = []
  const list = await folders()
  if (!list) return { library: result, summaries, exists: false }
  const entries = list.filter(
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
      const items = await readItems(folder)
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
            const asset = await inspect(folder, item.name, marked.get(item.name))
            outdated = marked.get(item.name) === asset.revision
            if (outdated) outdatedCount++
            if (selected === entry) assets.push({ ...asset, kind, outdated })
          } catch (error) {
            warnings.push(
              `${item.name} · ${error instanceof Error ? error.message : String(error)}`,
            )
            continue
          }
        }
        counts[kind]++
        if (!outdated && !metadataError) available[kind]++
      }
    } catch (error) {
      result.unreadableFolders ??= []
      result.unreadableFolders.push(folder)
      warnings.push(`${folder} · ${error instanceof Error ? error.message : String(error)}`)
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
      detail.documentError = error instanceof Error ? error.message : String(error)
    }
    if (metadataError) detail.metadataError = metadataError
    result.selected = detail
  }
  return { library: result, summaries, exists: true }
}
