import { revealSettingsItem } from './settings-navigation'
import {
  driveConnectionLabel,
  useDriveStatus,
} from '../../features/cloud-storage/cloud-storage-store'
import { GoogleDriveSettings } from './GoogleDriveSettings'
import { CloudflareSettings } from './CloudflareSettings'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  PROVIDER_PRESETS,
  getPresetBaseUrl,
  type AppSettings,
  type Provider,
} from '@shared/ipc/settings'
import { SUPPORTED_AGENT_PROVIDERS } from '@shared/settings-constants'
import type { CredentialMetadata, CredentialServiceStatus } from '@shared/ipc/credentials'
import type { ClaudeRuntimeSelection } from '@shared/claude-runtime'
import { useAgentStore } from '../../stores/agent-store'
import { captureActiveWorkspaceTarget } from '../../stores/workspace-store'
import { createConversationRuntimeForWorkspace } from '../../features/agent-conversations/view-model'
import { resumeDiarySyncAfterAccountChange } from '../../features/workspace-open/DiarySyncStatus'
import { resumeProjectSyncAfterAccountChange } from '../../features/project-sync/project-sync-view-state'
import { revealAgentChatAndFocus } from '../../features/agent-conversations/project-conversations'
import { IconDatabase } from '../common/Icons'
import { WEB_SEARCH_OWN_CREDENTIAL_ID } from '@shared/web-search/web-search-types'
import { OPEN_CODE_KEY } from '@shared/opencode'

/** Current DeepSeek models offered as a choice instead of a free-text field. */
const DEEPSEEK_MODELS = [
  {
    id: 'deepseek-flash',
    recommended: true,
    points: ['可以看图、可以联网搜索', '价格低：输入 $0.3 / 输出 $1.2 每百万 Token（高峰）'],
  },
  {
    id: 'deepseek-v4-pro',
    recommended: false,
    points: [
      '推理更强，适合复杂改动',
      '不能看图：截图会被替换为占位',
      '输入 $1.32 / 输出 $3.96 每百万 Token（高峰）',
    ],
  },
] as const
const LEGACY_DEEPSEEK_MODELS = new Set(['deepseek-chat', 'deepseek-reasoner'])

const SERVICES = [
  {
    id: 'claude',
    name: 'Claude Code 专用配置',
    group: 'Agent 模型',
    credential: 'agent:default',
    description: '通过 API Key 连接模型服务，供 Claude Code 会话使用。',
    usage: '用于 Claude Code 会话。保存不会切换默认 Codex；新建会话时选择 Claude Code 使用。',
  },
  {
    id: 'opencode',
    name: '本机 OpenCode',
    group: 'Agent 模型',
    credential: OPEN_CODE_KEY,
    description: '使用已关联的模型服务',
    usage: '仅用于 OpenCode',
  },
  {
    id: 'web-search',
    name: '联网搜索',
    group: '搜索与网页',
    credential: WEB_SEARCH_OWN_CREDENTIAL_ID,
    description: '让 Agent 通过已启用的服务搜索网页、读取网页正文。',
    usage: '用于 Codex、Claude Code 和 Bot 的联网搜索；与 Agent 模型无关。',
  },
  {
    id: 'meshy',
    name: 'Meshy',
    group: '图像、3D 与素材',
    credential: 'extension:meshy:default',
    description: '连接 Meshy，用于生成 3D 资产。',
    usage: '用于 Meshy 3D 生成，与 Agent 模型密钥相互独立。',
  },
  {
    id: 'jimeng',
    name: '即梦',
    group: '图像、3D 与素材',
    credential: 'extension:jimeng:default',
    description: '填写火山引擎 Access Key ID 和 Secret Access Key。',
    usage: '用于即梦图像生成；两个字段需一起保存。',
  },
  {
    id: 'pexels',
    name: 'Pexels',
    group: '图像、3D 与素材',
    credential: 'extension:pexels:default',
    description: '搜索带来源信息的图片和视频。',
    usage: '用于素材搜索，不用于生成模型。',
  },
  {
    id: 'github',
    name: 'GitHub',
    group: '开发服务',
    credential: 'git:github',
    description: '配置 GitHub 账号和 Token，供 Git 备份、Bot 调研和项目管理使用。',
    usage: '项目管理只需汇总仓库的内容读取权限。Git 备份另需目标仓库的写入权限。',
  },
  {
    id: 'google-drive',
    name: 'Google Drive',
    group: '云服务',
    credential: 'extension:google-drive:default',
    description: '连接个人云盘。',
    usage: '浏览项目与云端素材。',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    group: '云服务',
    credential: '',
    description: '配置 Cloudflare 账户和 API Token。',
    usage: '在项目中添加云服务。',
  },
  {
    id: 'datasource',
    name: '数据源',
    group: '开发服务',
    credential: '',
    description: '每个数据源有独立的地址和认证方式。',
    usage: '在数据源连接中编辑用户名、密码或 Token，凭证由本机统一管理。',
  },
] as const
export type ConnectionServiceId = (typeof SERVICES)[number]['id']

export const MEDIA_CLOUD_SERVICE_IDS = [
  'meshy',
  'jimeng',
  'pexels',
  'cloudflare',
  'google-drive',
] as const
export type MediaCloudServiceId = (typeof MEDIA_CLOUD_SERVICE_IDS)[number]

export function isMediaCloudService(value: unknown): value is MediaCloudServiceId {
  return MEDIA_CLOUD_SERVICE_IDS.some((item) => item === value)
}

export function isConnectionService(value: unknown): value is ConnectionServiceId {
  return SERVICES.some((item) => item.id === value)
}

export function connectionServiceFromSection(section?: string): ConnectionServiceId {
  if (section === 'image-generation') return 'meshy'
  if (section === 'connections:claude-advanced') return 'claude'
  const service = section?.split(':')[1]
  return isConnectionService(service) ? service : 'meshy'
}

function connectionIdentity(
  settings: AppSettings,
  metadata: CredentialMetadata[],
  id: ConnectionServiceId,
): string {
  const credential = SERVICES.find((item) => item.id === id)?.credential
  return JSON.stringify([
    metadata.find((item) => item.id === credential)?.updatedAt,
    id === 'claude'
      ? [
          settings.provider,
          settings.apiBaseUrl,
          settings.modelName,
          settings.claudeRuntimeSource,
          settings.claudeCodePath,
          settings.claudeManagedVersion,
        ]
      : settings.gitBackupUsername,
  ])
}

function runtimeSelection(settings: AppSettings): ClaudeRuntimeSelection {
  if (settings.claudeRuntimeSource === 'custom')
    return { source: 'custom', customPath: settings.claudeCodePath }
  if (settings.claudeRuntimeSource === 'managed')
    return { source: 'managed', version: settings.claudeManagedVersion }
  return { source: settings.claudeRuntimeSource }
}

interface Props {
  service: ConnectionServiceId
  busy: boolean
  onSelectService: (service: MediaCloudServiceId) => void
  onBusyChange: (busy: boolean) => void
  onDirtyChange: (dirty: boolean) => void
  settings: AppSettings
  metadata: CredentialMetadata[]
  storageStatus: CredentialServiceStatus | null
  onRefresh: () => Promise<void>
  onComponents: () => void
  runtimeSettings?: ReactNode
}

export function ApiConnectionsSettings(props: Props): React.ReactElement {
  const { busy } = props
  const drive = useDriveStatus('account')
  const activeService: MediaCloudServiceId = isMediaCloudService(props.service)
    ? props.service
    : 'meshy'
  const visibleServices = SERVICES.filter((item) => isMediaCloudService(item.id))

  useEffect(() => {
    const refresh = (): void => {
      if (!busy) void props.onRefresh()
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [busy, props.onRefresh])

  return (
    <section className="api-connections mc" aria-label="素材与云服务">
      <header className="mc-row mc-header">
        <div>
          <h1>素材与云服务</h1>
          <small>配置图像、3D、素材检索及云服务连接，与 Agent 大模型密钥相互独立。</small>
        </div>
        <span className="connections-scope-badge">本机全局</span>
      </header>
      <div className="mc-layout connections-layout">
        <nav className="mc-nav connections-services" aria-label="选择服务">
          {visibleServices.map((item, index) => {
            const configured =
              item.id === 'cloudflare'
                ? props.metadata.some((m) => m.id.startsWith('extension:cloudflare:'))
                : props.storageStatus?.status === 'ready' &&
                  props.metadata.some(
                    (record) => record.id === item.credential && record.configured,
                  )
            const statusText =
              item.id === 'google-drive' && drive
                ? driveConnectionLabel(drive)
                : item.id === 'cloudflare'
                  ? configured
                    ? '已保存'
                    : '未配置'
                  : props.storageStatus === null
                    ? '正在读取…'
                    : props.storageStatus.status !== 'ready'
                      ? '凭证不可用'
                      : configured
                        ? '已保存'
                        : '未配置'
            return (
              <div key={item.id}>
                {(index === 0 || visibleServices[index - 1].group !== item.group) && (
                  <div className="connections-service-group">{item.group}</div>
                )}
                <button
                  type="button"
                  disabled={busy}
                  ref={activeService === item.id ? revealSettingsItem : undefined}
                  aria-pressed={activeService === item.id}
                  className={activeService === item.id ? 'active' : ''}
                  onClick={() => props.onSelectService(item.id as MediaCloudServiceId)}
                >
                  <b>{item.name}</b>
                  <small className="mc-nav-sub">
                    {(item.id === 'google-drive'
                      ? drive?.connected && !drive.reason
                      : configured) && <span className="mc-dot-ok" aria-hidden="true" />}
                    {statusText}
                  </small>
                </button>
              </div>
            )
          })}
        </nav>
        <div className="mc-detail">
          {activeService === 'google-drive' ? (
            <GoogleDriveSettings
              busy={busy}
              writable={props.storageStatus?.status === 'ready'}
              setBusy={props.onBusyChange}
              setDirty={props.onDirtyChange}
              refresh={props.onRefresh}
            />
          ) : activeService === 'cloudflare' ? (
            <CloudflareSettings
              busy={busy}
              writable={props.storageStatus?.status === 'ready'}
              setBusy={props.onBusyChange}
              setDirty={props.onDirtyChange}
              refresh={props.onRefresh}
            />
          ) : (
            <ServiceConnectionForm
              key={activeService}
              service={activeService}
              busy={busy}
              settings={props.settings}
              metadata={props.metadata}
              storageStatus={props.storageStatus}
              onRefresh={props.onRefresh}
              onComponents={props.onComponents}
              setBusy={props.onBusyChange}
              setDirty={props.onDirtyChange}
            />
          )}
          <p className="connections-storage-note">
            <IconDatabase size={14} />
            密钥以明文保存在本机，不随工作空间同步。配置服务不需要登录 CCLink。
          </p>
        </div>
      </div>
    </section>
  )
}

type Feedback = {
  kind: 'saved' | 'verified' | 'error' | 'deleted'
  message: string
  identity?: string
  runtimeMissing?: boolean
}

export interface ServiceConnectionFormProps {
  service: Exclude<
    ConnectionServiceId,
    'opencode' | 'web-search' | 'cloudflare' | 'google-drive' | 'datasource'
  >
  busy: boolean
  settings: AppSettings
  metadata: CredentialMetadata[]
  storageStatus: CredentialServiceStatus | null
  onRefresh: () => Promise<void>
  onComponents: () => void
  runtimeSettings?: ReactNode
  hideHeading?: boolean
  hideRuntimeDetails?: boolean
  refreshOnFocus?: boolean
  setBusy: (busy: boolean) => void
  setDirty: (dirty: boolean) => void
}

export function ServiceConnectionForm({
  service,
  busy: controlsBusy,
  settings,
  metadata,
  storageStatus,
  onRefresh,
  onComponents,
  runtimeSettings,
  hideHeading = false,
  hideRuntimeDetails = false,
  refreshOnFocus = false,
  setBusy: reportBusy,
  setDirty: reportDirty,
}: ServiceConnectionFormProps): React.ReactElement {
  const item = SERVICES.find((entry) => entry.id === service)!
  const [provider, setProvider] = useState(settings.provider)
  const [url, setUrl] = useState(
    settings.apiBaseUrl || getPresetBaseUrl(settings.provider, 'anthropic'),
  )
  const [model, setModel] = useState(settings.modelName)
  const [manualModel, setManualModel] = useState(
    () => !DEEPSEEK_MODELS.some((item) => item.id === settings.modelName),
  )
  const [username, setUsername] = useState(settings.gitBackupUsername)
  const [secret, setSecret] = useState('')
  const [secondSecret, setSecondSecret] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const edited = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      reportBusy(false)
      reportDirty(false)
    }
  }, [reportBusy, reportDirty])
  const configured = metadata.some((record) => record.id === item.credential && record.configured)
  const identity = connectionIdentity(settings, metadata, service)
  const connectionChanged =
    service === 'claude' &&
    (provider !== settings.provider ||
      url !== (settings.apiBaseUrl || getPresetBaseUrl(settings.provider, 'anthropic')) ||
      model !== settings.modelName)
  const targetChanged =
    service === 'claude' &&
    (provider !== settings.provider ||
      url !== (settings.apiBaseUrl || getPresetBaseUrl(settings.provider, 'anthropic')))
  const githubAccountChanged =
    service === 'github' && username.trim() !== settings.gitBackupUsername
  const dirty = Boolean(
    secret ||
    secondSecret ||
    connectionChanged ||
    (service === 'github' && username !== settings.gitBackupUsername),
  )
  const writable = storageStatus?.status === 'ready'
  const valid =
    (configured || Boolean(secret.trim())) &&
    (!targetChanged || Boolean(secret.trim())) &&
    (!githubAccountChanged || Boolean(secret.trim())) &&
    (service !== 'jimeng' || (Boolean(secret.trim()) && Boolean(secondSecret.trim()))) &&
    (service !== 'github' || Boolean(username.trim())) &&
    (service !== 'claude' || Boolean(url.trim() && model.trim()))
  const verified =
    writable &&
    !dirty &&
    configured &&
    feedback?.kind === 'verified' &&
    feedback.identity === identity
  const canTest = service === 'claude' || service === 'github'
  const status = !storageStatus
    ? '正在读取…'
    : !writable
      ? '凭证不可用'
      : dirty
        ? '有未保存修改'
        : verified
          ? '验证通过'
          : feedback?.kind === 'error'
            ? '操作未完成'
            : configured
              ? '已保存 · 未验证'
              : '未配置'
  useEffect(() => {
    reportDirty(dirty)
  }, [dirty, reportDirty])
  useEffect(() => {
    if (!visible) return
    const timer = setTimeout(() => setVisible(false), 30_000)
    return () => clearTimeout(timer)
  }, [visible])
  // Hydrate asynchronously loaded settings without overwriting a user's draft.
  useEffect(() => {
    if (edited.current) return
    setProvider(settings.provider)
    setUrl(settings.apiBaseUrl || getPresetBaseUrl(settings.provider, 'anthropic'))
    setModel(settings.modelName)
    setUsername(settings.gitBackupUsername)
    // Deliberately keyed to authoritative settings, not every edit in the draft.
  }, [settings.provider, settings.apiBaseUrl, settings.modelName, settings.gitBackupUsername])

  useEffect(() => {
    if (!refreshOnFocus) return
    const refresh = (): void => {
      if (!busy && !controlsBusy) void onRefresh()
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refreshOnFocus, busy, controlsBusy, onRefresh])

  const change = (action: () => void): void => {
    edited.current = true
    setConfirmRemove(false)
    action()
    setFeedback(null)
  }
  const busyState = (value: boolean): void => {
    setBusy(value)
    reportBusy(value)
  }
  const notify = (value: Feedback): void => {
    if (mounted.current) setFeedback(value)
  }
  const checked = <T extends { success: boolean; error?: string }>(result: T): T => {
    if (!result.success) throw new Error(result.error || '操作失败，请重试。')
    return result
  }

  const perform = async (verify: boolean): Promise<void> => {
    setConfirmRemove(false)
    busyState(true)
    setFeedback(null)
    let saved = false
    let runtimeWarning: string | undefined
    try {
      if (dirty || !configured) {
        if (service === 'claude') {
          const result = checked(
            await window.cclinkStudio.settings.saveClaudeConnection({
              provider,
              apiBaseUrl: url,
              modelName: model,
              ...(secret.trim() ? { apiKey: secret.trim() } : {}),
            }),
          )
          if (result.settings) {
            setProvider(result.settings.provider)
            setUrl(result.settings.apiBaseUrl)
            setModel(result.settings.modelName)
          }
          runtimeWarning = result.runtimeWarning
          if (result.runtimeWarning)
            notify({ kind: 'saved', message: result.runtimeWarning, runtimeMissing: true })
        } else if (service === 'github') {
          checked(
            await window.cclinkStudio.gitBackup.saveAccount({
              username: username.trim(),
              ...(secret.trim() ? { token: secret.trim() } : {}),
            }),
          )
          setUsername(username.trim())
          resumeDiarySyncAfterAccountChange()
          resumeProjectSyncAfterAccountChange()
        } else {
          checked(
            await window.cclinkStudio.credentials.set({
              id: item.credential,
              kind: 'api-key',
              fields:
                service === 'jimeng'
                  ? { accessKeyId: secret.trim(), secretAccessKey: secondSecret.trim() }
                  : { apiKey: secret.trim() },
            }),
          )
        }
        saved = true
        edited.current = false
        if (mounted.current) {
          setSecret('')
          setSecondSecret('')
          setVisible(false)
        }
        await onRefresh()
      }
      if (!verify) {
        notify({
          kind: 'saved',
          message:
            runtimeWarning ||
            '已保存到本机，尚未验证。保存成功不代表服务认证、余额或模型权限已通过。',
          runtimeMissing: Boolean(runtimeWarning),
        })
        return
      }
      const currentSettings = await window.cclinkStudio.settings.getAll()
      const currentMetadata =
        checked(await window.cclinkStudio.credentials.listMetadata()).metadata ?? []
      const testedIdentity = connectionIdentity(currentSettings, currentMetadata, service)
      let verification: Feedback
      if (service === 'claude') {
        const response = checked(
          await window.cclinkStudio.settings.testClaudeModelConnection(
            runtimeSelection(currentSettings),
          ),
        )
        const result = response.result
        if (!result) throw new Error('连接测试未返回结果，请重试。')
        verification = result.success
          ? {
              kind: 'verified',
              identity: testedIdentity,
              message: `${result.message} · ${result.model} · ${result.durationMs}ms${result.totalCostUsd === undefined ? '' : ` · $${result.totalCostUsd.toFixed(4)}`}`,
            }
          : {
              kind: 'error',
              message: `${result.code}：${result.message}`,
              runtimeMissing: result.code === 'RUNTIME_UNAVAILABLE',
            }
      } else {
        const result = await window.cclinkStudio.gitBackup.testAccount()
        verification = result.success
          ? {
              kind: 'verified',
              identity: testedIdentity,
              message: result.message || 'GitHub 账号认证通过。目标仓库的写入权限需在备份时确认。',
            }
          : {
              kind: 'error',
              message: result.error || result.message || 'GitHub 认证失败，请检查 Token 和网络。',
            }
      }
      notify(verification)
    } catch (error) {
      notify({
        kind: 'error',
        message: `${saved ? '配置已保存，但后续操作未完成。' : ''}${error instanceof Error ? error.message : '操作失败，请检查存储和连接状态。'}`,
      })
    } finally {
      try {
        await onRefresh()
      } finally {
        if (mounted.current) busyState(false)
      }
    }
  }

  const remove = async (): Promise<void> => {
    busyState(true)
    try {
      checked(
        service === 'claude'
          ? await window.cclinkStudio.settings.clearSecret('apiKey')
          : await window.cclinkStudio.credentials.remove(item.credential),
      )
      if (mounted.current) {
        setSecret('')
        setSecondSecret('')
        setVisible(false)
        setConfirmRemove(false)
        edited.current = false
        setProvider(settings.provider)
        setUrl(settings.apiBaseUrl || getPresetBaseUrl(settings.provider, 'anthropic'))
        setModel(settings.modelName)
        setUsername(settings.gitBackupUsername)
        setFeedback(null)
      }
      notify({ kind: 'deleted', message: '密钥已删除，相关功能需要重新配置；非敏感连接设置保留。' })
    } catch (error) {
      notify({
        kind: 'error',
        message: error instanceof Error ? error.message : '删除失败，请重试。',
      })
    } finally {
      // Persistence may have succeeded even when applying it to the runtime failed.
      try {
        await onRefresh()
      } finally {
        if (mounted.current) busyState(false)
      }
    }
  }

  const startClaude = (): void => {
    const { ref } = captureActiveWorkspaceTarget()
    if (ref.kind === 'remote') {
      notify({ kind: 'error', message: '这是本机 Claude 配置，请先切换到本地工作空间再新建会话。' })
      return
    }
    useAgentStore.getState().createConversation({
      runtime: createConversationRuntimeForWorkspace(ref),
      runtimeBinding: { kind: 'claude-code' },
      activate: true,
    })
    revealAgentChatAndFocus()
  }

  return (
    <div className="connections-detail mc-card connections-card">
      {!hideHeading && (
        <div className="connections-detail-heading">
          <h2>{item.name}</h2>
          <span className={`connections-status ${verified ? 'success' : ''}`} role="status">
            {verified ? '✓ ' : ''}
            {busy ? '处理中…' : status}
          </span>
        </div>
      )}
      <div className="connections-card-body">
        <p className="connections-description">{item.description}</p>
        <fieldset
          className="connections-form"
          disabled={busy || controlsBusy || !writable || confirmRemove}
        >
          {service === 'claude' && (
            <label>
              模型服务商
              <select
                value={provider}
                onChange={(event) =>
                  change(() => {
                    const next = event.target.value as Provider
                    setProvider(next)
                    setUrl(getPresetBaseUrl(next, 'anthropic'))
                    setModel(next === 'custom' ? '' : PROVIDER_PRESETS[next].defaultModel)
                    setManualModel(false)
                    setSecret('')
                  })
                }
              >
                {SUPPORTED_AGENT_PROVIDERS.map((key) => (
                  <option key={key} value={key}>
                    {PROVIDER_PRESETS[key].label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {service === 'github' && (
            <label>
              GitHub 用户名
              <input
                value={username}
                maxLength={39}
                autoComplete="off"
                onChange={(event) => change(() => setUsername(event.target.value))}
              />
            </label>
          )}
          <label>
            {service === 'jimeng'
              ? 'Access Key ID'
              : service === 'github'
                ? '访问 Token'
                : 'API Key'}
            <span className="connections-secret-input">
              <input
                data-studio-credential=""
                type={visible ? 'text' : 'password'}
                value={secret}
                autoComplete="off"
                spellCheck={false}
                maxLength={8192}
                placeholder={configured ? '已保存 · 输入新密钥以替换' : '输入服务商提供的密钥'}
                onChange={(event) => change(() => setSecret(event.target.value))}
              />
              <button
                type="button"
                className="settings-secondary-btn"
                aria-label={visible ? '隐藏输入的密钥' : '显示输入的密钥'}
                onClick={() => setVisible(!visible)}
              >
                {visible ? '隐藏' : '显示'}
              </button>
            </span>
          </label>
          {service === 'jimeng' && (
            <label>
              Secret Access Key
              <input
                data-studio-credential=""
                type={visible ? 'text' : 'password'}
                value={secondSecret}
                autoComplete="off"
                spellCheck={false}
                maxLength={8192}
                placeholder="与 Access Key ID 一起填写"
                onChange={(event) => change(() => setSecondSecret(event.target.value))}
              />
            </label>
          )}
          <p className="connections-field-note">
            {targetChanged
              ? '服务商或地址已变更，请重新填写对应的 Key。保存成功前保留原配置。'
              : githubAccountChanged
                ? 'GitHub 用户名已变更，请同时填写该账号的 Token。'
                : '只用于当前服务；保存成功后清空明文输入。'}
          </p>
          {service === 'claude' && (
            <>
              <label>
                API 地址
                <input
                  value={url}
                  type="url"
                  maxLength={2048}
                  spellCheck={false}
                  placeholder="服务商提供的 Anthropic 兼容地址"
                  onChange={(event) => change(() => setUrl(event.target.value))}
                />
              </label>
              <p className="connections-field-note">当前 Claude Code 仅支持 Anthropic 兼容接口。</p>
              {provider === 'deepseek' && !manualModel ? (
                <div className="deepseek-models">
                  <span>模型</span>
                  <div
                    className="deepseek-model-choice"
                    role="radiogroup"
                    aria-label="DeepSeek 模型"
                  >
                    {DEEPSEEK_MODELS.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={model === option.id}
                        className={model === option.id ? 'active' : ''}
                        onClick={() => change(() => setModel(option.id))}
                      >
                        <strong>
                          {option.id}
                          {option.recommended && <em>推荐</em>}
                        </strong>
                        <ul>
                          {option.points.map((point) => (
                            <li key={point}>{point}</li>
                          ))}
                        </ul>
                      </button>
                    ))}
                  </div>
                  <p className="connections-field-note">
                    也可以填其他 DeepSeek 支持的模型 ID。
                    <button
                      type="button"
                      className="connections-inline-link"
                      onClick={() => setManualModel(true)}
                    >
                      手动填写
                    </button>
                  </p>
                </div>
              ) : (
                <label>
                  模型名称
                  <input
                    value={model}
                    maxLength={256}
                    spellCheck={false}
                    placeholder="服务商支持的模型 ID"
                    onChange={(event) => change(() => setModel(event.target.value))}
                  />
                </label>
              )}
              {provider === 'deepseek' &&
                settings.provider === 'deepseek' &&
                LEGACY_DEEPSEEK_MODELS.has(settings.modelName) &&
                model === settings.modelName && (
                  <div className="deepseek-legacy" role="status">
                    你之前保存的模型是 <code>{settings.modelName}</code>
                    ，DeepSeek 当前文档已不再列出它。建议改为 <code>deepseek-flash</code>
                    ，保存后重新验证。
                    <button
                      type="button"
                      className="settings-secondary-btn"
                      onClick={() =>
                        change(() => {
                          setModel('deepseek-flash')
                          setManualModel(false)
                        })
                      }
                    >
                      改为 deepseek-flash
                    </button>
                  </div>
                )}
            </>
          )}
        </fieldset>
        <p className="connections-usage">{item.usage}</p>
        {!writable && (
          <p className="connections-feedback error" role="alert">
            {storageStatus?.status === 'conflict'
              ? '凭证文件已被外部修改。请在「服务商与密钥 → 本地凭证存储与高级维护」重新加载后再保存。'
              : storageStatus?.message ||
                (storageStatus ? '本地凭证存储不可写，请检查存储状态。' : '正在读取本地凭证状态…')}
          </p>
        )}
        {feedback && (
          <div
            className={`connections-feedback ${feedback.kind === 'error' ? 'error' : verified ? 'success' : ''}`}
            role={feedback.kind === 'error' ? 'alert' : 'status'}
          >
            <strong>
              {verified
                ? '验证通过'
                : feedback.kind === 'verified'
                  ? '配置已变更，请重新验证'
                  : feedback.kind === 'error'
                    ? '操作未完成'
                    : feedback.kind === 'deleted'
                      ? '已删除'
                      : '已保存'}
            </strong>
            <p>
              {feedback.kind !== 'verified' || verified
                ? feedback.message
                : '之前的验证结果不适用于当前配置。'}
            </p>
            {verified && service === 'claude' && (
              <button type="button" className="settings-secondary-btn" onClick={startClaude}>
                新建 Claude Code 会话
              </button>
            )}
            {feedback.runtimeMissing && (
              <button type="button" className="settings-secondary-btn" onClick={onComponents}>
                前往组件管理
              </button>
            )}
          </div>
        )}
        <p className="connections-field-note">
          {service === 'claude'
            ? '验证使用当前运行环境和模型发送一次最小请求，可能产生少量费用。'
            : canTest
              ? '验证只检查账号认证，不创建或修改远端仓库。'
              : '当前无独立连接测试。保存只代表密钥已记录，请到对应功能实际使用。'}
        </p>
        {service === 'claude' && !hideRuntimeDetails && runtimeSettings && (
          <details className="connections-advanced">
            <summary>运行环境与兼容设置</summary>
            <fieldset className="connections-storage-controls" disabled={busy || controlsBusy}>
              {runtimeSettings}
            </fieldset>
            <button type="button" className="settings-secondary-btn" onClick={onComponents}>
              安装或管理运行组件
            </button>
          </details>
        )}
      </div>
      {confirmRemove && (
        <div className="mc-confirm-bar" role="alert">
          <div className="mc-confirm-text">
            <strong>删除 {item.name} 的密钥？</strong>
            <small>{item.name} 后续调用将需要重新配置；其他服务和已有文件保留。</small>
          </div>
          <div className="mc-inline">
            <button
              type="button"
              className="mc-danger-solid mc-btn-sm"
              disabled={busy || controlsBusy}
              onClick={() => void remove()}
            >
              确认删除
            </button>
            <button
              type="button"
              className="mc-btn-sm"
              disabled={busy || controlsBusy}
              onClick={() => setConfirmRemove(false)}
            >
              取消
            </button>
          </div>
        </div>
      )}
      <div className="connections-card-foot">
        <div>
          {configured && (
            <button
              type="button"
              className="mc-remove mc-btn-sm"
              disabled={busy || controlsBusy || !writable || confirmRemove}
              onClick={() => setConfirmRemove(true)}
            >
              删除密钥
            </button>
          )}
        </div>
        <div className="mc-inline">
          <button
            type="button"
            className={canTest ? 'mc-btn-sm' : 'mc-primary mc-btn-sm'}
            disabled={busy || controlsBusy || !writable || !valid || !dirty || confirmRemove}
            onClick={() => void perform(false)}
          >
            {canTest ? '仅保存' : '保存密钥'}
          </button>
          {canTest && (
            <button
              type="button"
              className="mc-primary mc-btn-sm"
              disabled={busy || controlsBusy || !writable || !valid || confirmRemove}
              onClick={() => void perform(true)}
            >
              {busy ? '处理中…' : dirty || !configured ? '保存并验证' : '验证连接'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
