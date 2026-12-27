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
