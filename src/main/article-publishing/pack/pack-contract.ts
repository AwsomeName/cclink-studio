import { z } from 'zod'
import type { PublishingPlatformId } from '../publishing-page-types'
import type { PlatformPublishingAdapter, PublicationReceipt } from '../publishing-platform-contract'

export const OFFICIAL_PUBLISHING_PACK_ID = 'cclink-article-publishing-official-pack' as const
export const OFFICIAL_PUBLISHING_PACK_API_VERSION = 1 as const
export const OFFICIAL_PUBLISHING_PACK_SCHEMA_VERSION = 1 as const

const PLATFORM_ID_VALUES: readonly [PublishingPlatformId, ...PublishingPlatformId[]] = [
  'csdn',
  'zhihu',
  'juejin',
  'xiaohongshu',
  'jike',
  'weibo',
  'toutiao',
  'bilibili',
]

export const officialPublishingPackManifestSchema = z
  .object({
    schemaVersion: z.literal(OFFICIAL_PUBLISHING_PACK_SCHEMA_VERSION),
    packId: z.literal(OFFICIAL_PUBLISHING_PACK_ID),
    version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u),
    apiVersion: z.number().int().positive(),
    minHostVersion: z
      .string()
      .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u)
      .optional(),
    platforms: z.array(z.enum(PLATFORM_ID_VALUES)).min(1),
    entry: z.string().min(1),
    entrySha256: z.string().regex(/^[0-9a-f]{64}$/u),
    builtAt: z.string().min(1),
    keyId: z.string().min(1),
  })
  .strict()

export type OfficialPublishingPackManifest = z.infer<typeof officialPublishingPackManifestSchema>

export type OfficialPublishingPackErrorCode =
  | 'missing-manifest'
  | 'missing-signature'
  | 'invalid-manifest'
  | 'untrusted-key'
  | 'revoked-key'
  | 'invalid-signature'
  | 'incompatible-api'
  | 'incompatible-host'
  | 'revoked-version'
  | 'invalid-entry-path'
  | 'missing-entry'
  | 'hash-mismatch'
  | 'load-failed'
  | 'invalid-exports'

export interface LoadedOfficialPublishingPack {
  readonly manifest: OfficialPublishingPackManifest
  readonly adapters: Readonly<
    Partial<Record<PublishingPlatformId, PlatformPublishingAdapter<PublicationReceipt>>>
  >
  readonly verifiedAt: string
  readonly sourceDir: string
}

export type LoadOfficialPublishingPackResult =
  | { readonly ok: true; readonly pack: LoadedOfficialPublishingPack }
  | {
      readonly ok: false
      readonly code: OfficialPublishingPackErrorCode
      readonly message: string
    }

export interface OfficialPublishingPackVerifyOptions {
  /** Map of keyId -> Ed25519 SPKI public key PEM. */
  readonly trustedPublicKeys: Readonly<Record<string, string>>
  readonly revokedKeyIds?: ReadonlySet<string>
  readonly revokedVersions?: ReadonlySet<string>
  readonly hostVersion?: string
}
