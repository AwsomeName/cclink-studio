import {
  assetKind,
  assetMetadataSchema,
  assetNameSchema,
  ASSET_LIBRARY,
  ASSET_METADATA,
  FEATURE_DOCUMENT,
} from '../../shared/promotion-assets'
import { manuscriptRoot, writingFiles, writingIndexSchema } from '../../shared/promotion-writing'
import { topicPlanSchema } from '../../shared/promotion-topics'
import { planPath, indexPath, generationBase } from '../../shared/promotion-remote'
import type { ChangeFile } from '../../shared/ipc/project-change'

export function isPromotionFile({ path, binary, generation, hash }: Omit<ChangeFile, 'original'>) {
  if (path === planPath) return !binary && !!hash
  if (generation) return false
  if (path === indexPath) return !binary && !!hash
  const parts = path.split('/')
  const name = parts.pop()!
  const root = parts.shift()
  if (!parts.every((part) => assetNameSchema.safeParse(part).success)) return false
  const library = root === ASSET_LIBRARY && parts.length === 1
  if (!library && !(root === manuscriptRoot && parts.length === 2)) return false
  if (binary || hash === null) return assetNameSchema.safeParse(name).success && !!assetKind(name)
  return library
    ? name === FEATURE_DOCUMENT || name === ASSET_METADATA
    : name === writingFiles.body || name === writingFiles.outline
}

// Generated fields have no value before the turn. Validate their shape and
// compare the canonical hash of all other fields, including unrelated rows.
export function promotionContent(
  { path, generation }: Omit<ChangeFile, 'original'>,
  bytes: Buffer,
) {
  if (path === planPath) {
    const plan = topicPlanSchema.parse(JSON.parse(bytes.toString()))
    if (!generation) return JSON.stringify(plan)
    const fresh = plan.candidates.filter(
      (c) => !generation.feature || c.feature === generation.feature,
    )
    if (
      !fresh.length ||
      fresh.length > 5 ||
      !plan.summary.trim() ||
      fresh.some(
        (c) =>
          !c.angle.trim() ||
          !c.reason.trim() ||
          !c.platforms.length ||
          plan.scheduled.some((t) => t.title === c.title),
      )
    )
      throw Error('生成结果与预期不符')
    return JSON.stringify(generationBase(plan, generation.feature))
  }
  if (path === indexPath)
    return JSON.stringify(writingIndexSchema.parse(JSON.parse(bytes.toString())))
  if (path.endsWith('/' + ASSET_METADATA))
    return JSON.stringify(assetMetadataSchema.parse(JSON.parse(bytes.toString())))
  return bytes
}
