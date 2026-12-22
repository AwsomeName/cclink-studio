import { lazy, Suspense, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { planSearch } from '@shared/web-search/search-plan'
import {
  SEARCH_NAMES,
  SEARCH_STRATEGIES,
  WEB_SEARCH_RESULT_COUNTS,
  type SearchProviderId,
  type SearchPolicy,
  type WebSearchSettingsInput,
  type WebSearchStatus,
  type ProviderAction,
} from '@shared/web-search/web-search-types'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { SearchProposalContext, type SearchProposal } from './search-proposal'
import './search-providers.css'

const AgentWorkspace = lazy(() =>
  import('../agent-panel/agent-workspace').then((m) => ({ default: m.AgentWorkspace })),
)
const hints = {
  deepseek: '复用或关联本机密钥',
  you: 'MCP · 可免密钥',
  tavily: 'Basic · 搜索和提取',
  exa: 'Lite · 最多 10 条',
  doubao: 'Custom · 按量后付费 Key',
}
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
  managed,
  onChanged,
  onBusyChange,
  onDirtyChange,
}: {
  status: WebSearchStatus | null
  accountPicker: React.ReactNode
  managed: boolean
  onChanged: () => Promise<void>
  onBusyChange: (b: boolean) => void
  onDirtyChange: (b: boolean) => void
}) {
  const [draft, setDraft] = useState<Partial<WebSearchSettingsInput>>({})
  const [keys, setKeys] = useState<Partial<Record<SearchProviderId, string>>>({})
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<{ error?: boolean; text: string }>()
  const [drag, setDrag] = useState<SearchProviderId>()
  const [mode, setMode] = useState<'free' | 'key'>()
  const drawer = useAppPageStore((s) => s.searchAgentOpen)
  const local = useWorkspaceStore((s) => s.activeWorkspaceRef.kind === 'local')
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
  useEffect(() => () => useAppPageStore.setState({ searchAgentOpen: false }), [])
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
        <div className="mc-row">
          <h2>
            搜索服务{' '}
            <small>
              {status.providers.filter((r) => r.enabled && r.verifiedAt).length} 家可用 ·
              拖动或用箭头调整顺序
            </small>
          </h2>
          {target && (
            <button
              type="button"
              disabled={!local}
              title={local ? '打开当前项目会话' : '请先打开本地项目'}
              onClick={() => useAppPageStore.setState({ searchAgentOpen: !drawer })}
            >
              {drawer ? '收起 Agent' : '问 Agent'}
            </button>
          )}
        </div>
        <small>
          密钥只保存在本机。验证会真实搜索一次并读取一页，通过后保存并启用。更换失败时保留原连接。
        </small>
        <div className="ws-rows">
          {policy.order.map((id, i) => {
            const row = status.providers.find((r) => r.id === id)!
            const name = SEARCH_NAMES[id]
            const free = id === 'you' && (mode ? mode === 'free' : !row.configured)
            const key = keys[id]?.trim()
            const changed = !!key || (id === 'you' && !!row.verifiedAt && free !== row.keyless)
            const used = status.usage.byProvider?.[id]
            return (
              <div
                className="ws-row"
                key={id}
                onDragOver={(e) => {
                  if (drag) e.preventDefault()
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  if (drag) move(drag, i)
                  setDrag(undefined)
                }}
              >
                <div className="ws-order">
                  <b
                    draggable={!busy}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', id)
                      setDrag(id)
                    }}
                    onDragEnd={() => setDrag(undefined)}
                  >
                    ⠿ {i + 1}
                  </b>
                  <button aria-label={'上移 ' + name} disabled={!i} onClick={() => move(id, i - 1)}>
                    ↑
                  </button>
                  <button
                    aria-label={'下移 ' + name}
                    disabled={i === policy.order.length - 1}
                    onClick={() => move(id, i + 1)}
                  >
                    ↓
                  </button>
                </div>
                <div>
                  <strong>{name}</strong>
                  <small>{hints[id]}</small>
                </div>
                <div className="ws-input">
                  {id === 'deepseek' ? (
                    <fieldset disabled={dirty || hasInput}>{accountPicker}</fieldset>
                  ) : (
                    <>
                      {id === 'you' && (
                        <select
                          aria-label="You.com 连接方式"
                          value={free ? 'free' : 'key'}
                          onChange={(e) => {
                            setMode(e.target.value === 'free' ? 'free' : 'key')
                            setKeys({ ...keys, you: '' })
                          }}
                        >
                          <option value="free">免密钥</option>
                          <option value="key">API Key</option>
                        </select>
                      )}
                      {!free ? (
                        <input
                          aria-label={name + ' API Key'}
                          type="password"
                          maxLength={8192}
                          spellCheck={false}
                          autoComplete="off"
                          value={keys[id] ?? ''}
                          placeholder={row.configured ? '已保存 · 输入新密钥替换' : '输入 API Key'}
                          onChange={(e) => {
                            setKeys({ ...keys, [id]: e.target.value })
                            setNotice(undefined)
                          }}
                        />
                      ) : (
                        <small>
                          {row.configured ? '验证后移除原密钥' : '无需注册 · 有调用限制'}
                        </small>
                      )}
                    </>
                  )}
                </div>
                <div className="ws-actions">
                  <button
                    disabled={
                      dirty || (id === 'deepseek' ? !managed : !free && !row.configured && !key)
                    }
                    onClick={() => {
                      if (id === 'deepseek') void action(id)
                      else if (
                        !free ||
                        !row.configured ||
                        window.confirm('切换到免密钥模式？验证成功后将移除本机 You.com 密钥。')
                      )
                        void action({ id, action: 'verify', key: key || undefined, keyless: free })
                    }}
                  >
                    {busy === id
                      ? '处理中…'
                      : changed && (row.verifiedAt || row.configured)
                        ? '验证并替换'
                        : row.verifiedAt
                          ? '重新验证'
                          : '验证启用'}
                  </button>
                  {id !== 'deepseek' && (row.configured || row.verifiedAt) && (
                    <button
                      className="mc-remove"
                      aria-label={'清除 ' + name}
                      onClick={() => {
                        if (window.confirm('清除 ' + name + ' 本机连接并停用？'))
                          void action({ id, action: 'clear' })
                      }}
                    >
                      清除
                    </button>
                  )}
                  <button
                    role="switch"
                    aria-label={'启用 ' + name}
                    aria-checked={row.enabled && !!row.verifiedAt}
                    disabled={!row.verifiedAt || changed}
                    onClick={() => void action({ action: 'toggle', id, enabled: !row.enabled })}
                  >
                    {row.verifiedAt ? (row.enabled ? '已启用' : '已停用') : '未验证'}
                  </button>
                  {used && <small>本月 {used.search + used.fetch} 次</small>}
                </div>
              </div>
            )
          })}
        </div>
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
            <button
              key={s}
              aria-pressed={s === policy.strategy}
              onClick={() => configure({ strategy: s })}
            >
              <strong>{SEARCH_STRATEGIES[s]}</strong>
              <small>{descriptions[s]}</small>
            </button>
          ))}
        </div>
        <div className="mc-pair">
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
          <label>
            本月总上限（0 不限）
            <input
              type="number"
              min={0}
              max={1000000}
              value={settings.monthlyLimit}
              onChange={(e) =>
                update({ monthlyLimit: Math.max(0, Math.trunc(Number(e.target.value))) })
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
            {(['codex', 'claudeCode', 'owner'] as const).map((k, i) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={settings.backends[k]}
                  onChange={(e) =>
                    update({ backends: { ...settings.backends, [k]: e.target.checked } })
                  }
                />{' '}
                {['Codex', '内置 Claude Code', 'Bot'][i]}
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
        local &&
        createPortal(
          <aside className="ws-agent">
            <header>
              <b>当前项目会话</b>
              <button onClick={() => useAppPageStore.setState({ searchAgentOpen: false })}>
                收起 ×
              </button>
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
