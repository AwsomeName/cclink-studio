import { refreshMcp, toggleMcp, useMcpServers } from '../../stores/external-mcp-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { McpTemplate } from '@shared/mcp-directory'
import { updateSearch } from '../../features/global-search/search-store'
import { PERMISSION_MODE_OPTIONS } from '../../features/agent-composer/composer-view-model'
import { AiReviews } from '../AiReviews'
import { configuredServer, resolvePreset } from '../../features/global-search/mcp-catalog'
import { useRef, useCallback, useEffect, useMemo, useState } from 'react'
import type {
  AgentCapabilityStatus,
  AgentToolModuleStatus,
  ExternalMcpServer,
  ExternalMcpServerInput,
} from '@shared/ipc/agent'
import type { AppSettings, PermissionMode } from '@shared/ipc/settings'
import {
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconPlus,
  IconRefresh,
} from '../common/Icons'
import { Toggle } from '../common/Toggle'
import { WebSearchAccess } from './web-search-access'

interface AgentCapabilitiesSettingsProps {
  request?: { preset?: string }
  settings: AppSettings
  updateSettings: (partial: Partial<AppSettings>) => void
}

interface McpFormState {
  template?: McpTemplate
  from?: string
  values?: Record<string, string>
  originalName: string | null
  name: string
  transport: ExternalMcpServer['transport']
  command: string
  args: string
  url: string
  env: string
  headers: string
  clearCredentials: boolean
  hasStoredCredentials: boolean
  enabled: boolean
}

const EMPTY_FORM: McpFormState = {
  originalName: null,
  name: '',
  transport: 'stdio',
  command: '',
  args: '',
  url: '',
  env: '',
  headers: '',
  clearCredentials: false,
  hasStoredCredentials: false,
  enabled: true,
}

const CAPABILITY_ORDER = [
  'agent-backend',
  'mcp',
  'editor',
  'terminal',
  'browser',
  'android',
  'agent-device',
  'meshy',
  'data-source',
  'hardware',
  'cad',
]

const CAPABILITY_STATE_LABEL: Record<AgentCapabilityStatus['state'], string> = {
  ready: '就绪',
  degraded: '降级',
  unavailable: '不可用',
  failed: '失败',
}

export function AgentCapabilitiesSettings({
  request,
  settings,
  updateSettings,
}: AgentCapabilitiesSettingsProps): React.ReactElement {
  const [capabilities, setCapabilities] = useState<AgentCapabilityStatus[]>([])
  const [modules, setModules] = useState<AgentToolModuleStatus[]>([])
  const generation = useWorkspaceStore((s) => s.generation)
  const listed = useMcpServers()
  const servers = listed ?? []
  const [expandedModules, setExpandedModules] = useState<Set<string>>(new Set())
  const [pendingModules, setPendingModules] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState<McpFormState | null>(null)
  const [savingServer, setSavingServer] = useState(false)

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const [nextCapabilities, nextModules] = await Promise.all([
        window.cclinkStudio.agent.getCapabilities(),
        window.cclinkStudio.agent.listToolModules(),
        refreshMcp(),
      ])
      setCapabilities(nextCapabilities)
      setModules(nextModules)
    } catch (nextError: unknown) {
      setError(errorMessage(nextError))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh, generation])

  const external = useRef<HTMLDivElement>(null)
  const handled = useRef<typeof request>(undefined)
  useEffect(() => {
    if (!request?.preset || handled.current === request || loading || savingServer) return
    const entry = resolvePreset(request.preset)
    if (!entry || !listed) return
    setError(null)
    handled.current = request
    const existing = configuredServer(entry, servers)
    if (!existing) {
      const template = entry.options[0]
      if (!template || entry.archived || template.blocked || entry.serverId) return
      const base = entry.suggestedName ?? entry.id
      let name = base
      for (let i = 2; servers.some((server) => server.name === name); i++) name = base + '-' + i
      if (form && !window.confirm('放弃当前 MCP 表单中尚未保存的输入？')) return
      setForm({
        ...EMPTY_FORM,
        enabled: false,
        name,
        template,
        from: entry.label,
        transport: template.transport,
        url: template.url ?? '',
        command: template.command ?? '',
        args: template.args?.join('\n') ?? '',
      })
    }
  }, [request, loading, savingServer, servers, form, error])

  useEffect(() => {
    if (!request?.preset || handled.current !== request) return
    const entry = resolvePreset(request.preset)
    if (!entry) return
    const existing = configuredServer(entry, servers)
    const row = existing
      ? Array.from(external.current?.querySelectorAll<HTMLElement>('[data-server]') ?? []).find(
          (el) => el.dataset.server === existing.name,
        )
      : external.current?.querySelector<HTMLElement>('.agent-mcp-form')
    if (!row) return
    row.classList.add('settings-search-hit')
    row.scrollIntoView?.({ block: 'center' })
    if (existing) row.focus({ preventScroll: true })
    else row.querySelector('input')?.focus({ preventScroll: true })
    return () => row.classList.remove('settings-search-hit')
  }, [request, servers, !!form, loading])

  const orderedCapabilities = useMemo(
    () =>
      [...capabilities].sort(
        (left, right) => CAPABILITY_ORDER.indexOf(left.name) - CAPABILITY_ORDER.indexOf(right.name),
      ),
    [capabilities],
  )

  const toggleModule = async (moduleId: string, enabled: boolean): Promise<void> => {
    setPendingModules((current) => new Set(current).add(moduleId))
    setError(null)
    try {
      const result = await window.cclinkStudio.agent.setToolModuleEnabled(moduleId, enabled)
      if (!result.success) throw new Error(result.error ?? '工具模块更新失败')
      setModules((current) =>
        current.map((module) => (module.id === moduleId ? { ...module, enabled } : module)),
      )
    } catch (nextError: unknown) {
      setError(errorMessage(nextError))
    } finally {
      setPendingModules((current) => {
        const next = new Set(current)
        next.delete(moduleId)
        return next
      })
    }
  }

  const toggleExternalServer = async (server: ExternalMcpServer): Promise<void> => {
    setError(null)
    try {
      await toggleMcp(server)
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  const editServer = (server: ExternalMcpServer): void => {
    setForm({
      originalName: server.name,
      name: server.name,
      transport: server.transport,
      command: server.command ?? '',
      args: (server.args ?? []).join('\n'),
      url: server.url ?? '',
      env: '',
      headers: '',
      clearCredentials: false,
      hasStoredCredentials: server.credentialConfigured || server.credentialMissing,
      enabled: server.enabled,
    })
  }

  const saveServer = async (): Promise<void> => {
    if (!form) return
    setSavingServer(true)
    setError(null)
    try {
      const server = buildServer(form)
      if (form.originalName) {
        const updated = await window.cclinkStudio.agent.updateMcpServer(form.originalName, server)
        if (!updated) throw new Error('更新失败，请检查名称是否重复或配置是否合法')
      } else {
        const result = await window.cclinkStudio.agent.addMcpServer(server)
        if (!result.success) throw new Error(result.error ?? '添加 MCP Server 失败')
      }
      setForm(null)
      const latest = await refreshMcp()
      if (server.enabled && !latest.find((item) => item.name === server.name)?.enabled)
        setError('已保存，当前项目未启用。请在普通本地项目中核对地址或命令后打开开关。')
    } catch (nextError: unknown) {
      setError(errorMessage(nextError))
    } finally {
      setSavingServer(false)
    }
  }

  const removeServer = async (server: ExternalMcpServer): Promise<void> => {
    if (!window.confirm(`删除外部 MCP Server“${server.name}”？`)) return
    const removed = await window.cclinkStudio.agent.removeMcpServer(server.name)
    if (!removed) {
      setError(`无法删除 MCP Server: ${server.name}`)
      return
    }
    await refreshMcp().catch((e) => setError(errorMessage(e)))
    if (form?.originalName === server.name) setForm(null)
  }

  const copyServer = async (server: ExternalMcpServer): Promise<void> => {
    const newName = window.prompt('复制后的 MCP Server 名称', `${server.name}_copy`)?.trim()
    if (!newName) return
    setError(null)
    try {
      const copied = await window.cclinkStudio.agent.copyMcpServer(server.name, newName)
      if (!copied) throw new Error(`无法复制 MCP Server: ${server.name}`)
      await refreshMcp()
    } catch (nextError: unknown) {
      setError(errorMessage(nextError))
    }
  }

  const reloadExternalConfig = async (): Promise<void> => {
    setError(null)
    try {
      await window.cclinkStudio.agent.reloadMcpConfig()
      await refreshMcp()
    } catch (nextError: unknown) {
      setError(errorMessage(nextError))
    }
  }

  return (
    <section className="settings-section agent-capabilities-settings">
      <div className="agent-capabilities-heading">
        <div>
          <p>统一管理 SDK 可见的内置工具、外部 MCP 和操作确认策略。</p>
        </div>
        <button
          type="button"
          className="agent-capabilities-icon-button"
          title="刷新运行状态"
          onClick={() => void refresh()}
          disabled={loading}
        >
          <IconRefresh size={14} />
        </button>
      </div>

      {error && <div className="agent-capabilities-error">{error}</div>}

      <div className="agent-capabilities-block">
        <div className="agent-capabilities-block-title">
          <div>
            <h3>下一句建议</h3>
            <p id="prompt-suggestions-description">
              本地和远程项目可在回复后给出下一句建议。按 Tab 或 Enter 采纳，再按 Enter
              发送。建议可能消耗模型额度，远端原始记录可能包含提示指令和建议。
            </p>
          </div>
          <Toggle
            aria-label="下一句建议"
            aria-describedby="prompt-suggestions-description"
            checked={settings.promptSuggestions !== false}
            onChange={(promptSuggestions) => updateSettings({ promptSuggestions })}
          />
        </div>
      </div>

      <div className="agent-capabilities-block">
        <div className="agent-capabilities-block-title">
          <div>
            <h3>运行状态</h3>
            <p>这是当前进程的真实可用性，不是配置开关。</p>
          </div>
        </div>
        <div className="agent-runtime-grid">
          {orderedCapabilities.map((capability) => (
            <div className="agent-runtime-item" key={capability.name}>
              <span className={`agent-capability-dot ${capability.state}`} />
              <span>{capability.label}</span>
              <small>
                {CAPABILITY_STATE_LABEL[capability.state]}
                {capability.reason ? ` · ${capability.reason}` : ''}
              </small>
            </div>
          ))}
          {!loading && orderedCapabilities.length === 0 && (
            <span className="agent-capabilities-empty">Agent runtime 尚未就绪。</span>
          )}
        </div>
      </div>

      <div className="agent-capabilities-block">
        <div className="agent-capabilities-block-title">
          <div>
            <h3>权限策略</h3>
            <p>运行中也可以切换。进行中的任务和审批沿用原权限，新选择从下一轮生效。</p>
          </div>
          <select
            className="settings-select"
            value={settings.permissionMode}
            onChange={(event) =>
              updateSettings({ permissionMode: event.target.value as PermissionMode })
            }
          >
            {PERMISSION_MODE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <p className="agent-capabilities-note">
          “完全访问”允许本机 Agent 和所有 Bot
          以你的系统权限跨项目读写、删除、联网和执行命令，跳过人工审批和 AI
          审核。可直接关联云资源、部署和回滚已适配的 Worker、管理提醒与定时任务、操作已连接的自有
          Android 真机。此档覆盖 Bot 原有权限级别和外来内容确认，切回后恢复。在 CodexHost
          发送消息会开启该主机的对话。远程命令和文件修改会自动批准，提问交由 Agent
          自行处理。恶意网页或文件可能诱导 Agent 泄露数据或误删文件。
        </p>
        {settings.permissionMode === 'auto' && (
          <label className="agent-capabilities-note">
            <input
              type="checkbox"
              checked={settings.autoProjectAccess === 'machine'}
              onChange={(event) =>
                updateSettings({
                  autoProjectAccess: event.target.checked ? 'machine' : 'workspace',
                })
              }
            />{' '}
            自动模式下，普通本机项目的 Codex 和 Claude
            对话可访问全机，跨项目读写、删除和联网。Bot、后台和远程任务不因此扩权。
          </label>
        )}
        <p className="agent-capabilities-note">
          自动模式下，常规开发操作直接执行，风险操作交独立 AI
          审批，消耗模型额度。全机自动审批下，强推等高危操作需要本人确认，审核失败不会自动放行。AI
          可能误判，无法识别脚本内部的全部行为。停用全机访问可恢复原范围。
        </p>
        <p className="agent-capabilities-note">
          付款、验证码、扫码、人脸、电子签名、法律声明、账号与权限变更、浏览器未授权的对外提交仍由人处理，完全访问下遇到这些操作直接返回原因，不弹审批。远程服务自身的权限要求不变。
        </p>
        <label className="agent-capabilities-note">
          <input
            type="checkbox"
            checked={settings.personalSpaceFullAccess}
            onChange={(event) => updateSettings({ personalSpaceFullAccess: event.target.checked })}
          />{' '}
          “我的空间”的对话可访问全机：可读写这台电脑上你能访问的文件，命令可联网。不影响普通项目、Bot
          和定时任务。读到恶意内容时，Agent 可能被诱导读取或外发敏感文件。
        </label>
        <h4>最近的 AI 审核</h4>
        <AiReviews />
      </div>

      <div className="agent-capabilities-block">
        <div className="agent-capabilities-block-title">
          <div>
            <h3>内置工具</h3>
            <p>关闭后会从 SDK 工具列表移除，并拒绝已经缓存的旧调用。</p>
          </div>
          <span>
            {modules.reduce((sum, module) => sum + (module.enabled ? module.toolCount : 0), 0)}{' '}
            个已暴露
          </span>
        </div>

        <div className="agent-module-list">
          {modules.map((module) => {
            const expanded = expandedModules.has(module.id)
            return (
              <div className="agent-module" key={module.id}>
                <div className="agent-module-row">
                  <button
                    type="button"
                    className="agent-module-expand"
                    title={expanded ? '收起工具列表' : '展开工具列表'}
                    onClick={() =>
                      setExpandedModules((current) => toggleSetValue(current, module.id))
                    }
                  >
                    {expanded ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
                  </button>
                  <span
                    className={`agent-capability-dot ${module.available ? 'available' : 'unavailable'}`}
                  />
                  <div className="agent-module-copy">
                    <strong>{module.label}</strong>
                    <span>{module.description}</span>
                    {!module.available && <small>{module.reason}</small>}
                  </div>
                  <span className="agent-module-count">{module.toolCount} 个工具</span>
                  <Toggle
                    checked={module.enabled}
                    disabled={pendingModules.has(module.id)}
                    onChange={(enabled) => void toggleModule(module.id, enabled)}
                  />
                </div>
                {expanded && (
                  <div className="agent-tool-list">
                    {module.tools.map((tool) => (
                      <div className="agent-tool-row" key={tool.name}>
                        <code>{tool.name}</code>
                        <span>{tool.description}</span>
                        <em className={`agent-tool-risk ${tool.risk}`}>{riskLabel(tool.risk)}</em>
                      </div>
                    ))}
                    {module.id === 'web-search' && (
                      <WebSearchAccess onChanged={() => void refresh()} />
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

      <div
        className="agent-capabilities-block"
        ref={external}
        tabIndex={-1}
        data-setting-key="externalMcp"
      >
        <div className="agent-capabilities-block-title">
          <div>
            <h3>外部 MCP</h3>
            <p>
              配置全局共享，开关仅对当前本地项目生效。本机 Codex 和本机 Claude
              普通对话从下一轮开始连接。只启用可信的命令或地址。
            </p>
          </div>
          <div className="agent-capabilities-actions">
            <button
              type="button"
              className="agent-capabilities-icon-button"
              style={{ width: 'auto', whiteSpace: 'nowrap' }}
              onClick={() =>
                updateSearch({
                  open: true,
                  source: 'mcp',
                  ...(request?.preset ? {} : { query: '', index: 0 }),
                })
              }
            >
              {request?.preset ? '返回 MCP 广场' : 'MCP 广场'}
            </button>
            <button
              type="button"
              className="agent-capabilities-icon-button"
              title="从配置文件重新加载"
              onClick={() => void reloadExternalConfig()}
            >
              <IconRefresh size={13} />
            </button>
            <button
              type="button"
              className="agent-capabilities-add-button"
              onClick={() => setForm({ ...EMPTY_FORM })}
            >
              <IconPlus size={13} />
              添加
            </button>
          </div>
        </div>

        <div className="agent-mcp-list">
          {servers.map((server) => (
            <div
              className="agent-mcp-row"
              tabIndex={-1}
              data-server={server.name}
              key={server.name}
            >
              <span
                className={`agent-capability-dot ${server.enabled ? 'available' : 'disabled'}`}
              />
              <div className="agent-mcp-copy">
                <strong>{server.name}</strong>
                <span>
                  {server.transport.toUpperCase()} · {serverEndpoint(server)} ·{' '}
                  {server.enabled
                    ? (server.runtimeStatus ?? '已启用，等待下一轮连接')
                    : '当前项目已关闭'}
                  {server.credentialMissing
                    ? ' · 凭证引用缺失'
                    : server.credentialConfigured
                      ? ` · 凭证已保存（${[...server.envKeys, ...server.headerNames].length} 项）`
                      : ' · 无凭证'}
                </span>
              </div>
              <button type="button" onClick={() => void copyServer(server)}>
                复制
              </button>
              <button type="button" onClick={() => editServer(server)}>
                编辑
              </button>
              <button type="button" className="danger" onClick={() => void removeServer(server)}>
                删除
              </button>
              <Toggle checked={server.enabled} onChange={() => void toggleExternalServer(server)} />
            </div>
          ))}
          {servers.length === 0 && (
            <span className="agent-capabilities-empty">尚未配置外部 MCP Server。</span>
          )}
        </div>

        {form && (
          <McpServerForm
            form={form}
            saving={savingServer}
            onChange={setForm}
            onCancel={() => setForm(null)}
            onSave={() => void saveServer()}
          />
        )}

        <p className="agent-capabilities-note">
          环境变量和请求头由本地 CredentialService 保存；配置文件只含不可变 revision
          引用，页面不会读取 或回显凭证值。
        </p>
      </div>
    </section>
  )
}

function McpServerForm({
  form,
  saving,
  onChange,
  onCancel,
  onSave,
}: {
  form: McpFormState
  saving: boolean
  onChange: (form: McpFormState) => void
  onCancel: () => void
  onSave: () => void
}): React.ReactElement {
  const set = <K extends keyof McpFormState>(key: K, value: McpFormState[K]): void => {
    onChange({ ...form, [key]: value })
  }

  return (
    <div className="agent-mcp-form">
      <div className="agent-mcp-form-header">
        <strong>{form.originalName ? '编辑 MCP Server' : '添加 MCP Server'}</strong>
        <button type="button" title="关闭" onClick={onCancel}>
          <IconClose size={13} />
        </button>
      </div>
      {form.from && (
        <p className="wide">
          来自 MCP 广场 · {form.from}　请核对连接目标和所需权限。保存后默认关闭。
        </p>
      )}
      <label>
        <span>名称</span>
        <input
          value={form.name}
          placeholder="例如 knowledge"
          onChange={(event) => set('name', event.target.value)}
        />
      </label>
      <label>
        <span>传输</span>
        <select
          value={form.transport}
          onChange={(event) =>
            onChange({
              ...form,
              transport: event.target.value as ExternalMcpServer['transport'],
              template: undefined,
              values: undefined,
              from: undefined,
            })
          }
        >
          <option value="stdio">stdio</option>
          <option value="http">HTTP</option>
          <option value="sse">SSE</option>
        </select>
      </label>
      {form.transport === 'stdio' ? (
        <>
          <label className="wide">
            <span>命令</span>
            <input
              value={form.command}
              placeholder="npx"
              onChange={(event) => set('command', event.target.value)}
            />
          </label>
          <label className="wide">
            <span>参数</span>
            <textarea
              value={form.args}
              placeholder={'每行一个参数，例如\n-y\n@example/mcp-server'}
              onChange={(event) => set('args', event.target.value)}
            />
          </label>
          <label className="wide">
            <span>环境变量</span>
            <textarea
              value={form.env}
              placeholder={
                form.hasStoredCredentials
                  ? '留空则保留已保存凭证；输入 JSON 将创建新 revision'
                  : 'JSON 对象，例如 {"TOKEN":"..."}'
              }
              onChange={(event) => set('env', event.target.value)}
            />
          </label>
        </>
      ) : (
        <>
          <label className="wide">
            <span>URL</span>
            <input
              value={form.url}
              placeholder="https://example.com/mcp"
              onChange={(event) => set('url', event.target.value)}
            />
          </label>
          <label className="wide">
            <span>请求头</span>
            <textarea
              value={form.headers}
              placeholder={
                form.hasStoredCredentials
                  ? '留空则保留已保存凭证；输入 JSON 将创建新 revision'
                  : 'JSON 对象，例如 {"Authorization":"Bearer ..."}'
              }
              onChange={(event) => set('headers', event.target.value)}
            />
          </label>
        </>
      )}
      {form.template?.needsPath && (
        <p className="wide">请在参数末尾追加允许读写的目录绝对路径，每行一个。</p>
      )}
      {form.template?.fields?.map((key) => (
        <label className="wide" key={key}>
          <span>
            {key} · {form.template?.required?.includes(key) ? '必填' : '可选'}
          </span>
          <input
            type="password"
            autoComplete="off"
            value={form.values?.[key] ?? ''}
            placeholder={
              key.toLowerCase() === 'authorization'
                ? 'Bearer 加空格和访问令牌'
                : '填入后保存到本机凭证服务'
            }
            onChange={(e) => set('values', { ...form.values, [key]: e.target.value })}
          />
        </label>
      ))}
      {form.hasStoredCredentials && (
        <label className="wide agent-mcp-enabled">
          <input
            type="checkbox"
            checked={form.clearCredentials}
            onChange={(event) => set('clearCredentials', event.target.checked)}
          />
          <span>保存时清除当前凭证 revision</span>
        </label>
      )}
      <div className="agent-mcp-form-footer">
        <label className="agent-mcp-enabled">
          <Toggle checked={form.enabled} onChange={(enabled) => set('enabled', enabled)} />
          <span>启用</span>
        </label>
        <div>
          <button type="button" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="primary" disabled={saving} onClick={onSave}>
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  )
}

function buildServer(form: McpFormState): ExternalMcpServerInput {
  const name = form.name.trim()
  if (!/^[A-Za-z0-9_-]+$/.test(name)) {
    throw new Error('MCP 名称只能包含字母、数字、下划线和连字符')
  }
  if (form.transport === 'stdio') {
    const command = form.command.trim()
    if (!command) throw new Error('stdio MCP 必须填写命令')
    if (
      form.template?.needsPath &&
      !form.args
        .split('\n')
        .slice(form.template.args?.length ?? 0)
        .some((line) => /^(?:\/|[a-z]:[\\/])/i.test(line.trim()))
    )
      throw Error('请在参数末尾追加允许访问的目录绝对路径')
    const credentials = buildCredentialMutation(form, 'env')
    return {
      name,
      transport: 'stdio',
      command,
      args: form.args
        .split('\n')
        .map((item) => item.trim())
        .filter(Boolean),
      ...(credentials !== undefined ? { credentials } : {}),
      enabled: form.enabled,
    }
  }

  const url = form.url.trim()
  if (!/^https?:\/\//i.test(url)) throw new Error('请填写 http 或 https MCP URL')
  const credentials = buildCredentialMutation(form, 'headers')
  return {
    name,
    transport: form.transport,
    url,
    ...(credentials !== undefined ? { credentials } : {}),
    enabled: form.enabled,
  }
}

function buildCredentialMutation(
  form: McpFormState,
  kind: 'env' | 'headers',
): ExternalMcpServerInput['credentials'] | undefined {
  if (form.clearCredentials) return null
  const raw = kind === 'env' ? form.env : form.headers
  const parsed = parseRecord(raw, kind === 'env' ? '环境变量' : '请求头') ?? {}
  const values = {
    ...parsed,
    ...Object.fromEntries(Object.entries(form.values ?? {}).filter(([, v]) => v.trim())),
  }
  for (const key of form.template?.required ?? []) {
    if (!Object.hasOwn(values, key) || !values[key].trim()) throw Error('请填写 ' + key)
  }
  return Object.keys(values).length ? { [kind]: values } : undefined
}

function parseRecord(value: string, label: string): Record<string, string> | undefined {
  if (!value.trim()) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error(`${label}必须是合法 JSON 对象`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label}必须是 JSON 对象`)
  }
  const entries = Object.entries(parsed)
  if (entries.some(([, item]) => typeof item !== 'string')) {
    throw new Error(`${label}的值必须都是字符串`)
  }
  return Object.fromEntries(entries) as Record<string, string>
}

function serverEndpoint(server: ExternalMcpServer): string {
  if (server.transport === 'stdio') return server.command || '未配置命令'
  return server.url || '未配置 URL'
}

function riskLabel(risk: 'read' | 'write' | 'destructive'): string {
  if (risk === 'read') return '只读'
  if (risk === 'destructive') return '高风险'
  return '写入'
}

function toggleSetValue(current: Set<string>, value: string): Set<string> {
  const next = new Set(current)
  if (next.has(value)) next.delete(value)
  else next.add(value)
  return next
}

function errorMessage(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}
