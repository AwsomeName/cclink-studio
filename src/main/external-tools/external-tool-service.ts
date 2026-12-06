import { homedir } from 'node:os'
import {
  EXTERNAL_TOOL_IDS,
  type ExternalToolId,
  type ExternalToolStatus,
} from '../../shared/external-tools'

export interface ExternalToolProbeResult {
  state: 'ready' | 'missing' | 'unusable'
  path?: string | null
  version?: string | null
  detail?: string | null
}

export type ExternalToolProbe = (signal: AbortSignal) => Promise<ExternalToolProbeResult>

export interface ExternalToolServiceOptions {
  probes: Record<ExternalToolId, ExternalToolProbe>
  /** Opens a system file dialog and saves the chosen executable; null when cancelled. */
  choosePath?: (toolId: ExternalToolId) => Promise<string | null>
  openWebsite: (toolId: ExternalToolId) => Promise<void>
  now?: () => number
  timeoutMs?: number
  home?: string
}

/**
 * The one owner of "is this third-party program installed here": it only runs each tool's
 * existing detector and remembers the last answer. It never downloads or installs anything.
 */
export class ExternalToolService {
  private readonly statuses = new Map<ExternalToolId, ExternalToolStatus>()
  private readonly inFlight = new Map<ExternalToolId, Promise<ExternalToolStatus>>()
  private readonly now: () => number
  private readonly timeoutMs: number
  private readonly home: string

  constructor(private readonly options: ExternalToolServiceOptions) {
    this.now = options.now ?? Date.now
    this.timeoutMs = options.timeoutMs ?? 45_000
    this.home = options.home ?? homedir()
  }

  /** Last known status of every tool; tools never checked are detected now. */
  async list(): Promise<ExternalToolStatus[]> {
    return Promise.all(
      EXTERNAL_TOOL_IDS.map(
        (id) => this.statuses.get(id) ?? this.inFlight.get(id) ?? this.check(id),
      ),
    )
  }

  check(id: ExternalToolId): Promise<ExternalToolStatus> {
    const running = this.inFlight.get(id)
    if (running) return running
    const probe = this.probe(id).finally(() => this.inFlight.delete(id))
    this.inFlight.set(id, probe)
    return probe
  }

  async choosePath(id: ExternalToolId): Promise<ExternalToolStatus | null> {
    if (!this.options.choosePath) throw new Error('这个工具不支持手动选择路径')
    const chosen = await this.options.choosePath(id)
    return chosen === null ? null : this.check(id)
  }

  openWebsite(id: ExternalToolId): Promise<void> {
    return this.options.openWebsite(id)
  }

  private async probe(id: ExternalToolId): Promise<ExternalToolStatus> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let result: ExternalToolProbeResult
    try {
      result = await Promise.race([
        this.options.probes[id](controller.signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            // Settle as a timeout first; aborting then stops the probe's child process.
            reject(new Error(`检测超过 ${Math.round(this.timeoutMs / 1000)} 秒未完成`))
            controller.abort()
          }, this.timeoutMs)
        }),
      ])
    } catch (error) {
      result = { state: 'unusable', detail: error instanceof Error ? error.message : String(error) }
    } finally {
      if (timer) clearTimeout(timer)
    }
    const status: ExternalToolStatus = {
      id,
      state: result.state,
      path: result.path ? this.displayPath(result.path) : null,
      version: result.version?.trim().slice(0, 120) || null,
      detail: result.detail ? this.displayPath(result.detail).slice(0, 400) : null,
      checkedAt: this.now(),
    }
    this.statuses.set(id, status)
    return status
  }

  /** Paths are shown as `~/...` so screenshots and diagnostics don't carry the user name. */
  private displayPath(text: string): string {
    return this.home && this.home !== '/' ? text.split(this.home).join('~') : text
  }
}
