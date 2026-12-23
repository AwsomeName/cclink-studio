import React, { useId, useState, type ReactNode } from 'react'
import {
  SEARCH_NAMES,
  type WebSearchStatus,
  type WebSearchMonthUsage,
  type ProviderAction,
  type SearchProviderId,
} from '@shared/web-search/web-search-types'
import { adjacentMonth, countingNote, useWebSearchUsage } from './use-web-search-usage'

const hints = {
  deepseek: '复用或关联本机密钥',
  you: 'MCP · 可免密钥，有调用限制',
  tavily: 'Basic · 搜索和提取',
  exa: 'Lite · 最多 10 条',
  doubao: 'Custom · 按量后付费 Key',
}

type TableProps = {
  status: WebSearchStatus
  order: SearchProviderId[]
  move: (id: SearchProviderId, index: number) => void
  accountPicker: ReactNode
  accountActions: ReactNode
  failed: boolean
  refresh: () => Promise<void>
  agent: ReactNode
  mode?: 'free' | 'key'
  setMode: (mode: 'free' | 'key') => void
  keysByProvider: Partial<Record<SearchProviderId, string>>
  setKeys: (keys: TableProps['keysByProvider']) => void
  clearNotice: () => void
  busy: string
  dirty: boolean
  managed: boolean
  action: (input: ProviderAction | 'deepseek') => Promise<void>
}

const fmt = (n: number) => n.toLocaleString('zh-CN')

function UsageCells({ row }: { row?: Pick<WebSearchMonthUsage, 'search' | 'fetch'> }) {
  return (
    <>
      <td className="ws-num">{row ? fmt(row.search) : '—'}</td>
      <td className="ws-num">{row ? fmt(row.fetch) : '—'}</td>
      <td className="ws-num ws-total">{row ? fmt(row.search + row.fetch) : '—'}</td>
    </>
  )
}

function Details({
  label,
  children,
  title,
}: {
  label: string
  children: ReactNode
  title?: string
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
        onClick={(e) => {
          if ((e.target as Element).closest('button')) e.currentTarget.hidePopover()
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
  failed,
  refresh,
  agent,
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
  const [previous, setPrevious] = useState(false)
  const current = status.usage.month
  const months = [current, adjacentMonth(current, -1)]
  const month = months[Number(previous)]
  const selection = useWebSearchUsage(status, month)
  const data = failed ? null : selection.data
  const noHistory = previous && data && !data.total && !data.usage.failed
  const blocked = dirty || Object.values(keys).some(Boolean)
  return (
    <section className="ws-services" aria-label="搜索服务">
      <div className="mc-row">
        <h2>
          搜索服务{' '}
          <small>
            {status.providers.filter((r) => r.enabled && r.verifiedAt).length} 家可用 ·
            拖动或用箭头调整顺序
          </small>
        </h2>
        <div className="mc-inline">
          <div className="ws-months" role="group" aria-label="用量月份">
            {months.map((m, i) => (
              <button key={m} aria-pressed={month === m} onClick={() => setPrevious(i === 1)}>
                {m.slice(0, 4)}年{Number(m.slice(5))}月
              </button>
            ))}
          </div>
          <Details label="计次口径" title="ⓘ 计次口径">
            <p>{countingNote}</p>
            <p>本机各渠道共用每月上限，每月 1 日重置。账号余额以服务商为准。</p>
          </Details>
          {agent}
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
            <col className="ws-count-col" />
            <col className="ws-count-col" />
            <col className="ws-action-col" />
          </colgroup>
          <thead>
            <tr>
              <th>顺序</th>
              <th className="ws-channel">渠道</th>
              <th>状态</th>
              <th>凭证与配置</th>
              <th className="ws-num">搜索</th>
              <th className="ws-num">读取</th>
              <th className="ws-num">已用</th>
              <th className="ws-last">操作</th>
            </tr>
          </thead>
          <tbody>
            {order.map((id, i) => {
              const row = status.providers.find((r) => r.id === id)!
              const name = SEARCH_NAMES[id]
              const free = id === 'you' && (mode ? mode === 'free' : !row.configured)
              const key = keys[id]?.trim()
              const changed = !!key || (id === 'you' && !!row.verifiedAt && free !== row.keyless)
              const used = data?.providers[id]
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
                        aria-label={'上移 ' + name}
                        disabled={!i}
                        onClick={() => move(id, i - 1)}
                      >
                        ↑
                      </button>
                      <button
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
                  </th>
                  <td>
                    {' '}
                    <button
                      role="switch"
                      aria-label={'启用 ' + name}
                      aria-checked={row.enabled && !!row.verifiedAt}
                      disabled={!row.verifiedAt || changed}
                      onClick={() => void action({ action: 'toggle', id, enabled: !row.enabled })}
                    >
                      {row.verifiedAt ? (row.enabled ? '已启用' : '已停用') : '未验证'}
                    </button>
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

                  <UsageCells row={used} />
                  <td>
                    <div className="ws-actions">
                      <button
                        title="验证会真实搜索一次并读取一页，计入用量。更换失败时保留原连接。"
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

                      <Details label={name + ' 更多操作'}>
                        <p>
                          {name} · {hints[id]}
                        </p>
                        {id === 'deepseek' && (
                          <fieldset disabled={blocked}>{accountActions}</fieldset>
                        )}
                        {row.verifiedAt && (
                          <button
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
                  {failed || selection.failed ? (
                    <>
                      用量读取失败<button onClick={failed ? refresh : selection.retry}>重试</button>
                    </>
                  ) : !data ? (
                    '正在读取用量…'
                  ) : previous ? (
                    <>
                      <b>上月合计</b>
                      {noHistory ? '暂无记录' : '本机历史记录'}
                    </>
                  ) : (
                    <>
                      <b>本月合计</b>
                      {data.limit && data.percent != null && data.remaining != null ? (
                        <>
                          <span>本机共享上限 {fmt(data.limit)}</span>
                          <progress value={data.percent} max={100} aria-label="本月已用比例" />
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
              <UsageCells row={noHistory ? undefined : data?.usage} />
              <td className="ws-last">本机统计</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <small>
        密钥只保存在本机。验证会真实搜索一次并读取一页，通过后保存并启用。更换失败时保留原连接。
      </small>
    </section>
  )
}
