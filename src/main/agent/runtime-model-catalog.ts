import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import {
  AGENT_MODEL_ID_PATTERN,
  type AgentRuntimeModelCatalog,
  type AgentRuntimeModelOption,
  type LocalModelRuntimeKey,
} from '../../shared/agent-model'
import { agyModelPool } from '../agent-core/backends/agy-backend'
import { CodexAppServer } from '../agent-core/backends/codex-app-server'
import {
  AGY_PROFILE,
  buildAcpEnvironment,
  resolveAcpExecutable,
} from '../agent-core/backends/local-acp-backend'
import { withClaudeControlQuery } from '../agent-core/runtime/claude-control-query'
import {
  buildClaudeProcessEnvironment,
  buildOwnLoginClaudeEnvironment,
  prepareClaudeConfigDirectory,
} from '../agent-core/runtime/claude-process-environment'
import type { ClaudeModelInfo, ClaudeTransport } from '../agent-core/runtime/claude-transport-types'
import { detectLocalClaudeForOwnLogin } from './claude-code-detector'

const execFileAsync = promisify(execFile)

const CACHE_TTL_MS = 5 * 60_000
const AGY_PROBE_TIMEOUT_MS = 25_000
const CODEX_PROBE_TIMEOUT_MS = 15_000
const CLAUDE_PROBE_TIMEOUT_MS = 15_000

const ANSI_ESCAPE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g

export interface RuntimeModelCatalogDeps {
  getClaudeConfig?: () => {
    claudeCodePath?: string
    claudeConfigDir?: string
    apiBaseUrl?: string
    apiKey?: string
    modelName?: string
    provider?: string
  }
  claudeTransport?: ClaudeTransport
  probeAgy?: (signal: AbortSignal) => Promise<AgentRuntimeModelCatalog>
  probeCodex?: (signal: AbortSignal) => Promise<AgentRuntimeModelCatalog>
  probeClaude?: (
    lane: 'claude-local' | 'claude-code',
    signal: AbortSignal,
  ) => Promise<AgentRuntimeModelCatalog>
  now?: () => number
}

/** Parses `agy models` stdout into validated options grouped by quota pool. */
export function parseAgyModelsOutput(stdout: string): AgentRuntimeModelOption[] {
  const cleaned = stdout.replace(ANSI_ESCAPE, '')
  const seen = new Set<string>()
  const options: AgentRuntimeModelOption[] = []

  for (const rawLine of cleaned.split(/\r?\n/)) {
    // Spinner frames often overwrite the same line using '\r'; keep the final segment.
    const line = (rawLine.split('\r').pop() ?? '').trim()
    if (!line || /fetching available models/i.test(line) || /sign in/i.test(line)) continue
    const match = line.match(/^(\S+)(?:\t+|\s{2,})(.+)$/)
    if (!match) continue
    const id = match[1].trim()
    const displayName = match[2].trim()
    if (!AGENT_MODEL_ID_PATTERN.test(id) || seen.has(id)) continue
    seen.add(id)
    const pool = agyModelPool(id)
    options.push({
      id,
      displayName: displayName || id,
      group: pool === 'gemini' ? 'Gemini 系列' : 'Claude / GPT 系列',
      pool,
    })
  }
  return options
}

/** Parses Codex app-server `model/list` payload into normalized model options. */
export function parseCodexModelsResult(result: unknown): {
  models: AgentRuntimeModelOption[]
  defaultModelId: string | null
} {
  const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : {}
  const rows = Array.isArray(record.data)
    ? record.data
    : Array.isArray(record.models)
      ? record.models
      : []
  const seen = new Set<string>()
  const models: AgentRuntimeModelOption[] = []
  let defaultModelId: string | null = null

  for (const item of rows) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    if (entry.hidden === true) continue
    const rawId =
      typeof entry.model === 'string' && entry.model.trim()
        ? entry.model.trim()
        : typeof entry.id === 'string' && entry.id.trim()
          ? entry.id.trim()
          : ''
    if (!rawId || !AGENT_MODEL_ID_PATTERN.test(rawId) || seen.has(rawId)) continue
    seen.add(rawId)
    const displayName =
      typeof entry.displayName === 'string' && entry.displayName.trim()
        ? entry.displayName.trim()
        : rawId
    const description =
      typeof entry.description === 'string' && entry.description.trim()
        ? entry.description.trim()
        : undefined
    const isDefault = entry.isDefault === true
    if (isDefault && !defaultModelId) defaultModelId = rawId
    models.push({
      id: rawId,
      displayName,
      description,
      group: 'Codex 可用模型',
      ...(isDefault ? { isDefault: true } : {}),
    })
  }
  return { models, defaultModelId }
}

/** Parses Claude Agent SDK `supportedModels()` entries into normalized model options. */
export function parseClaudeModelsResult(
  rows: readonly ClaudeModelInfo[],
): AgentRuntimeModelOption[] {
  const seen = new Set<string>()
  const models: AgentRuntimeModelOption[] = []
  for (const item of rows) {
    const id = typeof item?.value === 'string' ? item.value.trim() : ''
    if (!id || !AGENT_MODEL_ID_PATTERN.test(id) || seen.has(id)) continue
    seen.add(id)
    const displayName =
      typeof item.displayName === 'string' && item.displayName.trim() ? item.displayName.trim() : id
    const description =
      typeof item.description === 'string' && item.description.trim()
        ? item.description.trim()
        : undefined
    models.push({
      id,
      displayName,
      description,
      group: 'Claude 可用模型',
    })
  }
  return models
}

export class RuntimeModelCatalogService {
  private readonly cache = new Map<LocalModelRuntimeKey, AgentRuntimeModelCatalog>()
  private readonly inflight = new Map<LocalModelRuntimeKey, Promise<AgentRuntimeModelCatalog>>()
  private readonly seq = new Map<LocalModelRuntimeKey, number>()
  private readonly now: () => number

  constructor(private readonly deps: RuntimeModelCatalogDeps = {}) {
    this.now = deps.now ?? Date.now
  }

  async listModels(
    runtimeKey: LocalModelRuntimeKey,
    options?: { force?: boolean },
  ): Promise<AgentRuntimeModelCatalog> {
    const force = options?.force === true
    const cached = this.cache.get(runtimeKey)
    if (
      !force &&
      cached &&
      cached.status === 'ready' &&
      this.now() - cached.fetchedAt < CACHE_TTL_MS
    ) {
      return cached
    }
    const existing = this.inflight.get(runtimeKey)
    if (existing && !force) return existing

    const requestSeq = (this.seq.get(runtimeKey) ?? 0) + 1
    this.seq.set(runtimeKey, requestSeq)
    const task = this.probe(runtimeKey)
      .then((catalog) => {
        if (catalog.status === 'ready' && this.seq.get(runtimeKey) === requestSeq) {
          this.cache.set(runtimeKey, catalog)
        }
        return catalog
      })
      .finally(() => {
        if (this.inflight.get(runtimeKey) === task) this.inflight.delete(runtimeKey)
      })
    this.inflight.set(runtimeKey, task)
    return task
  }

  clearCache(runtimeKey?: LocalModelRuntimeKey): void {
    if (runtimeKey) {
      this.cache.delete(runtimeKey)
      this.seq.set(runtimeKey, (this.seq.get(runtimeKey) ?? 0) + 1)
    } else {
      this.cache.clear()
      for (const key of this.seq.keys()) this.seq.set(key, (this.seq.get(key) ?? 0) + 1)
    }
  }

  private async probe(runtimeKey: LocalModelRuntimeKey): Promise<AgentRuntimeModelCatalog> {
    if (runtimeKey === 'agy') {
      const signal = AbortSignal.timeout(AGY_PROBE_TIMEOUT_MS)
      return this.deps.probeAgy ? this.deps.probeAgy(signal) : this.probeAgy(signal)
    }
    if (runtimeKey === 'codex') {
      const signal = AbortSignal.timeout(CODEX_PROBE_TIMEOUT_MS)
      return this.deps.probeCodex ? this.deps.probeCodex(signal) : this.probeCodex(signal)
    }
    const signal = AbortSignal.timeout(CLAUDE_PROBE_TIMEOUT_MS)
    return this.deps.probeClaude
      ? this.deps.probeClaude(runtimeKey, signal)
      : this.probeClaude(runtimeKey, signal)
  }

  private async probeAgy(signal: AbortSignal): Promise<AgentRuntimeModelCatalog> {
    const fetchedAt = this.now()
    const executable = await resolveAcpExecutable(AGY_PROFILE)
    if (!executable) {
      return {
        runtimeKey: 'agy',
        status: 'unavailable',
        models: [],
        error: '未找到本机 agy，请先安装并在终端运行 agy 登录。',
        fetchedAt,
      }
    }
    try {
      const { stdout, stderr } = await execFileAsync(executable, ['models'], {
        timeout: AGY_PROBE_TIMEOUT_MS,
        signal,
        env: buildAcpEnvironment(),
      })
      const combined = `${stdout}\n${stderr}`
      if (/sign in|not logged in|unauthenticated/i.test(combined)) {
        return {
          runtimeKey: 'agy',
          status: 'unavailable',
          models: [],
          error: 'agy 尚未登录，请在终端运行 agy 完成 Google 登录后刷新。',
          fetchedAt: this.now(),
        }
      }
      const models = parseAgyModelsOutput(stdout)
      if (!models.length) {
        return {
          runtimeKey: 'agy',
          status: 'failed',
          models: [],
          error: 'agy 未返回可用模型列表，请稍后刷新重试。',
          fetchedAt: this.now(),
        }
      }
      return {
        runtimeKey: 'agy',
        status: 'ready',
        models,
        defaultModelId: models[0]?.id ?? null,
        fetchedAt: this.now(),
      }
    } catch (error) {
      return {
        runtimeKey: 'agy',
        status: 'failed',
        models: [],
        error: formatProbeError('获取 agy 模型列表失败', error),
        fetchedAt: this.now(),
      }
    }
  }

  private async probeCodex(signal: AbortSignal): Promise<AgentRuntimeModelCatalog> {
    const server = new CodexAppServer(
      () => {},
      () => {},
      CODEX_PROBE_TIMEOUT_MS,
    )
    const onAbort = () => server.close()
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      signal.throwIfAborted()
      await server.start(tmpdir())
      const result = await server.request('model/list', { limit: 100 })
      const { models, defaultModelId } = parseCodexModelsResult(result)
      if (!models.length) {
        return {
          runtimeKey: 'codex',
          status: 'failed',
          models: [],
          error: 'Codex 未返回可用模型列表，请确认已登录 Codex CLI。',
          fetchedAt: this.now(),
        }
      }
      return {
        runtimeKey: 'codex',
        status: 'ready',
        models,
        defaultModelId,
        fetchedAt: this.now(),
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const unavailable = /未找到|not found|ENOENT|login|auth/i.test(message)
      return {
        runtimeKey: 'codex',
        status: unavailable ? 'unavailable' : 'failed',
        models: [],
        error: formatProbeError('获取 Codex 模型列表失败', error),
        fetchedAt: this.now(),
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      await server.stop().catch(() => {})
    }
  }

  private async probeClaude(
    runtimeKey: 'claude-local' | 'claude-code',
    signal: AbortSignal,
  ): Promise<AgentRuntimeModelCatalog> {
    const fetchedAt = this.now()
    const cfg = this.deps.getClaudeConfig?.() ?? {}
    const ownLogin = runtimeKey === 'claude-local'

    let executablePath = ownLogin ? undefined : cfg.claudeCodePath
    if (ownLogin) {
      const detected = await detectLocalClaudeForOwnLogin().catch(() => ({
        installed: false,
        path: null,
        error: '检测本机 Claude Code 失败',
      }))
      executablePath = detected.path ?? undefined
      if (!executablePath) {
        return {
          runtimeKey,
          status: 'unavailable',
          models: [],
          error: detected.error || '未找到本机 Claude Code，请先安装并登录。',
          fetchedAt: this.now(),
        }
      }
    } else if (!executablePath) {
      return {
        runtimeKey,
        status: 'unavailable',
        models: [],
        error: 'Studio 内置 Claude Runtime 尚未就绪。',
        fetchedAt,
      }
    }

    // Third-party Anthropic-compatible providers (e.g. GLM/DeepSeek/Qwen) cannot use
    // Anthropic's built-in Claude model catalog returned by Claude Code CLI, and may be
    // backed by a ModelConnection without a legacy Studio apiKey.
    if (!ownLogin && cfg.provider && cfg.provider !== 'anthropic') {
      const configured = cfg.modelName?.trim()
      if (configured && AGENT_MODEL_ID_PATTERN.test(configured)) {
        return {
          runtimeKey,
          status: 'ready',
          models: [
            { id: configured, displayName: configured, group: '当前配置模型', isDefault: true },
          ],
          defaultModelId: configured,
          fetchedAt,
        }
      }
      return {
        runtimeKey,
        status: 'unavailable',
        models: [],
        error: '当前自定义模型服务未配置模型名称，请先在设置中填写。',
        fetchedAt,
      }
    }

    if (!ownLogin && !cfg.apiKey?.trim()) {
      return {
        runtimeKey,
        status: 'unavailable',
        models: [],
        error: '请先在设置中配置 Studio Claude API Key。',
        fetchedAt,
      }
    }

    try {
      const configDir = ownLogin ? undefined : cfg.claudeConfigDir || tmpdir()
      if (!ownLogin && configDir) prepareClaudeConfigDirectory(configDir)
      const env = ownLogin
        ? buildOwnLoginClaudeEnvironment()
        : buildClaudeProcessEnvironment({
            configDir: configDir!,
            apiBaseUrl: cfg.apiBaseUrl,
            apiKey: cfg.apiKey,
          })
      const rawModels = await withClaudeControlQuery(
        {
          lane: ownLogin ? 'own-login' : 'studio-api-key',
          executablePath,
          env,
          settings: { skillOverrides: { loop: 'off' } },
        },
        signal,
        (probe) => probe.supportedModels(),
        this.deps.claudeTransport,
      )
      const models = parseClaudeModelsResult(rawModels)
      if (
        !models.length &&
        !ownLogin &&
        cfg.modelName &&
        AGENT_MODEL_ID_PATTERN.test(cfg.modelName.trim())
      ) {
        const configured = cfg.modelName.trim()
        return {
          runtimeKey,
          status: 'ready',
          models: [
            { id: configured, displayName: configured, group: '当前配置模型', isDefault: true },
          ],
          defaultModelId: configured,
          fetchedAt: this.now(),
        }
      }
      if (!models.length) {
        return {
          runtimeKey,
          status: 'failed',
          models: [],
          error: 'Claude Code 未返回可用模型列表，请稍后刷新重试。',
          fetchedAt: this.now(),
        }
      }
      return {
        runtimeKey,
        status: 'ready',
        models,
        defaultModelId:
          !ownLogin && cfg.modelName?.trim() ? cfg.modelName.trim() : (models[0]?.id ?? null),
        fetchedAt: this.now(),
      }
    } catch (error) {
      // Studio Key with third-party Anthropic-compatible providers (e.g. GLM/DeepSeek)
      // may not expose supportedModels(); keep their configured model usable.
      if (!ownLogin && cfg.modelName && AGENT_MODEL_ID_PATTERN.test(cfg.modelName.trim())) {
        const configured = cfg.modelName.trim()
        return {
          runtimeKey,
          status: 'ready',
          models: [
            { id: configured, displayName: configured, group: '当前配置模型', isDefault: true },
          ],
          defaultModelId: configured,
          fetchedAt: this.now(),
        }
      }
      return {
        runtimeKey,
        status: 'failed',
        models: [],
        error: formatProbeError('获取 Claude 模型列表失败', error),
        fetchedAt: this.now(),
      }
    }
  }
}

function formatProbeError(prefix: string, error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error)
  if (/timeout|aborted/i.test(detail)) return `${prefix}：请求超时，请检查网络或登录后刷新。`
  return `${prefix}：${detail}`
}
