import { lazy, Suspense, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { planSearch } from '@shared/web-search/search-plan'
import {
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
import { closeSearchAgent, useAppPageStore } from '../../stores/app-page-store'
import { SearchProposalContext, type SearchProposal } from './search-proposal'
import { SearchProviderTable } from './search-provider-table'
import './search-providers.css'

const AgentWorkspace = lazy(() =>
  import('../agent-panel/agent-workspace').then((m) => ({ default: m.AgentWorkspace })),
)
const descriptions = {
  single: '不可用时停止',
  priority: '失败或无结果时顺延',
  parallel: '多家一起搜，合并去重',
  agent: '由 Agent 根据任务选用',
}
function describe(p: SearchPolicy) {
  return (
    SEARCH_STRATEGIES[p.strategy] +
    (p.strategy === 'single'
      ? ' · ' + SEARCH_NAMES[p.single]
      : p.strategy === 'priority'
        ? ' · ' + p.order.map((id) => SEARCH_NAMES[id]).join(' → ')
        : p.strategy === 'parallel'
          ? ' · 同时最多 ' + p.concurrency + ' 家'
          : '')
  )
}
export function WebSearchConnectionForm({
  status,
  accountPicker,
  accountActions,
  searchFailed,
  managed,
  onChanged,
  onBusyChange,
  onDirtyChange,
}: {
  status: WebSearchStatus | null
  accountPicker: React.ReactNode
  accountActions: React.ReactNode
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
  const drawer = useAppPageStore((s) => s.searchAgentOpen)
  const target =
    typeof document === 'undefined'
      ? null
      : document.querySelector('#studio-settings-page .studio-settings-panel-body')
  const dirty = Object.keys(draft).length > 0
  const hasInput = Object.values(keys).some(Boolean)
  useEffect(() => {
    onDirtyChange(dirty || hasInput)
    return () => onDirtyChange(false)
  }, [dirty, hasInput, onDirtyChange])
  useEffect(() => () => void closeSearchAgent(), [])
  if (!status && searchFailed)
    return (
      <p role="alert">
        联网搜索读取失败 <button onClick={onChanged}>重试</button>
      </p>
    )
  if (!status) return <p role="status">正在读取联网搜索服务…</p>
  const { enabled, keySource, monthlyLimit, resultCount, backends } = status
  const policy = draft.policy ?? status.policy
  const settings = { enabled, keySource, monthlyLimit, resultCount, backends, policy, ...draft }
  const update = (patch: Partial<WebSearchSettingsInput>) => {
    setDraft({ ...draft, ...patch })
    setNotice(undefined)
  }
  const configure = (patch: Partial<SearchPolicy>) => update({ policy: { ...policy, ...patch } })
  const move = (id: SearchProviderId, index: number) => {
    const order = policy.order.filter((i) => i !== id)
    order.splice(index, 0, id)
    configure({ order })
  }
  const action = async (input: ProviderAction | 'deepseek' | 'save', proposal?: SearchPolicy) => {
    if (busy) return
    const api = window.cclinkStudio.webSearch
    const id = typeof input === 'string' ? input : input.id
    setBusy(id)
    onBusyChange(true)
    setNotice(undefined)
    try {
      if (input === 'save') {
        const saved = await api.saveSettings({ ...settings, policy: proposal ?? policy })
        if (!saved.success) throw Error(saved.error)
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
          setKeys((prev) => ({ ...prev, [input.id]: '' }))
          if (input.id === 'you') setMode(undefined)
        }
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
      setNotice({ text: e instanceof Error ? e.message : '操作失败', error: true })
    } finally {
      await onChanged().catch(() =>
        setNotice({ error: true, text: '请重新打开设置，核对保存状态' }),
      )
      setBusy('')
      onBusyChange(false)
    }
  }
  const review = ({ base, next }: SearchProposal) => {
    if (
      busy ||
      dirty ||
      hasInput ||
      (next.strategy === 'single' &&
        !status.providers.some((r) => r.id === next.single && r.enabled && r.verifiedAt)) ||
      (next.strategy !== 'single' && next.single !== base.single) ||
      (next.strategy !== 'priority' && next.order.join() !== base.order.join()) ||
      JSON.stringify(base) !== JSON.stringify(status.policy) ||
      next.concurrency !== base.concurrency
    ) {
      window.alert('设置已更改或有未保存的修改，请核对后重新生成建议。')
      return
    }
    if (
      window.confirm(
        '将所有项目的默认搜索策略从「' +
          describe(base) +
          '」改为「' +
          describe(next) +
          '」？服务授权和并发上限保持不变。',
      )
    )
      void action('save', next)
  }
  const ready = planSearch(policy, status.providers)
  const readyNames = ready.providers.map((id) => SEARCH_NAMES[id])
  return (
    <>
      <fieldset disabled={!!busy} className="search-config">
        <SearchProviderTable
          status={status}
          order={policy.order}
          move={move}
          accountPicker={accountPicker}
          accountActions={accountActions}
          failed={searchFailed}
          refresh={onChanged}
          agent={
            target && (
              <button
                type="button"
                title="打开设置空间专属会话"
                onClick={() => useAppPageStore.setState({ searchAgentOpen: !drawer })}
              >
                {drawer ? '收起 Agent' : '问 Agent'}
              </button>
            )
          }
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
        <h2>全局默认策略</h2>
        <div className="ws-strategies">
          {(Object.keys(SEARCH_STRATEGIES) as SearchPolicy['strategy'][]).map((s) => (
            <label key={s} className={policy.strategy === s ? 'selected' : undefined}>
              <input
                type="radio"
                name="search-strategy"
                checked={policy.strategy === s}
                onChange={() => configure({ strategy: s })}
              />
              <b>{SEARCH_STRATEGIES[s]}</b>
              <small>{descriptions[s]}</small>
            </label>
          ))}
        </div>
        {policy.strategy === 'single' && (
          <label className="mc-field">
            默认服务
            <select
              value={policy.single}
              onChange={(e) => configure({ single: e.target.value as SearchProviderId })}
            >
              {status.providers.map((row) => (
                <option key={row.id} value={row.id}>
                  {SEARCH_NAMES[row.id]}
                  {row.enabled && row.verifiedAt ? '' : '（未启用）'}
                </option>
              ))}
            </select>
          </label>
        )}
        {policy.strategy === 'parallel' && (
          <label className="mc-field">
            每次最多同时调用
            <select
              value={policy.concurrency}
              onChange={(e) => configure({ concurrency: Number(e.target.value) })}
            >
              {[2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n} 家服务
                </option>
              ))}
            </select>
          </label>
        )}
        {policy.strategy === 'priority' && (
          <p className="mc-hint">按上方列表从上到下依次尝试，用「上移／下移」调整顺序。</p>
        )}
        <div className="mc-grid">
          <label className="mc-field">
            每月搜索+读取上限（0 为不限）
            <input
              type="number"
              min={0}
              max={100000}
              value={settings.monthlyLimit}
              onChange={(e) => update({ monthlyLimit: Math.max(0, Number(e.target.value) || 0) })}
            />
          </label>
          <label className="mc-field">
            默认结果条数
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
        <div
          className={readyNames.length && status.state !== 'limit-reached' ? 'mc-note' : 'mc-warn'}
        >
          <b>
            {status.state === 'limit-reached'
              ? status.reason
              : !readyNames.length
                ? '当前策略没有可用服务，请先验证并启用。'
                : policy.strategy === 'agent'
                  ? 'Agent 可选 · ' + readyNames.join('、')
                  : readyNames.join(policy.strategy === 'parallel' ? ' + ' : ' → ')}
          </b>
          <small>
            任务可指定“只用 Exa”“优先
            Tavily”或“尽量都搜”。停用后不能点名调用。搜索词和网址会发送到所选服务，各家分别计费，余额以服务商为准。
          </small>
        </div>
        <div className="mc-row">
          <div className="mc-inline">
            允许调用{' '}
            {(['codex', 'claudeCode', 'opencode', 'agy', 'owner'] as const).map((k, i) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={webSearchBackendEnabled(settings.backends, k)}
                  onChange={(e) =>
                    update({ backends: { ...settings.backends, [k]: e.target.checked } })
                  }
                />{' '}
                {['Codex', '内置 Claude Code', 'OpenCode', 'agy', 'Bot'][i]}
              </label>
            ))}
          </div>
          <div className="mc-inline">
            {dirty && <button onClick={() => setDraft({})}>撤销修改</button>}
            <button disabled={!dirty} className="mc-primary" onClick={() => void action('save')}>
              保存全局设置
            </button>
          </div>
        </div>
        {dirty && <small>策略、顺序与权限尚未保存，请先保存再验证服务。</small>}
      </fieldset>
      {drawer &&
        target &&
        createPortal(
          <aside className="ws-agent">
            <header>
              <b>设置空间专属会话</b>
              <button onClick={closeSearchAgent}>收起 ×</button>
            </header>
            <p>试试“优先使用 Tavily 搜索”。不要在会话中填写密钥。更改默认策略需要手动确认。</p>
            <SearchProposalContext.Provider value={review}>
              <Suspense fallback="正在打开会话…">
                <AgentWorkspace />
              </Suspense>
            </SearchProposalContext.Provider>
          </aside>,
          target,
        )}
    </>
  )
}
