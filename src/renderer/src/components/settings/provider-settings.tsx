import { isWindowsPlatform } from '@shared/windows-platform'
import { revealSettingsItem } from './settings-navigation'
import { useEffect, useState, useRef, type ReactNode } from 'react'
import {
  type ConnectionAction,
  type ConnectionState,
  type Consumer,
  type ModelConnection,
  type ModelProvider,
  type ModelSelection,
  type NewBinding,
  modelProviders,
  providerConsumers,
  consumerNames,
  providerNames,
  providerDomains,
  optionsFor,
  type GoUsage,
} from '@shared/model-connections'
import { useWebSearchStatus } from './use-web-search-usage'
import { startModelConversation } from '../../features/agent-composer/start-model-conversation'
import { Controls, useOpenCode } from './opencode-settings'
import { WebSearchConnectionForm } from './web-search-settings'
import './provider-settings.css'

type Page = 'provider-keys' | 'agent-models' | 'search-service'
type Agent = Exclude<Consumer, 'search'>
type Props = {
  section: Page
  selected?: ModelProvider
  agent: Agent
  onSelect: (agent: Agent, provider?: ModelProvider) => void
  navigate: (
    section:
      | Page
      | 'connections'
      | 'components'
      | 'model-usage'
      | 'agent-capabilities'
      | 'compute-slots',
    service?: 'claude' | 'opencode' | 'meshy',
    provider?: ModelProvider,
  ) => void
  onRefresh: () => Promise<void>
  onBusy: (busy: boolean) => void
  onDirty: (dirty: boolean) => void
  externalDirty?: boolean
  claudeAdvanced?: ReactNode
  storageSettings?: ReactNode
}
const effortNames = {
  default: '模型默认',
  high: '高',
  low: '低',
  medium: '中',
  xhigh: '极高',
  on: '开启',
  off: '关闭',
}
const billing = {
  deepseek: 'DeepSeek 账户余额',
  openai: 'OpenAI 项目额度',
  anthropic: 'Anthropic API',
  'opencode-go': 'Go 订阅',
}
const keyHints = {
  deepseek: 'sk-…',
  openai: 'sk-proj-…',
  anthropic: 'sk-ant-…',
  'opencode-go': '',
}
const useHints = {
  claude: '用于内置 Claude Code 对话，不改变 Studio 默认 Agent',
  opencode: '用于本机 OpenCode 对话，验证后自动选中兼容模型',
  search: '默认不勾选；勾选后仅指定搜索密钥来源，仍需在联网搜索页启用',
}
const uses = (c: ModelConnection) => providerConsumers[c.provider].filter((f) => c.bindings[f])
const agentProviders = (f: Consumer) =>
  modelProviders.filter((p) => providerConsumers[p].includes(f))
export function ProviderSettings({
  section,
  selected,
  agent,
  onSelect,
  navigate,
  onRefresh,
  onBusy,
  onDirty,
  externalDirty = false,
  claudeAdvanced,
  storageSettings,
}: Props) {
  const [state, setState] = useState<ConnectionState>()
  const {
    status: search,
    failed: searchFailed,
    refresh: refreshSearch,
  } = useWebSearchStatus(section === 'search-service')
  const [selectedId, setSelectedId] = useState('')
  const [running, setRunning] = useState<ConnectionAction['action']>()
  const busy = running !== undefined
  const [copiedId, setCopiedId] = useState('')
  const copyTimer = useRef<number | undefined>(undefined)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editor, setEditor] = useState<'add' | 'replace' | 'rename'>()
  const [name, setName] = useState('')
  const [secret, setSecret] = useState('')
  const [showName, setShowName] = useState(false)
  // Undefined means untouched, so defaults keep following the current connections.
  const [defaultChoice, setDefaultChoice] = useState<boolean>()
  const [takeOver, setTakeOver] = useState(false)
  const [checks, setChecks] = useState<Partial<Record<Consumer, boolean>>>({})
  // Only the search page still confirms before linking: it resets search verification.
  const [pending, setPending] = useState<ModelConnection>()
  const [confirmAction, setConfirmAction] = useState<
    | { kind: 'remove'; item: ModelConnection }
    | { kind: 'unlink'; item: ModelConnection; consumer: Consumer }
    | null
  >(null)
  const mounted = useRef(true)
  const component = useOpenCode()
  const editingKeys = section === 'provider-keys'
  const web = section === 'search-service'
  const feature: Consumer = web ? 'search' : agent
  const all = state?.items ?? []
  const version = state?.version ?? ''
  const preferred = (f: Consumer) => all.find((c) => c.bindings[f]?.preferred)
  const provider = web
    ? 'deepseek'
    : (selected ??
      (editingKeys ? 'deepseek' : (preferred(feature)?.provider ?? agentProviders(agent)[0])))
  const accounts = all.filter((c) => c.provider === provider)
  const owner = (f: Consumer) => accounts.find((c) => c.bindings[f])
  const linked = owner(feature)
  const item = editingKeys ? (accounts.find((c) => c.id === selectedId) ?? accounts[0]) : linked
  const quota = item && state?.quotas[item.id]
  const blocked =
    quota && Object.values(quota).some((w) => w.status === 'rate-limited' || w.percent >= 100)
  const binding = item?.bindings[feature]
  const adding = editor === 'add' || (!editingKeys && !web && !!state && !accounts.length)
  const form = adding ? 'add' : editor
  const dirty = Boolean(editor || pending || secret || name)
  // Agent pages and single-purpose providers have one obvious target. DeepSeek keys can pick several.
  const target = web
    ? undefined
    : !editingKeys
      ? agent
      : providerConsumers[provider].length === 1
        ? providerConsumers[provider][0]
        : undefined
  const targetOwner = target && owner(target)
  const makeDefault = defaultChoice ?? !preferred(target ?? feature)
  // Replacing the key behind the default connection keeps that consumer usable by default.
  const inheritsDefault = (f: Consumer) =>
    f === 'search' || !preferred(f) || !!owner(f)?.bindings[f]?.preferred
  const checked = (f: Consumer) => checks[f] ?? (f !== 'search' && !owner(f))
  const newBindings: NewBinding[] = target
    ? targetOwner
      ? takeOver
        ? [{ consumer: target, preferred: inheritsDefault(target) }]
        : []
      : [{ consumer: target, preferred: makeDefault }]
    : web
      ? []
      : providerConsumers[provider]
          .filter(checked)
          .map((f) => ({ consumer: f, preferred: inheritsDefault(f) }))
  const defaultName = () => {
    const base = providerNames[provider]
    if (!accounts.length) return base + ' 主账户'
    let n = accounts.length + 1
    while (accounts.some((c) => c.label === base + ' ' + n)) n++
    return base + ' ' + n
  }
  const invalidModel = binding && item && !web && !item.models.includes(binding.model)
  useEffect(() => {
    mounted.current = true
    const load = async () => {
      try {
        const r = await window.cclinkStudio.credentials.connections({ action: 'status' })
        if (!mounted.current) return
        if (r.success) setState(r.state)
        else setError(r.error)
      } catch {
        if (mounted.current) setError('读取连接失败，请检查凭证服务')
      }
    }
    void load()
    return () => {
      mounted.current = false
      window.clearTimeout(copyTimer.current)
    }
  }, [])
  useEffect(() => {
    onDirty(dirty)
    return () => onDirty(false)
  }, [dirty, onDirty])
  const clean = () => {
    window.clearTimeout(copyTimer.current)
    setCopiedId('')
    setSecret('')
    setName('')
    setShowName(false)
    setDefaultChoice(undefined)
    setTakeOver(false)
    setChecks({})
    setEditor(undefined)
    setPending(undefined)
    setConfirmAction(null)
    setError('')
    setNotice('')
  }
  // Never carry a typed key over to another provider or Agent.
  useEffect(clean, [section, provider, agent])
  const run = async (input: ConnectionAction, message = '') => {
    if (busy) return
    setRunning(input.action)
    setCopiedId('')
    onBusy(true)
    if (input.action !== 'open') setSecret('')
    setError('')
    setNotice('')
    try {
      const result = await window.cclinkStudio.credentials.connections(input)
      if (!result.success) throw Error(result.error)
      if (!mounted.current) return
      setState(result.state)
      if (input.action === 'open') return
      if (input.action === 'copy') {
        setCopiedId(input.id)
        window.clearTimeout(copyTimer.current)
        copyTimer.current = window.setTimeout(() => setCopiedId(''), 2000)
        return
      }
      if (input.action === 'add')
        setSelectedId(result.state.items.find((i) => !all.some((a) => a.id === i.id))?.id ?? '')
      clean()
      setNotice(message)
      await Promise.all([onRefresh(), refreshSearch(), component.run({ action: 'status' })])
    } catch (e) {
      if (!mounted.current) return
      setError(e instanceof Error ? e.message : '连接更新失败')
      const fresh = await window.cclinkStudio.credentials
        .connections({ action: 'status' })
        .catch(() => null)
      if (!mounted.current) return
      if (fresh?.success) {
        if (fresh.state.version !== version) {
          setEditor(undefined)
          setPending(undefined)
          setConfirmAction(null)
        }
        setState(fresh.state)
      }
    } finally {
      if (mounted.current) setRunning(undefined)
      onBusy(false)
    }
  }
  const change = (p: ModelProvider, id = '') => {
    if (dirty && !window.confirm('放弃未提交的输入？')) return
    clean()
    onSelect(agent, p)
    setSelectedId(id)
  }
  const edit = (kind: NonNullable<typeof editor>) => {
    clean()
    setName(kind === 'add' ? (editingKeys || web ? defaultName() : '') : (item?.label ?? ''))
    setEditor(kind)
  }
  const open = (page: 'usage' | 'keys') => void run({ action: 'open', provider, page })
  const impact = (c: ModelConnection) =>
    uses(c)
      .map((f) => consumerNames[f] + (f !== 'search' && c.bindings[f]?.preferred ? '（默认）' : ''))
      .join('、') || '暂无关联'
  const begin = (c: ModelConnection) => {
    clean()
    setPending(c)
  }
  const connect = (
    c: ModelConnection,
    f: Consumer,
    preferredNow: boolean,
    model?: string,
    effort?: ModelSelection['effort'],
    message = '已保存，已有会话不受影响。',
  ) => {
    void run(
      { action: 'bind', id: c.id, consumer: f, version, model, preferred: preferredNow, effort },
      f === 'search' ? '搜索密钥已关联，请到联网搜索页验证并启用。' : message,
    )
  }
  const enable = (c: ModelConnection, f: Consumer, preferredNow = inheritsDefault(f)) =>
    connect(
      c,
      f,
      preferredNow,
      undefined,
      undefined,
      `${consumerNames[f]} 已启用「${c.label}」，仅对新会话生效。`,
    )
  const addKey = () => {
    const names = newBindings.map((b) => consumerNames[b.consumer]).join('、')
    void run(
      {
        action: 'add',
        provider,
        label: name.trim() || defaultName(),
        key: secret,
        version,
        // The search page only stores the key, as before.
        ...(web ? {} : { bindings: newBindings }),
      },
      names
        ? `已验证并启用 ${names}。` +
            (newBindings.some((b) => b.consumer === 'search')
              ? '联网搜索仍需到联网搜索页验证并启用。'
              : '')
        : web && isWindowsPlatform() && !preferred('opencode')
          ? '已验证并保存，已设为 OpenCode 默认连接，可以开始对话。'
          : web
            ? '已验证并保存，请选择用途。'
            : '已验证并保存，现有功能继续使用原密钥。',
    )
  }
  const linkAction = (c: ModelConnection, f: Consumer) => {
    const old = owner(f)
    return old?.id === c.id ? (
      <div className="mc-inline">
        <button
          type="button"
          className="mc-btn-ghost mc-btn-sm"
          onClick={() =>
            navigate(
              f === 'search' ? 'search-service' : 'agent-models',
              f === 'search' ? undefined : f,
              provider,
            )
          }
        >
          设置
        </button>
        <button
          type="button"
          className="mc-remove mc-btn-sm"
          onClick={() => setConfirmAction({ kind: 'unlink', item: c, consumer: f })}
        >
          解除
        </button>
      </div>
    ) : (
      <button type="button" className="mc-btn-sm" onClick={() => enable(c, f)}>
        {old ? '改用此密钥' : '一键启用'}
      </button>
    )
  }
  const header = (
    <div className="mc-row mc-header">
      <div>
        <h1>{editingKeys ? '服务商与密钥' : web ? '联网搜索' : 'Agent 与模型'}</h1>
        <small>
          {editingKeys
            ? '在本机保存一次，单用途自动启用，多用途同屏按需勾选。'
            : web
              ? '按服务配置凭证。默认策略对所有项目生效，任务可以临时指定。'
              : '管理可用连接和新会话偏好。Studio 默认 Agent ' +
                (isWindowsPlatform() ? '为 OpenCode。' : '仍为 Codex。')}
        </small>
      </div>
      {editingKeys ? (
        Boolean(item) &&
        editor !== 'add' && (
          <button type="button" disabled={busy} className="mc-primary" onClick={() => edit('add')}>
            ＋ 添加密钥
          </button>
        )
      ) : !web ? (
        <button
          type="button"
          className="mc-btn-ghost"
          onClick={() => navigate('provider-keys', undefined, provider)}
        >
          管理密钥 →
        </button>
      ) : null}
    </div>
  )
  if (!state)
    return (
      <section className="mc api-connections">
        {header}
        <p role="status">{error || '正在读取本机连接…'}</p>
        {!editingKeys && !web && agent === 'claude' && claudeAdvanced}
      </section>
    )
  const quotaPanel = provider === 'opencode-go' && item && (
    <div className="mc-card">
      <div className="mc-row">
        <b>订阅已用比例</b>
        <button onClick={() => void run({ action: 'quota', id: item.id, version })}>
          刷新用量
        </button>
      </div>
      {quota ? <QuotaMeters quota={quota} /> : <small>发送前检查订阅资格及用量。</small>}
      <p className="mc-warn">
        {blocked ? '额度已用尽，已暂停。' : ''}控制台若开启 Use balance，可能扣工作区余额。
        <button onClick={() => open('usage')}>查看控制台 ↗</button>
      </p>
    </div>
  )
  const accountOptions = accounts.map((c) => (
    <option key={c.id} value={c.id}>
      {c.label} · {impact(c)}
    </option>
  ))
  const accountPicker = (
    <div className="mc-card">
      <label>
        共用已保存的 DeepSeek 密钥
        <select
          value={linked?.id ?? ''}
          onChange={(e) => {
            const next = accounts.find((a) => a.id === e.target.value)
            if (next) begin(next)
          }}
        >
          {!linked && <option value="">请选择已保存的账户</option>}
          {accountOptions}
        </select>
      </label>
    </div>
  )
  const keyActions = (
    <div className="mc-inline">
      <button type="button" className="mc-btn-sm" onClick={() => edit('add')}>
        ＋ 添加密钥
      </button>
      <button
        type="button"
        className="mc-btn-ghost mc-btn-sm"
        onClick={() => navigate('provider-keys', undefined, provider)}
      >
        管理密钥 ↗
      </button>
    </div>
  )
  const currentKey =
    linked &&
    (accounts.length === 1 ? (
      <div className="mc-compact-key">
        <div className="mc-key-identity">
          <span className="mc-dot-ok" aria-hidden="true" />
          <strong>{linked.label}</strong>
          <span className="mc-key-mask" aria-label={linked.label + ' 密钥已隐藏'}>
            ••••••••
          </span>
          <span className="mc-key-origin">
            {binding?.preferred ? consumerNames[agent] + ' 新会话默认' : '可选连接'}
          </span>
        </div>
        {keyActions}
      </div>
    ) : (
      <div className="mc-card mc-row mc-key-switch">
        <label>
          当前使用的密钥（共 {accounts.length} 把）
          <select
            value={linked.id}
            onChange={(e) => {
              const next = accounts.find((a) => a.id === e.target.value)
              if (next) enable(next, agent, !!binding?.preferred)
            }}
          >
            {accountOptions}
          </select>
        </label>
        {keyActions}
      </div>
    ))
  const defaultCheck = target && (
    <label className="mc-check">
      <input
        type="checkbox"
        checked={makeDefault}
        onChange={(e) => setDefaultChoice(e.target.checked)}
      />
      <span>
        设为 {consumerNames[target]} 新会话默认连接
        <small>
          {preferred(target)
            ? `当前默认：${preferred(target)!.label}（不勾选则保留原默认）`
            : '当前尚无默认连接，推荐勾选'}
        </small>
      </span>
    </label>
  )
  const reuse = accounts.find((c) => c.id === selectedId) ?? accounts[0]
  const reuseCard = reuse && (
    <div className="mc-card" role="region" aria-label="使用已保存的密钥">
      <div className="mc-row">
        <div>
          <h3>直接使用已保存的 {providerNames[provider]} 密钥</h3>
          <small>无需重新粘贴，不影响其他功能的现有设置。</small>
        </div>
        <button type="button" className="mc-btn-ghost mc-btn-sm" onClick={() => edit('add')}>
          改用新密钥
        </button>
      </div>
      {accounts.length > 1 ? (
        <label>
          选择已有密钥
          <select value={reuse.id} onChange={(e) => setSelectedId(e.target.value)}>
            {accountOptions}
          </select>
        </label>
      ) : (
        <div className="mc-key-identity mc-key-box">
          <strong>{reuse.label}</strong>
          <span className="mc-key-mask" aria-label={reuse.label + ' 密钥已隐藏'}>
            ••••••••
          </span>
          <span className="mc-key-origin">当前用于：{impact(reuse)}</span>
        </div>
      )}
      {defaultCheck}
      <small>
        会话和工具结果将发送至 {providerDomains[provider]}，模型调用按 {billing[provider]}{' '}
        计费，不会扩大现有工具权限，也不会自动开启联网搜索。
      </small>
      <div className="mc-inline">
        <button
          type="button"
          className="mc-primary"
          onClick={() => enable(reuse, agent, makeDefault)}
        >
          {running === 'bind' ? '正在验证可用模型…' : `直接使用「${reuse.label}」`}
        </button>
      </div>
    </div>
  )
  const usageFields = target ? (
    targetOwner ? (
      <label className="mc-check">
        <input type="checkbox" checked={takeOver} onChange={(e) => setTakeOver(e.target.checked)} />
        <span>
          保存后立即让 {consumerNames[target]} 改用这把密钥
          <small>
            不勾选则仅保存备用，当前继续使用「{targetOwner.label}」
            {inheritsDefault(target) && '；改用后作为新会话默认连接'}
          </small>
        </span>
      </label>
    ) : (
      defaultCheck
    )
  ) : (
    <div role="group" aria-label="同时启用以下功能">
      <b>同时启用以下功能（可多选，后续随时可调）</b>
      <div className="mc-check-grid">
        {providerConsumers[provider].map((f) => (
          <label key={f} className="mc-check">
            <input
              type="checkbox"
              checked={checked(f)}
              onChange={(e) => setChecks({ ...checks, [f]: e.target.checked })}
            />
            <span>
              <strong>{consumerNames[f]}</strong>
              <small>
                {useHints[f]}
                {owner(f) &&
                  `。当前使用「${owner(f)!.label}」，勾选后改用此密钥` +
                    (f === 'search' ? '，需重新验证搜索' : '')}
              </small>
            </span>
          </label>
        ))}
      </div>
    </div>
  )
  const prior = pending && owner('search')
  return (
    <section className="mc api-connections">
      {header}
      <fieldset disabled={busy} className={web ? 'mc-web' : 'mc-layout'}>
        {!web && (
          <nav className="mc-nav" aria-label={editingKeys ? '模型服务商' : '运行环境'}>
            <small>{editingKeys ? '模型服务商' : '使用 Studio 密钥'}</small>
            {editingKeys
              ? modelProviders.map((p) => {
                  const count = all.filter((c) => c.provider === p).length
                  return (
                    <button
                      type="button"
                      key={p}
                      ref={provider === p ? revealSettingsItem : undefined}
                      aria-pressed={provider === p}
                      onClick={() => change(p)}
                    >
                      <b>{providerNames[p]}</b>
                      <small className="mc-nav-sub">
                        {count > 0 ? (
                          <>
                            <span className="mc-dot-ok" aria-hidden="true" />
                            {count} 把密钥
                          </>
                        ) : (
                          '未配置'
                        )}
                      </small>
                    </button>
                  )
                })
              : (['claude', 'opencode'] as const).map((f) => (
                  <button
                    type="button"
                    key={f}
                    ref={f === agent ? revealSettingsItem : undefined}
                    aria-pressed={f === agent}
                    onClick={() => {
                      if ((dirty || externalDirty) && !window.confirm('放弃未提交的输入？')) return
                      clean()
                      onSelect(f)
                    }}
                  >
                    <b>{consumerNames[f]}</b>
                    <small>{preferred(f)?.label ?? '未设默认'}</small>
                  </button>
                ))}
            {editingKeys ? (
              <div className="mc-nav-footnote">
                智谱、通义、Kimi 等仅限内置 Claude Code 的专用配置，可在「Agent 与模型」中设置。
              </div>
            ) : (
              <>
                <small>独立登录</small>
                <button type="button" onClick={() => navigate('compute-slots')}>
                  本机 Codex / Claude<small>查看个人登录与额度</small>
                </button>
              </>
            )}
          </nav>
        )}
        <div className="mc-detail">
          {!editingKeys && !web && (
            <>
              {agent === 'opencode' ? (
                <div className="mc-row mc-card">
                  <div>
                    <b>本机 OpenCode</b>
                    <small>
                      {component.status?.version
                        ? 'Studio 管理 · ' + component.status.version
                        : '未安装 · 可先关联密钥'}
                    </small>
                  </div>
                  <Controls state={component} />
                </div>
              ) : (
                <div className="mc-row">
                  <h2>内置 Claude Code</h2>
                </div>
              )}
              <div className="mc-inline">
                {agentProviders(agent).map((p) => (
                  <button key={p} aria-pressed={p === provider} onClick={() => change(p)}>
                    {all.some((c) => c.provider === p && c.bindings[agent]) && (
                      <span className="mc-dot-ok" aria-hidden="true" />
                    )}
                    {providerNames[p]}
                    {preferred(agent)?.provider === p ? ' · 默认' : ''}
                  </button>
                ))}
              </div>
            </>
          )}
          {!web && (
            <div className="mc-row mc-provider-head">
              <div>
                <h2>{providerNames[provider]}</h2>
                <small>
                  {providerDomains[provider]} · {billing[provider]}
                </small>
              </div>
              <div className="mc-inline">
                {editingKeys && item && (
                  <button
                    type="button"
                    className="mc-btn-ghost mc-btn-sm"
                    onClick={() =>
                      void run({ action: 'refresh', version, id: item.id }, '可用模型已刷新')
                    }
                  >
                    刷新模型
                  </button>
                )}
                {editingKeys ? (
                  <button
                    type="button"
                    className="mc-btn-ghost mc-btn-sm"
                    onClick={() => open('keys')}
                  >
                    获取密钥 ↗
                  </button>
                ) : (
                  <button
                    type="button"
                    className="mc-btn-ghost mc-btn-sm"
                    onClick={() => open('usage')}
                  >
                    查看账单 ↗
                  </button>
                )}
              </div>
            </div>
          )}
          {editingKeys && accounts.length > 0 && !editor && !pending && (
            <div className="mc-inline mc-key-tabs-bar">
              <div className="mc-segmented" role="group" aria-label="已保存密钥">
                {accounts.map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    aria-pressed={item?.id === c.id}
                    onClick={() => change(provider, c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="mc-btn-ghost mc-tab-add"
                aria-label={'添加另一把 ' + providerNames[provider] + ' 密钥'}
                title={'添加另一把 ' + providerNames[provider] + ' 密钥'}
                onClick={() => edit('add')}
              >
                ＋
              </button>
            </div>
          )}
          {form && (
            <form
              className="mc-card"
              onSubmit={(e) => {
                e.preventDefault()
                if (form === 'add') addKey()
                if (editor === 'rename' && item)
                  void run(
                    { action: 'rename', id: item.id, label: name.trim(), version },
                    '名称已更新',
                  )
                if (editor === 'replace' && item)
                  void run(
                    { action: 'replace', id: item.id, key: secret, version },
                    '已替换密钥，原会话保留历史。',
                  )
              }}
            >
              <div className="mc-row">
                <div>
                  <h3>
                    {form === 'add'
                      ? editingKeys || web || linked
                        ? '添加'
                        : '配置'
                      : form === 'rename'
                        ? '重命名'
                        : '替换'}{' '}
                    {providerNames[provider]} 密钥
                  </h3>
                  {form === 'add' && target && (
                    <small>
                      {targetOwner
                        ? '默认仅保存备用，不影响当前使用的密钥。'
                        : `保存即自动启用 ${consumerNames[target]}，无需再去关联。`}
                    </small>
                  )}
                </div>
                {!editingKeys && !web && (
                  <button
                    type="button"
                    className="mc-btn-ghost mc-btn-sm"
                    onClick={() => open('keys')}
                  >
                    获取密钥 ↗
                  </button>
                )}
              </div>
              {(form === 'rename' || (form === 'add' && (editingKeys || web))) && (
                <label>
                  本机名称
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    maxLength={36}
                  />
                </label>
              )}
              {form !== 'rename' && (
                <>
                  <label>
                    {provider === 'opencode-go' ? '订阅个人 Key' : 'API Key'}
                    <input
                      type="password"
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={keyHints[provider]}
                      maxLength={2048}
                      required
                    />
                  </label>
                  {form === 'add' && !editingKeys && !web && (
                    <div>
                      <button
                        type="button"
                        className="mc-optional-toggle"
                        aria-expanded={showName}
                        onClick={() => setShowName(!showName)}
                      >
                        {showName ? '▾' : '▸'} 自定义密钥名称（默认：{defaultName()}）
                      </button>
                      {showName && (
                        <input
                          aria-label="密钥名称"
                          value={name}
                          placeholder={defaultName()}
                          onChange={(e) => setName(e.target.value)}
                          maxLength={36}
                        />
                      )}
                    </div>
                  )}
                  {form === 'add' && !web && usageFields}
                  <small>
                    仅向 {providerDomains[provider]}{' '}
                    验证，不发送对话。密钥明文保存在本机，不随项目同步。
                    {form === 'add' &&
                      !editingKeys &&
                      provider === 'deepseek' &&
                      `仅用于${consumerNames[agent]}，不会自动开启联网搜索或影响${consumerNames[agent === 'claude' ? 'opencode' : 'claude']}。`}
                  </small>
                </>
              )}
              {form === 'replace' && item && (
                <p className="mc-warn">
                  影响 {impact(item)}。旧会话保留历史，搜索需重新验证。只改一个用途请另加密钥。
                </p>
              )}
              <div className="mc-inline">
                <button type="submit" className="mc-primary">
                  {running === 'add'
                    ? '正在验证…'
                    : form === 'add'
                      ? newBindings.length
                        ? '验证并启用'
                        : '验证并保存'
                      : form === 'rename'
                        ? '保存名称'
                        : '验证并替换'}
                </button>
                {editor && (
                  <button type="button" onClick={clean}>
                    取消
                  </button>
                )}
              </div>
            </form>
          )}
          {pending && (
            <div className="mc-card" role="region" aria-label="确认关联">
              <h3>关联联网搜索</h3>
              <p>
                {prior ? prior.label + ' → ' : ''}
                {pending.label} · {billing[provider]} · {providerDomains[provider]}
              </p>
              <small>选择账户后需验证并启用搜索。验证可能按次计费。</small>
              <div className="mc-inline">
                <button className="mc-primary" onClick={() => connect(pending, 'search', true)}>
                  确认关联
                </button>
                <button onClick={clean}>取消</button>
              </div>
            </div>
          )}
          {((busy && running !== 'copy') || error || notice) && (
            <div className={error ? 'mc-warn' : 'mc-note'} role="status">
              {busy ? '正在处理…' : error || notice}
            </div>
          )}
          {editingKeys &&
            !editor &&
            !pending &&
            (item ? (
              <>
                <div className="mc-card mc-key-card">
                  <div className="mc-row mc-key-summary">
                    <div className="mc-key-identity">
                      <span className="mc-key-mask" aria-label={item.label + ' 密钥已隐藏'}>
                        ••••••••
                      </span>
                      <span className="mc-key-origin">
                        {item.id.includes(':legacy-') ? '沿用原有配置' : '已保存 · 仅本机'}
                      </span>
                    </div>
                    <div className="mc-inline">
                      <button
                        type="button"
                        className="mc-copy mc-btn-sm"
                        title="复制当前账户的完整 API Key 到系统剪贴板"
                        aria-live="polite"
                        data-copied={copiedId === item.id}
                        onClick={() => void run({ action: 'copy', id: item.id, version })}
                      >
                        {copiedId === item.id ? '已复制' : '复制'}
                      </button>
                      <button
                        type="button"
                        className="mc-btn-ghost mc-btn-sm"
                        onClick={() => edit('rename')}
                      >
                        改名
                      </button>
                      <button
                        type="button"
                        className="mc-btn-ghost mc-btn-sm"
                        onClick={() => edit('replace')}
                      >
                        替换
                      </button>
                      <button
                        type="button"
                        className="mc-remove mc-btn-sm"
                        onClick={() => setConfirmAction({ kind: 'remove', item })}
                      >
                        移除
                      </button>
                    </div>
                  </div>
                  {confirmAction?.kind === 'remove' && confirmAction.item.id === item.id && (
                    <div className="mc-confirm-bar" role="alert">
                      <div className="mc-confirm-text">
                        <strong>确认移除本机密钥「{item.label}」？</strong>
                        <small>
                          影响：{impact(item)}
                          。相关对话保留历史，不再自动调用；仅移除本机记录，不取消订阅。
                        </small>
                      </div>
                      <div className="mc-inline">
                        <button
                          type="button"
                          className="mc-danger-solid mc-btn-sm"
                          onClick={() =>
                            void run({ action: 'remove', id: item.id, version }, '已移除本机密钥')
                          }
                        >
                          确认移除
                        </button>
                        <button
                          type="button"
                          className="mc-btn-sm"
                          onClick={() => setConfirmAction(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                {quotaPanel}
                <div className="mc-card mc-uses-card">
                  <div className="mc-row mc-card-head">
                    <h3>使用这把密钥的功能</h3>
                    <small>
                      已关联 {uses(item).length} / {providerConsumers[provider].length}
                    </small>
                  </div>
                  <div>
                    {providerConsumers[provider].map((f) => {
                      const b = item.bindings[f],
                        current = owner(f)
                      return (
                        <div key={f} className="mc-row mc-use">
                          <div>
                            <strong>{consumerNames[f]}</strong>
                            {b && <span>已关联</span>}
                            <small>
                              {b
                                ? f === 'search'
                                  ? (search?.providers.find((r) => r.id === 'deepseek')?.enabled
                                      ? '已启用'
                                      : '尚未启用') +
                                    ' · ' +
                                    (search?.monthlyLimit
                                      ? '每月上限 ' + search.monthlyLimit + ' 次'
                                      : '无月上限')
                                  : b.model + (b.preferred ? ' · 新会话默认' : ' · 可选连接')
                                : current
                                  ? '当前使用「' + current.label + '」'
                                  : '未启用'}
                            </small>
                          </div>
                          {linkAction(item, f)}
                        </div>
                      )
                    })}
                  </div>
                  {confirmAction?.kind === 'unlink' && confirmAction.item.id === item.id && (
                    <div className="mc-confirm-bar" role="alert">
                      <div className="mc-confirm-text">
                        <strong>
                          确认解除「{consumerNames[confirmAction.consumer]}」与「{item.label}
                          」的关联？
                        </strong>
                        <small>对应默认值将清除，相关会话保留历史，其他用途不受影响。</small>
                      </div>
                      <div className="mc-inline">
                        <button
                          type="button"
                          className="mc-danger-solid mc-btn-sm"
                          onClick={() =>
                            void run(
                              {
                                action: 'unlink',
                                id: item.id,
                                consumer: confirmAction.consumer,
                                version,
                              },
                              '已解除关联',
                            )
                          }
                        >
                          确认解除
                        </button>
                        <button
                          type="button"
                          className="mc-btn-sm"
                          onClick={() => setConfirmAction(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="mc-card-note">
                    {provider === 'deepseek'
                      ? '共用密钥会使用同一账户余额。模型调用和联网搜索分开统计，搜索仍遵守独立的每月上限。'
                      : '仅允许已关联的功能使用此密钥。本机个人登录不受影响。'}
                  </div>
                </div>
              </>
            ) : (
              <div className="mc-empty-card">
                <h3>还没有 {providerNames[provider]} 密钥</h3>
                <small>
                  {target
                    ? `填入密钥并验证通过后，将自动启用 ${consumerNames[target]}。`
                    : '填入密钥时可直接勾选要启用的功能（默认不开启联网搜索）。'}
                </small>
                <button type="button" className="mc-primary" onClick={() => edit('add')}>
                  添加 {providerNames[provider]} 密钥
                </button>
              </div>
            ))}
          {!editingKeys && !pending && !form && (
            <>
              {!web && (currentKey ?? reuseCard)}
              {web ? (
                <WebSearchConnectionForm
                  key={linked?.rev + ':' + binding?.generation}
                  accountPicker={accountPicker}
                  searchFailed={searchFailed}
                  onAccountMenuClose={() => setConfirmAction(null)}
                  accountActions={
                    <>
                      <button
                        type="button"
                        onClick={() => navigate('provider-keys', undefined, 'deepseek')}
                      >
                        管理 DeepSeek 密钥 →
                      </button>
                      <button type="button" onClick={() => edit('add')}>
                        添加密钥
                      </button>
                      {linked ? (
                        confirmAction?.kind === 'unlink' &&
                        confirmAction.item.id === linked.id &&
                        confirmAction.consumer === 'search' ? (
                          <>
                            <button
                              type="button"
                              className="mc-danger-solid mc-btn-sm"
                              onClick={() =>
                                void run(
                                  { action: 'unlink', id: linked.id, version, consumer: 'search' },
                                  '已解除搜索关联',
                                )
                              }
                            >
                              确认解除搜索关联
                            </button>
                            <button
                              type="button"
                              className="mc-btn-sm"
                              onClick={() => setConfirmAction(null)}
                            >
                              取消
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="mc-remove"
                            data-keep-popover="true"
                            onClick={() =>
                              setConfirmAction({
                                kind: 'unlink',
                                item: linked,
                                consumer: 'search',
                              })
                            }
                          >
                            解除搜索关联
                          </button>
                        )
                      ) : (
                        accounts.length > 0 && (
                          <button type="button" onClick={() => begin(accounts[0])}>
                            关联「{accounts[0].label}」
                          </button>
                        )
                      )}
                    </>
                  }
                  managed={!!linked}
                  status={search}
                  onChanged={refreshSearch}
                  onBusyChange={onBusy}
                  onDirtyChange={onDirty}
                />
              ) : (
                item &&
                binding && (
                  <>
                    {quotaPanel}
                    <div className="mc-pair">
                      <label>
                        新会话模型
                        <select
                          value={binding.model}
                          onChange={(e) =>
                            connect(item, agent, binding.preferred, e.target.value, 'default')
                          }
                        >
                          {invalidModel && (
                            <option disabled value={binding.model}>
                              原模型已不可用
                            </option>
                          )}
                          {item.models.map((m) => (
                            <option key={m}>{m}</option>
                          ))}
                        </select>
                      </label>
                      {optionsFor(provider, agent).length > 1 && (
                        <label>
                          {provider === 'deepseek' ? '思考模式' : '推理强度'}
                          <select
                            value={binding.effort}
                            onChange={(e) =>
                              connect(
                                item,
                                agent,
                                binding.preferred,
                                binding.model,
                                e.target.value as ModelSelection['effort'],
                              )
                            }
                          >
                            {optionsFor(provider, agent).map((o) => (
                              <option key={o} value={o}>
                                {effortNames[o]}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>
                    <small>偏好仅对新会话生效，已有会话保留原账户和模型。</small>
                    <div className="mc-row">
                      <button
                        disabled={binding.preferred || invalidModel}
                        onClick={() => connect(item, agent, true, binding.model, binding.effort)}
                      >
                        {binding.preferred ? '✓ 新会话默认' : '设为新会话默认'}
                      </button>
                      <button
                        className="mc-primary"
                        disabled={
                          invalidModel ||
                          !!blocked ||
                          (agent === 'opencode' &&
                            (!component.status?.version || !!component.status.phase))
                        }
                        onClick={() => {
                          try {
                            startModelConversation(agent, item)
                          } catch (e) {
                            setError((e as Error).message)
                          }
                        }}
                      >
                        新建 {agent === 'opencode' ? 'OpenCode' : 'Claude Code'} 会话
                      </button>
                    </div>
                  </>
                )
              )}
            </>
          )}
          {editingKeys && !editor && !pending && storageSettings}
          {!editingKeys && !web && agent === 'claude' && !editor && !pending && claudeAdvanced}
        </div>
      </fieldset>
    </section>
  )
}

export function GoQuotaPanel({ manage }: { manage: () => void }) {
  const [state, setState] = useState<ConnectionState>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    void window.cclinkStudio.credentials
      ?.connections?.({ action: 'status' })
      .then((r) => {
        if (live && r.success) setState(r.state)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  const item = state?.items.find((c) => c.provider === 'opencode-go' && c.bindings.opencode)
  if (!state || !item) return null
  const quota = state.quotas[item.id]
  const refresh = async () => {
    setBusy(true)
    setError('')
    try {
      const r = await window.cclinkStudio.credentials.connections({
        action: 'quota',
        id: item.id,
        version: state.version,
      })
      if (!r.success) throw Error(r.error)
      setState(r.state)
    } catch (e) {
      setError(e instanceof Error ? e.message : '查询订阅额度失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="mc">
      <div className="mc-card">
        <div className="mc-row">
          <h3>OpenCode Go · {item.label}</h3>
          <div className="mc-inline">
            <button disabled={busy} onClick={() => void refresh()}>
              {busy ? '查询中…' : '刷新用量'}
            </button>
            <button onClick={manage}>管理连接 →</button>
          </div>
        </div>
        {error ? (
          <p className="mc-warn">{error}</p>
        ) : quota ? (
          <QuotaMeters quota={quota} />
        ) : (
          <small>请刷新以查看订阅已用比例，发送前会再次核对。</small>
        )}
        <small>
          仅显示关联账户最近一次查询结果。若控制台开启 Use balance，超额可能从余额扣费。
        </small>
      </div>
    </section>
  )
}

function QuotaMeters({ quota }: { quota: GoUsage }) {
  return (
    <div className="mc-meters">
      {(['rolling', 'weekly', 'monthly'] as const).map((k, i) => (
        <div key={k}>
          {['5 小时', '每周', '每月'][i]} · {quota[k].percent}%
          <progress max="100" value={quota[k].percent} />
          <small>{new Date(quota[k].resetsAt).toLocaleString()} 重置</small>
        </div>
      ))}
    </div>
  )
}
