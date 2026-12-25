import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  OPEN_CODE_KEY,
  openCodeActionSchema,
  type OpenCodeAction,
  type OpenCodeStatus,
  type OpenCodeSettings,
} from '../../shared/opencode'
import type { CredentialService } from '../credentials/credential-service'
import { activeRelease, installOpenCode, program, releases, verifyBinary } from './opencode-install'

export async function verifiedModels(key: string) {
  const response = await fetch('https://api.openai.com/v1/models', {
    headers: { Authorization: 'Bearer ' + key },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  }).catch(() => {
    throw Error('连接 OpenAI 失败，请检查网络或代理后重试')
  })
  if (!response.ok) {
    if (response.status === 401) throw Error('OpenAI 拒绝此密钥，请检查项目 API Key')
    if (response.status === 403) throw Error('请检查项目的模型列表读取权限')
    if (response.status === 429) throw Error('OpenAI 请求受限，请稍后重试')
    throw Error('验证失败 HTTP ' + response.status)
  }
  const data = (await response.json()) as { data?: { id: string }[] }
  const models = data.data
    ?.map((row) => row.id)
    .filter((id) => /^gpt-5(?:\.\d+)?(?:-mini|-nano)?$/.test(id))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
  if (!models?.length) throw Error('当前项目未返回支持的 GPT-5 系列模型')
  return models
}

import { type ModelSelection, providerNames } from '../../shared/model-connections'
export interface OpenCodeLease {
  provider?: ModelSelection['provider']
  label?: string
  sessionTag?: string
  executable: string
  version: string
  home: string
  model: string
  effort: ModelSelection['effort']
  key: () => string
  release: () => void
}
export class OpenCodeManager {
  private controller?: AbortController
  private progress: Partial<OpenCodeStatus> = {}
  private mutating = false
  private users = 0
  private preferences?: OpenCodeSettings
  private load?: Promise<void>
  private grants = new Map<string, string>()
  private invalid = false
  private readonly changeListeners = new Set<() => void>()
  constructor(
    private readonly root: string,
    private readonly credentials?: Pick<
      CredentialService,
      'resolveCredential' | 'setCredential' | 'removeCredential' | 'connections'
    >,
  ) {}

  onDidChange(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => {
      this.changeListeners.delete(listener)
    }
  }

  private notifyChanged(): void {
    for (const listener of this.changeListeners) {
      try {
        listener()
      } catch (error) {
        console.warn('[OpenCodeManager] 变更监听器异常:', error)
      }
    }
  }
  get legacyPreferences() {
    return this.preferences
  }
  async loadPreferences() {
    await this.init()
  }
  private async init() {
    this.load ??= this.initialize()
    await this.load
  }
  private async initialize() {
    await readFile(join(this.root, 'preferences.json'), 'utf8')
      .then((text) => {
        const result = openCodeActionSchema.parse(JSON.parse(text))
        if (result.action === 'select') this.preferences = result
      })
      .catch(() => {})
    const current = await activeRelease(this.root)
    if (current)
      await verifyBinary(program(this.root, current), current).catch(() => {
        this.invalid = true
        this.progress = { error: 'OpenCode 程序缺失或损坏，请重新安装' }
      })
  }
  get connections() {
    return this.credentials?.connections
  }
  private record() {
    try {
      return this.credentials?.resolveCredential(OPEN_CODE_KEY)
    } catch {
      return null
    }
  }
  private async status(): Promise<OpenCodeStatus> {
    const entry = await activeRelease(this.root)
    const selection = this.connections?.preferred('opencode')
    const selected = selection
      ? this.connections?.status().items.find((i) => i.id === selection.id)
      : undefined
    const fields = this.connections ? null : this.record()
    const supported: string[] | null = entry
      ? await readFile(join(this.root, entry.version, 'models.json'), 'utf8')
          .then((text) => JSON.parse(text))
          .catch(() => null)
      : null
    const models = (selected?.models ?? fields?.models?.split(',') ?? []).filter(
      (m) =>
        (selected && selected.provider !== 'openai') ||
        !Array.isArray(supported) ||
        supported.includes(m),
    )
    const model = selection?.model ?? this.preferences?.model ?? models[0]
    return {
      ...this.progress,
      active: !!this.users,
      selection,
      account: selected ? providerNames[selected.provider] + ' · ' + selected.label : undefined,
      configured: !!fields?.apiKey || !!selected,
      models,
      model: models.includes(model) ? model : undefined,
      effort: selection?.effort ?? this.preferences?.effort ?? 'default',
      version: this.invalid ? undefined : entry?.version,
      available: releases[0]?.version,
    }
  }
  async action(input: OpenCodeAction): Promise<OpenCodeStatus> {
    await this.init()
    if (input.action === 'status' || input.action === 'open') return this.status()
    if (input.action === 'cancel') {
      if (this.progress.phase !== '启用中') this.controller?.abort()
      return this.status()
    }
    if (this.mutating || this.controller || this.users)
      throw Error('请等待 OpenCode 任务结束后重试')
    if (input.action === 'install') {
      const entry = releases[0]
      if (!entry) throw Error('当前平台暂无已验证的 OpenCode 版本')
      const controller = new AbortController()
      this.controller = controller
      this.progress = { phase: '准备下载' }
      void installOpenCode(this.root, entry, controller.signal, (phase, percent) => {
        this.progress = { phase, percent }
      })
        .then(() => {
          this.invalid = false
          this.progress = {}
        })
        .catch((err: Error) => {
          this.progress = {
            error: controller.signal.aborted
              ? '安装已取消'
              : err.message === 'fetch failed'
                ? '下载失败，请检查网络或代理'
                : err.message,
          }
        })
        .finally(() => {
          this.controller = undefined
        })
      return this.status()
    }
    this.mutating = true
    try {
      if (input.action === 'check') {
        const entry = await activeRelease(this.root)
        if (entry) {
          this.invalid = true
          try {
            await verifyBinary(program(this.root, entry), entry)
          } catch {
            this.progress = { error: '程序校验失败，请重新安装' }
            return await this.status()
          }
          this.invalid = false
        }
        this.progress = {}
        return await this.status()
      }
      if (!this.credentials) throw Error('本机凭证服务未就绪')
      if (this.connections) throw Error('请通过服务商与密钥管理模型连接')
      if (input.action === 'verify') {
        const models = await verifiedModels(input.key)
        const current = await activeRelease(this.root)
        if (current && !this.invalid) {
          const supported = await readFile(join(this.root, current.version, 'models.json'), 'utf8')
            .then((text) => JSON.parse(text))
            .catch(() => null)
          if (Array.isArray(supported) && !models.some((m) => supported.includes(m)))
            throw Error('项目可用模型与当前 OpenCode 不兼容，原密钥已保留')
        }
        await this.credentials.setCredential({
          id: OPEN_CODE_KEY,
          kind: 'api-key',
          fields: { apiKey: input.key, models: models.join(',') },
        })
      } else if (input.action === 'remove') {
        await this.credentials.removeCredential(OPEN_CODE_KEY)
      } else {
        if (!(await this.status()).models.includes(input.model))
          throw Error('请选择当前项目可用的模型')
        await mkdir(this.root, { recursive: true, mode: 0o700 })
        const path = join(this.root, 'preferences.json')
        await writeFile(path + '.tmp', JSON.stringify(input), { mode: 0o600 })
        await rename(path + '.tmp', path)
        this.preferences = input
        this.notifyChanged()
      }
      this.grants.clear()
      return await this.status()
    } finally {
      this.mutating = false
    }
  }

  async applyDeclarativePreferences(
    next: { model: string; effort: OpenCodeSettings['effort'] } | null,
  ): Promise<boolean> {
    await this.init()
    const current = this.preferences
      ? { model: this.preferences.model, effort: this.preferences.effort }
      : null
    if (JSON.stringify(current) === JSON.stringify(next)) {
      return false
    }
    if (this.mutating || this.controller || this.users) {
      throw Error('RUNTIME_SWITCH_PENDING: 请等待 OpenCode 任务结束后再修改偏好')
    }
    this.mutating = true
    try {
      const path = join(this.root, 'preferences.json')
      if (!next) {
        await unlink(path).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== 'ENOENT') throw err
        })
        this.preferences = undefined
      } else {
        const currentStatus = await this.status()
        if (currentStatus.models.length > 0 && !currentStatus.models.includes(next.model)) {
          throw Error(`OpenCode 模型 "${next.model}" 不在当前可用模型列表中`)
        }
        const saved: OpenCodeSettings = {
          action: 'select',
          model: next.model,
          effort: next.effort,
        }
        await mkdir(this.root, { recursive: true, mode: 0o700 })
        await writeFile(path + '.tmp', JSON.stringify(saved), { mode: 0o600 })
        await rename(path + '.tmp', path)
        this.preferences = saved
      }
      this.grants.clear()
      return true
    } finally {
      this.mutating = false
    }
  }
  async acquire(
    id: string,
    workspace: string,
    selection?: ModelSelection,
    signal?: AbortSignal,
  ): Promise<OpenCodeLease> {
    await this.init()
    if (this.mutating || this.controller) throw Error('OpenCode 正在更新，请稍后再试')
    this.users++
    let lease: ReturnType<NonNullable<OpenCodeManager['connections']>['acquire']> | undefined
    try {
      const entry = await activeRelease(this.root)
      if (!entry || this.invalid) throw Error('请在设置 → Agent 与模型 → 本机 OpenCode 一键安装')
      selection ??= this.connections?.preferred('opencode')
      if (this.connections && !selection) throw Error('请在 Agent 与模型选择 OpenCode 连接')
      if (selection) lease = this.connections?.acquire('opencode', selection)
      const { model, effort } = selection ?? (await this.status())
      const provider = selection?.provider ?? 'openai'
      const key = lease?.key() ?? this.record()?.apiKey
      if (!key || !model) throw Error('请在设置 → Agent 与模型 → 本机 OpenCode 验证密钥并选择模型')
      const executable = program(this.root, entry)
      await verifyBinary(executable, entry)
      signal?.throwIfAborted()
      const grant = createHash('sha256')
        .update(JSON.stringify([workspace, model, effort, key, selection]))
        .digest('hex')
      // Choosing the connection is the consent. The grant only pins the key and model so a
      // change during the run is refused instead of silently switching services.
      this.grants.set(id, grant)
      const home = join(
        this.root,
        'sessions',
        createHash('sha256')
          .update(
            JSON.stringify(
              selection && !selection.generation.startsWith('v1-')
                ? [id, workspace, selection]
                : [id, workspace],
            ),
          )
          .digest('hex'),
      )
      return {
        home,
        executable,
        version: entry.version,
        provider,
        label: lease?.item.label,
        sessionTag: createHash('sha256').update(home).digest('hex'),
        model,
        effort,
        key: () => {
          if (
            (lease ? lease.key() : this.record()?.apiKey) !== key ||
            this.grants.get(id) !== grant
          )
            throw Error('模型服务授权已变更')
          return key
        },
        release: () => {
          lease?.release()
          this.users--
        },
      }
    } catch (error) {
      lease?.release()
      this.users--
      throw error
    }
  }
  revoke(id: string) {
    this.grants.delete(id)
  }
  dispose() {
    this.controller?.abort()
    this.grants.clear()
  }
}
