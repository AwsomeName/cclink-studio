import type { PublishingAdapterRegistry } from '../publishing-adapter'
import type { PublishingPlatformId } from '../publishing-page-types'
import type {
  LoadedOfficialPublishingPack,
  LoadOfficialPublishingPackResult,
  OfficialPublishingPackErrorCode,
  OfficialPublishingPackManifest,
  OfficialPublishingPackVerifyOptions,
} from './pack-contract'
import { verifyAndLoadOfficialPackFromDir } from './pack-loader'

export interface OfficialPublishingPackStatusSnapshot {
  readonly source: 'builtin' | 'external-pack' | 'none'
  readonly availablePlatforms: readonly PublishingPlatformId[]
  readonly activeManifest: OfficialPublishingPackManifest | null
  readonly pendingVersion: string | null
  readonly lastError: {
    readonly code: OfficialPublishingPackErrorCode
    readonly message: string
    readonly at: string
  } | null
}

export interface OfficialPublishingPackManagerOptions {
  readonly registry: PublishingAdapterRegistry
  readonly verifyOptions: OfficialPublishingPackVerifyOptions
  /** Must return true whenever any article-publishing task/run is active. */
  readonly isBusy: () => boolean
}

/**
 * Coordinates verified official adapter pack loading and idle-only switching.
 * Never hot-swaps adapters while a publishing task is running, and never throws
 * on missing/corrupt packs so Studio starts cleanly and historical affairs stay readable.
 */
export class OfficialPublishingPackManager {
  private activePack: LoadedOfficialPublishingPack | null = null
  private pendingPack: LoadedOfficialPublishingPack | null = null
  private lastError: OfficialPublishingPackStatusSnapshot['lastError'] = null

  constructor(private readonly options: OfficialPublishingPackManagerOptions) {}

  getStatus(): OfficialPublishingPackStatusSnapshot {
    const source = this.activePack
      ? 'external-pack'
      : this.options.registry.hasBuiltinFallback()
        ? 'builtin'
        : 'none'
    return {
      source,
      availablePlatforms: this.options.registry.getAvailablePlatformIds(),
      activeManifest: this.activePack?.manifest ?? null,
      pendingVersion: this.pendingPack?.manifest.version ?? null,
      lastError: this.lastError,
    }
  }

  /**
   * Verifies and loads an external official pack from disk.
   * - If idle: activates immediately in the shared PublishingAdapterRegistry.
   * - If busy: stages the verified pack in memory until applyPendingIfIdle() is called.
   * - If verification fails: preserves current active adapters and records lastError.
   */
  async loadOrStageFromDir(packDir: string): Promise<
    | { readonly ok: true; readonly applied: boolean; readonly version: string }
    | {
        readonly ok: false
        readonly code: OfficialPublishingPackErrorCode
        readonly message: string
      }
  > {
    const result: LoadOfficialPublishingPackResult = await verifyAndLoadOfficialPackFromDir(
      packDir,
      this.options.verifyOptions,
    )
    if (!result.ok) {
      this.lastError = {
        code: result.code,
        message: result.message,
        at: new Date().toISOString(),
      }
      return result
    }

    this.lastError = null
    if (this.options.isBusy()) {
      this.pendingPack = result.pack
      return { ok: true, applied: false, version: result.pack.manifest.version }
    }

    this.activate(result.pack)
    return { ok: true, applied: true, version: result.pack.manifest.version }
  }

  /**
   * Applies a previously staged verified pack only when no publishing task is active.
   */
  applyPendingIfIdle(): boolean {
    if (!this.pendingPack || this.options.isBusy()) return false
    const next = this.pendingPack
    this.pendingPack = null
    this.activate(next)
    return true
  }

  /**
   * Clears external pack override when idle (falls back to built-in adapters).
   */
  unloadExternalPackIfIdle(): boolean {
    if (!this.activePack || this.options.isBusy()) return false
    this.activePack = null
    this.pendingPack = null
    this.options.registry.clearExternalPackAdapters()
    return true
  }

  private activate(pack: LoadedOfficialPublishingPack): void {
    this.activePack = pack
    this.pendingPack = null
    this.options.registry.setExternalPackAdapters(pack.adapters)
  }
}
