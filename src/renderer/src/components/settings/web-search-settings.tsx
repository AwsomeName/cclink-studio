import { useEffect, useRef, useState } from 'react'
import { planSearch } from '@shared/web-search/search-plan'
import {
  DEFAULT_SEARCH_ORDER,
  SEARCH_NAMES,
  webSearchBackendEnabled,
  SEARCH_STRATEGIES,
  WEB_SEARCH_RESULT_COUNTS,
  type SearchProviderId,
  type SearchPolicy,
  type WebSearchSettingsInput,
  type WebSearchStatus,
  type ProviderAction,
} from '@shared/web-search/web-search-types'
import { closeSearchAgent } from '../../stores/app-page-store'
import { SearchProviderTable } from './search-provider-table'
import './search-providers.css'

const descriptions = {
  single: '不可用时停止',
  priority: '失败或无结果时顺延',
  parallel: '多家一起搜，合并去重',
  agent: '由 Agent 根据任务选用',
}

const BACKEND_ITEMS = [
  { key: 'codex', label: 'Codex' },
  { key: 'claudeCode', label: '内置 Claude Code' },
  { key: 'opencode', label: 'OpenCode' },
  { key: 'agy', label: 'agy' },
] as const

export function WebSearchConnectionForm({
  status,
  accountPicker,
  accountActions,
  onAccountMenuClose,
  searchFailed,
  managed,
  onChanged,
  onBusyChange,
  onDirtyChange,
}: {
  status: WebSearchStatus | null
  accountPicker: React.ReactNode
  accountActions: React.ReactNode
  onAccountMenuClose?: () => void
  searchFailed: boolean
  managed: boolean
  onChanged: () => Promise<void>
  onBusyChange: (b: boolean) => void
  onDirtyChange: (b: boolean) => void
}) {
  const [draft, setDraft] = useState<Partial<WebSearchSettingsInput>>({})
  const [keys, setKeys] = useState<Partial<Record<SearchProviderId, string>>>({})
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<{ error?: boolean; text: string }>()
  const [mode, setMode] = useState<'free' | 'key'>()
  const [limitFlash, setLimitFlash] = useState(false)
  const limitInputRef = useRef<HTMLInputElement>(null)
  const flashTimer = useRef<number | undefined>(undefined)
  const mounted = useRef(true)

  const pruneDraft = (
    next: Partial<WebSearchSettingsInput>,
    base: WebSearchStatus | null,
  ): Partial<WebSearchSettingsInput> => {
    if (!base) return {}
    const out: Partial<WebSearchSettingsInput> = {}
    if (next.monthlyLimit !== undefined && next.monthlyLimit !== base.monthlyLimit) {
      out.monthlyLimit = next.monthlyLimit
    }
    if (next.resultCount !== undefined && next.resultCount !== base.resultCount) {
      out.resultCount = next.resultCount
    }
    if (
      next.policy !== undefined &&
      (next.policy.strategy !== base.policy.strategy ||
        next.policy.single !== base.policy.single ||
        next.policy.concurrency !== base.policy.concurrency ||
        next.policy.order.length !== base.policy.order.length ||
        next.policy.order.some((id, i) => id !== base.policy.order[i]))
    ) {
      out.policy = next.policy
    }
    if (
      next.backends !== undefined &&
      BACKEND_ITEMS.some(
        ({ key }) =>
          webSearchBackendEnabled(next.backends!, key) !==
          webSearchBackendEnabled(base.backends, key),
      )
    ) {
      out.backends = next.backends
    }
    return out
  }

  const effectiveDraft = pruneDraft(draft, status)
  const dirty = Object.keys(effectiveDraft).length > 0
  const hasInput = Object.values(keys).some((v) => Boolean(v?.trim()))

  useEffect(() => {
    onDirtyChange(dirty || hasInput)
    return () => onDirtyChange(false)
  }, [dirty, hasInput, onDirtyChange])

  useEffect(() => {
    mounted.current = true
    closeSearchAgent()
    return () => {
      mounted.current = false
      window.clearTimeout(flashTimer.current)
      closeSearchAgent()
    }
  }, [])

  if (!status && searchFailed)
    return (
      <p role="alert">
        联网搜索读取失败{' '}
        <button type="button" onClick={onChanged}>
          重试
        </button>
      </p>
    )
  if (!status) return <p role="status">正在读取联网搜索服务…</p>

  const { enabled, keySource, monthlyLimit, resultCount, backends } = status
  const policy = effectiveDraft.policy ?? status.policy
  const settings = {
    enabled,
    keySource,
    monthlyLimit,
    resultCount,
    backends,
    policy,
    ...effectiveDraft,
  }
  const update = (patch: Partial<WebSearchSettingsInput>) => {
    setDraft(pruneDraft({ ...effectiveDraft, ...patch }, status))
    setNotice(undefined)
  }
  const configure = (patch: Partial<SearchPolicy>) => update({ policy: { ...policy, ...patch } })
  const move = (id: SearchProviderId, index: number) => {
    const order = policy.order.filter((i) => i !== id)
    order.splice(index, 0, id)
    configure({ order })
  }

  const focusMonthlyLimit = () => {
    const input = limitInputRef.current
    if (!input) return
    input.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    input.focus()
    input.select()
    setLimitFlash(true)
    window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setLimitFlash(false), 1200)
  }

  const action = async (input: ProviderAction | 'deepseek' | 'save') => {
    if (busy) return
    const api = window.cclinkStudio.webSearch
    const id = typeof input === 'string' ? input : input.id
    setBusy(id)
    onBusyChange(true)
    setNotice(undefined)
    try {
      if (input === 'save') {
        const saved = await api.saveSettings({ ...settings, policy })
        if (!saved.success) throw Error(saved.error)
        if (!mounted.current) return
        setDraft({})
        setNotice({ text: '全局搜索设置已保存' })
      } else {
        if (input === 'deepseek') {
          const result = await api.verify(settings)
          if (!result.success) throw Error(result.error)
          if (!result.data.success) throw Error(result.data.message)
        } else {
          const result = await api.provider(input)
          if (!result.success) throw Error(result.error)
          if (mounted.current) {
            setKeys((prev) => ({ ...prev, [input.id]: '' }))
            if (input.id === 'you') setMode(undefined)
          }
        }
        if (!mounted.current) return
        const verb =
          input === 'deepseek' || input.action === 'verify'
            ? '搜索和读取均通过，已启用'
            : input.action === 'clear'
              ? '已清除'
              : input.enabled
                ? '已启用'
                : '已停用'
        setNotice({
          text: SEARCH_NAMES[input === 'deepseek' ? 'deepseek' : input.id] + ' · ' + verb,
        })
      }
    } catch (e) {
      if (mounted.current) {
        setNotice({ text: e instanceof Error ? e.message : '操作失败', error: true })
      }
    } finally {
      await onChanged().catch(() => {
        if (mounted.current) setNotice({ error: true, text: '请重新打开设置，核对保存状态' })
      })
      if (mounted.current) setBusy('')
      onBusyChange(false)
    }
  }

  const ready = planSearch(policy, status.providers)
  const readyNames = ready.providers.map((id) => SEARCH_NAMES[id])
  const hasReadyProvider = status.providers.some((r) => r.enabled && r.verifiedAt)
  const showConcurrency = policy.strategy === 'parallel' || policy.strategy === 'agent'
  const limitReached = status.state === 'limit-reached'

  const recommended = policy.order.every((id, i) => id === DEFAULT_SEARCH_ORDER[i])
  const freeEnabled = status.providers.some(
    (r) => r.id === 'you' && r.keyless && r.enabled && r.verifiedAt,
  )
  const routeSummary =
    !readyNames.length && ready.cooling.length
      ? policy.strategy === 'single'
        ? '指定渠道冷却中，不自动换家。'
        : '可用渠道均在冷却中。'
      : !readyNames.length
        ? policy.strategy === 'single' && hasReadyProvider
          ? `仅用服务「${SEARCH_NAMES[policy.single]}」尚未验证或已停用，请先启用该渠道或改选其他服务。`
          : '当前策略没有可用服务，请先在上方验证并启用渠道。'
        : policy.strategy === 'single'
          ? `仅使用：${readyNames[0]}（不可用时直接停止）`
          : policy.strategy === 'priority'
            ? `按序执行：${readyNames.join(' → ')}`
            : policy.strategy === 'parallel'
              ? `并发执行：${readyNames.join(' + ')}（单次最多 ${policy.concurrency} 家）`
              : `Agent 可选：${readyNames.join('、')}（单次最多并发 ${policy.concurrency} 家）`

  return (
    <fieldset disabled={!!busy} className="search-config">
      {limitReached && (
        <div className="ws-top-alert" role="alert">
          <div className="ws-top-alert-body">
            <strong>{status.reason || `本月联网搜索已达 ${status.monthlyLimit} 次上限`}</strong>
            <small>将于下月 1 日自动重置；如需立即恢复，可调高本月总上限或设为 0（不限）。</small>
          </div>
          <button type="button" className="mc-primary mc-btn-sm" onClick={focusMonthlyLimit}>
            调高上限
          </button>
        </div>
      )}

      {!limitReached && !hasReadyProvider && (
        <div className="ws-top-alert is-warning" role="alert">
          <div className="ws-top-alert-body">
            <strong>当前没有可用的联网搜索服务</strong>
            <small>
              请在下方任选一个渠道填入凭证并点击「验证启用」（You.com 支持免密钥直接验证）。
            </small>
          </div>
        </div>
      )}

      {(!recommended || !freeEnabled) && (
        <div className="ws-guidance">
          <span>
            {!freeEnabled && 'You.com 免密钥需手动验证启用。'}
            {policy.order.indexOf('deepseek') < policy.order.length - 1 &&
              'DeepSeek 排在部分含免费额度的渠道前，可能增加费用。'}
            {!recommended && '仅调整顺序，保存全局设置后生效。'}
          </span>
          {!recommended && (
            <button type="button" onClick={() => configure({ order: [...DEFAULT_SEARCH_ORDER] })}>
              一键应用免费优先排序
            </button>
          )}
        </div>
      )}
      <SearchProviderTable
        status={status}
        order={policy.order}
        move={move}
        accountPicker={accountPicker}
        accountActions={accountActions}
        onAccountMenuClose={onAccountMenuClose}
        failed={searchFailed}
        refresh={onChanged}
        setMode={setMode}
        setKeys={setKeys}
        clearNotice={() => setNotice(undefined)}
        mode={mode}
        keysByProvider={keys}
        busy={busy}
        dirty={dirty}
        managed={managed}
        action={action}
      />

      {notice && (
        <p
          className={notice.error ? 'mc-warn' : 'mc-note'}
          role={notice.error ? 'alert' : 'status'}
        >
          {notice.text}
        </p>
      )}

      <section className="ws-policy-section" aria-label="全局默认策略">
        <div className="ws-section-head">
          <div className="ws-section-title-group">
            <h2>全局默认策略</h2>
            <small>控制多个搜索服务如何协同，以及哪些 Agent 可调用联网搜索</small>
          </div>
        </div>

        <div className="mc-card ws-policy-card">
          <div className="ws-policy-body">
            <div className="ws-strategies" role="group" aria-label="搜索策略">
              {(Object.keys(SEARCH_STRATEGIES) as SearchPolicy['strategy'][]).map((s) => (
                <button
                  type="button"
                  key={s}
                  aria-pressed={s === policy.strategy}
                  onClick={() => configure({ strategy: s })}
                >
                  <span className="ws-strategy-top">
                    <strong>{SEARCH_STRATEGIES[s]}</strong>
                    <span className="ws-strategy-radio" aria-hidden="true" />
                  </span>
                  <small>{descriptions[s]}</small>
                </button>
              ))}
            </div>

            <div className="mc-pair ws-fields-grid">
              {policy.strategy === 'single' && (
                <label>
                  仅用服务
                  <select
                    value={policy.single}
                    onChange={(e) => configure({ single: e.target.value as SearchProviderId })}
                  >
                    {policy.order.map((id) => (
                      <option key={id} value={id}>
                        {SEARCH_NAMES[id]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {showConcurrency && (
                <label>
                  并发上限
                  <select
                    value={policy.concurrency}
                    onChange={(e) => configure({ concurrency: Number(e.target.value) })}
                  >
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option value={n} key={n}>
                        {n} 家
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                本月总上限（0 不限）
                <input
                  ref={limitInputRef}
                  className={limitFlash ? 'is-flash' : undefined}
                  type="number"
                  min={0}
                  max={1000000}
                  value={settings.monthlyLimit}
                  onChange={(e) =>
                    update({
                      monthlyLimit: Math.min(
                        1_000_000,
                        Math.max(0, Math.trunc(Number(e.target.value) || 0)),
                      ),
                    })
                  }
                />
              </label>
              <label>
                默认结果数
                <select
                  value={settings.resultCount}
                  onChange={(e) => update({ resultCount: Number(e.target.value) })}
                >
                  {WEB_SEARCH_RESULT_COUNTS.map((n) => (
                    <option key={n} value={n}>
                      {n} 条
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="ws-route-preview">
              <b>
                {status.state === 'disabled' && hasReadyProvider
                  ? '联网搜索未启用。'
                  : limitReached
                    ? '本月已达上限，暂停调用。'
                    : routeSummary}
              </b>
              {ready.cooling.length > 0 && (
                <small>
                  {policy.strategy === 'single' ? '已暂停' : '跳过'} · {ready.skipped.join('，')}
                </small>
              )}
              {showConcurrency && (
                <small>全局搜索与跟随 Studio 的科技日报按序尝试，首次命中即停。</small>
              )}
              <small>
                任务可指定“只用 Exa”“优先
                Tavily”或“尽量都搜”。停用后不能点名调用。搜索词和网址会发送到所选服务，各家分别计费，余额以服务商为准。
              </small>
            </div>
          </div>

          <div className="ws-backends-row">
            <div className="ws-backends-info">
              <strong>允许调用</strong>
              <small>控制哪些运行环境可以主动发起联网搜索</small>
            </div>
            <div className="ws-chip-group">
              {BACKEND_ITEMS.map(({ key, label }) => {
                const checked = webSearchBackendEnabled(settings.backends, key)
                return (
                  <label key={key} className={`ws-chip${checked ? ' is-on' : ''}`}>
                    <input
                      type="checkbox"
                      className="ws-sr-checkbox"
                      checked={checked}
                      onChange={(e) =>
                        update({ backends: { ...settings.backends, [key]: e.target.checked } })
                      }
                    />
                    <span className="ws-chip-check" aria-hidden="true">
                      {checked ? '✓' : '○'}
                    </span>
                    <span>{label}</span>
                  </label>
                )
              })}
            </div>
          </div>

          <div className="ws-policy-footer">
            <span className={`ws-dirty-hint${dirty ? ' is-dirty' : ''}`}>
              {dirty ? '策略、顺序与权限尚未保存，请先保存再验证服务。' : '当前全局策略已生效。'}
            </span>
            <div className="mc-inline">
              {dirty && (
                <button
                  type="button"
                  className="mc-btn-sm"
                  onClick={() => {
                    setDraft({})
                    setNotice(undefined)
                  }}
                >
                  撤销修改
                </button>
              )}
              <button
                type="button"
                disabled={!dirty}
                className="mc-primary mc-btn-sm"
                onClick={() => void action('save')}
              >
                保存全局设置
              </button>
            </div>
          </div>
        </div>
      </section>
    </fieldset>
  )
}
