import { access, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { OfficialPublishingPackVerifyOptions } from './pack-contract'
import type { OfficialPublishingPackManager } from './pack-manager'

/**
 * Trusted Ed25519 SPKI public keys for official closed-source adapter packs.
 * Populated when formal release signing keys are provisioned (supports multi-key rotation).
 */
export const OFFICIAL_PUBLISHING_PACK_PUBLIC_KEYS: Readonly<Record<string, string>> = {}

export const DEFAULT_OFFICIAL_PACK_SUBPATH = ['official-packs', 'article-publishing'] as const

export interface ResolveOfficialPackDirInput {
  readonly userDataPath: string
  readonly env?: Readonly<Record<string, string | undefined>>
}

export function resolveOfficialPackDir(input: ResolveOfficialPackDirInput): {
  readonly dir: string
  readonly explicit: boolean
} {
  const override = input.env?.CCLINK_ARTICLE_PUBLISHING_PACK_DIR?.trim()
  if (override) {
    return { dir: resolve(override), explicit: true }
  }
  return {
    dir: join(input.userDataPath, ...DEFAULT_OFFICIAL_PACK_SUBPATH),
    explicit: false,
  }
}

export interface ResolveTrustedPublicKeysInput {
  readonly isPackaged: boolean
  readonly hostVersion?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly basePublicKeys?: Readonly<Record<string, string>>
}

/**
 * Builds verification options for OfficialPublishingPackManager.
 * Dev public key override via CCLINK_ARTICLE_PUBLISHING_PACK_DEV_PUBKEY_PATH is strictly
 * ignored when isPackaged === true so production builds only trust embedded official keys.
 */
export async function resolveOfficialPackVerifyOptions(
  input: ResolveTrustedPublicKeysInput,
): Promise<OfficialPublishingPackVerifyOptions> {
  const trustedPublicKeys: Record<string, string> = {
    ...(input.basePublicKeys ?? OFFICIAL_PUBLISHING_PACK_PUBLIC_KEYS),
  }
  const devPubKeyPath = input.env?.CCLINK_ARTICLE_PUBLISHING_PACK_DEV_PUBKEY_PATH?.trim()
  if (!input.isPackaged && devPubKeyPath) {
    try {
      const keyId =
        input.env?.CCLINK_ARTICLE_PUBLISHING_PACK_DEV_KEY_ID?.trim() || 'dev-ephemeral-1'
      trustedPublicKeys[keyId] = await readFile(resolve(devPubKeyPath), 'utf8')
    } catch {
      // Unreadable dev key file degrades cleanly to untrusted-key during verification.
    }
  }
  return {
    trustedPublicKeys,
    hostVersion: input.hostVersion,
  }
}

export interface BootstrapOfficialPublishingPackInput {
  readonly manager: OfficialPublishingPackManager
  readonly userDataPath: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly log?: (message: string) => void
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

/**
 * Non-blocking startup loader for the external official adapter pack.
 * Never throws; if no pack exists in the default userData path, quietly keeps fallback state.
 */
export async function bootstrapOfficialPublishingPack(
  input: BootstrapOfficialPublishingPackInput,
): Promise<void> {
  const log = input.log ?? ((msg: string) => console.log(msg))
  const { dir, explicit } = resolveOfficialPackDir({
    userDataPath: input.userDataPath,
    env: input.env,
  })
  if (!explicit && !(await fileExists(join(dir, 'manifest.json')))) {
    return
  }
  const result = await input.manager.loadOrStageFromDir(dir)
  if (result.ok) {
    log(
      `[ArticlePublishingPack] 已加载外置官方适配包 v${result.version}（${result.applied ? '已生效' : '已暂存待空闲切换'}）`,
    )
    return
  }
  const status = input.manager.getStatus()
  log(
    `[ArticlePublishingPack] 外置官方适配包未启用（${result.code}）：${result.message}；当前来源=${status.source}`,
  )
}
