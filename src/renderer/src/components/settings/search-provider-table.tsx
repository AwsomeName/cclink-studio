import { useId, useState, type ReactNode } from 'react'
import {
  SEARCH_NAMES,
  searchTier,
  type ProviderAction,
  type SearchProviderId,
  type WebSearchStatus,
} from '@shared/web-search/web-search-types'
import { cooldownLabel, enabledSearchProviders } from '@shared/web-search/search-plan'
import { adjacentMonth, countingNote, summarizeUsage } from './use-web-search-usage'

const hints: Record<SearchProviderId, string> = {
  deepseek: '按成功请求计费，可共用已保存密钥',
  you: '免密钥需显式验证启用，使用 Key 时按账户计费',
  tavily: 'AI 搜索，按查询计费',
  exa: '语义和内容检索，按次计费',
  doubao: '火山方舟 Web Search，按次计费',
}
const fmt = (n: number) => n.toLocaleString('en-US')

type TableProps = {
  status: WebSearchStatus
  order: SearchProviderId[]
  move: (id: SearchProviderId, index: number) => void
  accountPicker: ReactNode
  accountActions: ReactNode
  onAccountMenuClose?: () => void
  failed: boolean
  refresh: () => void
  mode?: 'free' | 'key'
  setMode: (mode: 'free' | 'key' | undefined) => void
  keysByProvider: Partial<Record<SearchProviderId, string>>
  setKeys: (keys: Partial<Record<SearchProviderId, string>>) => void
  clearNotice: () => void
  busy: string
  dirty: boolean
  managed: boolean
  action: (input: ProviderAction | 'deepseek') => Promise<void>
}

function UsageCell({ row }: { row?: { search: number; fetch: number } }) {
  const search = row?.search ?? 0
  const fetch = row?.fetch ?? 0
  const total = search + fetch
  return (
    <td
      className={total > 0 ? 'ws-num ws-total' : 'ws-num ws-empty'}
      title={total > 0 ? `搜索 ${fmt(search)} 次 · 读取 ${fmt(fetch)} 次` : '本月暂无调用'}
    >
      {total > 0 ? fmt(total) : '—'}
    </td>
  )
}

function Details({
  label,
  children,
  title,
  onClose,
}: {
  label: string
  children: ReactNode
  title?: string
  onClose?: () => void
}) {
  const id = useId()
  return (
    <>
      <button type="button" className="ws-more" aria-label={label} popoverTarget={id}>
        {title ?? '•••'}
      </button>
      <div
        id={id}
        popover="auto"
        className="ws-pop"
        onToggle={(e) => {
          const nativeState = (e.nativeEvent as unknown as { newState?: string } | undefined)
            ?.newState
          const state = nativeState ?? (e as unknown as { newState?: string }).newState
          if (state === 'closed') onClose?.()
        }}
        onClick={(e) => {
          const btn = (e.target as Element).closest('button')
          if (btn && !btn.hasAttribute('data-keep-popover')) e.currentTarget.hidePopover?.()
        }}
      >
        {children}
      </div>
    </>
  )
}

export function SearchProviderTable({
  status,
  order,
  move,
  accountPicker,
  accountActions,
  onAccountMenuClose,
  failed,
  refresh,
  mode,
  setMode,
  keysByProvider: keys,
  setKeys,
  clearNotice,
  busy,
  dirty,
  managed,
  action,
}: TableProps) {
  const [drag, setDrag] = useState<SearchProviderId>()
  const current = status.usage.month
  const data = failed ? null : summarizeUsage(status.usage, status)
  const blocked = dirty || Object.values(keys).some((v) => Boolean(v?.trim()))
  const readyCount =
    status.state === 'ready' ? enabledSearchProviders(status.policy, status.providers).length : 0

  return (
    <section className="ws-services" aria-label="搜索服务">
      <div className="ws-section-head">
        <div className="ws-section-title-group">
          <h2>搜索服务</h2>
          <small>{readyCount} 家可用 · 拖动或用箭头调整优先顺序</small>
        </div>
      </div>
      <div className="ws-rows">
        <table aria-label="联网搜索渠道与用量">
          <colgroup>
            <col className="ws-sort-col" />
            <col className="ws-name-col" />
            <col className="ws-state-col" />
            <col />
            <col className="ws-count-col" />
            <col className="ws-action-col" />
          </colgroup>
          <thead>
            <tr>
              <th>顺序</th>
              <th className="ws-channel">渠道</th>
              <th>状态</th>
              <th>凭证与配置</th>
              <th className="ws-num">本月已用</th>
              <th className="ws-last">操作</th>
            </tr>
          </thead>
          <tbody>
            {order.map((id, i) => {
              const row = status.providers.find((r) => r.id === id)
              if (!row) return null
              const name = SEARCH_NAMES[id]
              const free = id === 'you' && (mode ? mode === 'free' : !row.configured)
              const tier = searchTier(id, free)
              const cooldown =
                row.cooldown && row.cooldown.until > Date.now() ? row.cooldown : undefined
              const key = keys[id]?.trim()
              const changed = !!key || (id === 'you' && !!row.verifiedAt && free !== row.keyless)
              const used = data?.providers[id]
              const verifyDisabled =
                dirty || (id === 'deepseek' ? !managed : !free && !row.configured && !key)
              const highlightPrimary = !verifyDisabled && !row.verifiedAt
              return (
                <tr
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
                  <td>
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
                      <button
                        type="button"
                        className="ws-arrow"
                        aria-label={'上移 ' + name}
                        disabled={!i}
                        onClick={() => move(id, i - 1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="ws-arrow"
                        aria-label={'下移 ' + name}
                        disabled={i === order.length - 1}
                        onClick={() => move(id, i + 1)}
                      >
                        ↓
                      </button>
                    </div>
                  </td>

                  <th scope="row" className="ws-channel" title={hints[id]}>
                    {name}
                    <span className="ws-tier" data-tier={tier}>
                      {tier}
                    </span>
                  </th>
                  <td>
                    <button
                      type="button"
                      role="switch"
                      aria-label={'启用 ' + name}
                      aria-checked={row.enabled && !!row.verifiedAt}
                      disabled={!row.verifiedAt || changed}
                      onClick={() => void action({ action: 'toggle', id, enabled: !row.enabled })}
                    >
                      {row.verifiedAt ? (row.enabled ? '已启用' : '已停用') : '未验证'}
                    </button>
                    {cooldown && (
                      <span className="ws-cooling" title={cooldownLabel(cooldown)}>
                        {cooldown.status} 冷却 {Math.ceil((cooldown.until - Date.now()) / 1000)}s
                      </span>
                    )}
                  </td>
                  <td>
                    <div className="ws-input">
                      {id === 'deepseek' ? (
                        <fieldset disabled={blocked}>{accountPicker}</fieldset>
                      ) : (
                        <>
                          {id === 'you' && (
                            <select
                              aria-label="You.com 连接方式"
                              value={free ? 'free' : 'key'}
                              onChange={(e) => {
                                setMode(e.target.value === 'free' ? 'free' : 'key')
                                setKeys({ ...keys, you: '' })
                                clearNotice()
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
                              placeholder={
                                row.configured ? '已保存 · 输入新密钥替换' : '输入 API Key'
                              }
                              onChange={(e) => {
                                setKeys({ ...keys, [id]: e.target.value })
                                clearNotice()
                              }}
                            />
                          ) : row.configured ? (
                            <small>验证后移除原密钥</small>
                          ) : null}
                        </>
                      )}
                    </div>
                  </td>

                  <UsageCell row={used} />
                  <td>
                    <div className="ws-actions">
                      <button
                        type="button"
                        className={highlightPrimary ? 'ws-verify-btn mc-primary' : 'ws-verify-btn'}
                        title="验证会真实搜索一次并读取一页，计入用量。更换失败时保留原连接。"
                        disabled={verifyDisabled}
                        onClick={() => {
                          if (id === 'deepseek') void action(id)
                          else
                            void action({
                              id,
                              action: 'verify',
                              key: key || undefined,
                              keyless: free,
                            })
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

                      <Details
                        label={name + ' 更多操作'}
                        onClose={id === 'deepseek' ? onAccountMenuClose : undefined}
                      >
                        <p>
                          {name} · {hints[id]}
                        </p>
                        {id === 'deepseek' && (
                          <fieldset disabled={blocked}>{accountActions}</fieldset>
                        )}
                        {row.verifiedAt && (
                          <button
                            type="button"
                            disabled={changed}
                            onClick={() =>
                              void action({ action: 'toggle', id, enabled: !row.enabled })
                            }
                          >
                            {row.enabled ? '停用' : '启用'}此渠道
                          </button>
                        )}
                        {id !== 'deepseek' && (row.configured || row.verifiedAt) && (
                          <button
                            type="button"
                            className="mc-remove"
                            aria-label={'清除 ' + name}
                            onClick={() => {
                              void action({ id, action: 'clear' })
                            }}
                          >
                            清除
                          </button>
                        )}
                      </Details>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={4} aria-live="polite">
                <div className="ws-summary">
                  {failed ? (
                    <>
                      用量读取失败
                      <button type="button" onClick={refresh}>
                        重试
                      </button>
                    </>
                  ) : !data ? (
                    '正在读取用量…'
                  ) : (
                    <>
                      <b>本月合计</b>
                      {data.limit && data.percent != null && data.remaining != null ? (
                        <>
                          <span>本机共享上限 {fmt(data.limit)}</span>
                          <progress
                            className={data.remaining === 0 ? 'is-full' : undefined}
                            value={data.percent}
                            max={100}
                            aria-label="本月已用比例"
                          />
                          <strong className={data.remaining === 0 ? 'ws-exhausted' : ''}>
                            剩 {fmt(data.remaining)} 次
                          </strong>
                        </>
                      ) : (
                        <span>本机不限次数</span>
                      )}
                      <span>· {Number(adjacentMonth(current, 1).slice(5))}月1日重置</span>
                    </>
                  )}
                </div>
              </td>
              <UsageCell row={data?.usage} />
              <td className="ws-last">
                <Details label="计次口径" title="ⓘ 计次口径">
                  <p>{countingNote}</p>
                  <p>
                    密钥只保存在本机，验证会真实搜索一次并读取一页。本机各渠道共用每月上限，每月 1
                    日重置；历史月度统计可在「模型用量」查看。
                  </p>
                </Details>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  )
}
