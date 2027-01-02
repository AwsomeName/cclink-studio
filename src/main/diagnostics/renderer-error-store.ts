import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  RENDERER_ERROR_MAX_ENTRIES,
  parseRendererErrorInput,
  type RendererErrorEntry,
  type RendererErrorInput,
} from '../../shared/renderer-errors'

const ERROR_FILE = 'renderer-errors.json'

interface RendererErrorStoreOptions {
  userDataPath: string
  appVersion: string
  now?: () => Date
}

function isEntry(value: unknown): value is RendererErrorEntry {
  try {
    parseRendererErrorInput(value)
  } catch {
    return false
  }
  const entry = value as Partial<RendererErrorEntry>
  return (
    typeof entry.firstAt === 'string' &&
    typeof entry.lastAt === 'string' &&
    typeof entry.appVersion === 'string' &&
    Number.isInteger(entry.count)
  )
}

/** 最近的界面崩溃，跨重新加载、重启和更新保留。 */
export class RendererErrorStore {
  private readonly filePath: string
  private readonly now: () => Date
  private entries: RendererErrorEntry[]

  constructor(private readonly options: RendererErrorStoreOptions) {
    this.filePath = join(options.userDataPath, ERROR_FILE)
    this.now = options.now ?? (() => new Date())
    this.entries = this.load()
  }

  record(input: RendererErrorInput): void {
    const error = parseRendererErrorInput(input)
    const { appVersion } = this.options
    const at = this.now().toISOString()
    // 点「重试」会反复触发同一个错误；合并计数，别把其他崩溃挤掉。
    const same = this.entries.find(
      (entry) =>
        entry.kind === error.kind &&
        entry.area === error.area &&
        entry.message === error.message &&
        entry.componentStack === error.componentStack &&
        entry.appVersion === appVersion,
    )
    this.entries = [
      ...this.entries.filter((entry) => entry !== same),
      {
        ...error,
        firstAt: same?.firstAt ?? at,
        lastAt: at,
        count: (same?.count ?? 0) + 1,
        appVersion,
      },
    ].slice(-RENDERER_ERROR_MAX_ENTRIES)
    this.persist()
  }

  list(): RendererErrorEntry[] {
    return [...this.entries]
  }

  private load(): RendererErrorEntry[] {
    try {
      const stored: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'))
      return Array.isArray(stored) ? stored.filter(isEntry).slice(-RENDERER_ERROR_MAX_ENTRIES) : []
    } catch {
      return []
    }
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const tmp = `${this.filePath}.tmp`
      // 同步写：用户看到白屏后可能立刻强制退出。
      writeFileSync(tmp, JSON.stringify(this.entries), { mode: 0o600 })
      renameSync(tmp, this.filePath)
    } catch (error) {
      console.warn('[RendererErrors] 界面崩溃记录写入失败:', error)
    }
  }
}

let activeStore: RendererErrorStore | null = null

export function initRendererErrorStore(options: RendererErrorStoreOptions): RendererErrorStore {
  activeStore ??= new RendererErrorStore(options)
  return activeStore
}

export function getRendererErrorStore(): RendererErrorStore | null {
  return activeStore
}
