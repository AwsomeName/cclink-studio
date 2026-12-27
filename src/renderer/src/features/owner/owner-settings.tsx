import { showBotList } from './bot-topbar-actions'
import { useEffect, useState } from 'react'
import type { OwnerWebStatus } from '@shared/ipc/owner-web'
import type { ComputeSlotBoard } from '@shared/compute-slots'
import {
  DEFAULT_WEB_LIMIT,
  deskSlot,
  OWNER_SLOT_NEEDS_STUDIO_TOOLS,
  defaultRuntimeFixed,
  defaultRuntimeOrder,
  ownerLocalSlots,
  ownerSlotId,
  ownerSlotKind,
  type OwnerPreferencesView,
  type OwnerSlotId,
  type OwnerWorkType,
} from '@shared/ipc/owner-preferences'
import { useOwnerPrefs } from './owner-status'
import { DeletedOwners } from './owner-deletion'
import { slotTitle } from './owner-slots'
const WORK: [OwnerWorkType, string, string][] = [
  ['coordinate', '统筹', 'Bot 自己：维护事务文件、拆解、判断'],
  ['research', '检索取证', '执行会话 A、B…：读资料、查源码、记出处'],
]

/** Owner-wide defaults. Nothing here grants a read permission. */
export function OwnerSettings() {
  const prefs = useOwnerPrefs((s) => s.prefs)
  useEffect(() => {
    void useOwnerPrefs.getState().load()
  }, [])
  const loadError = useOwnerPrefs((s) => s.error)
  const setPrefs = useOwnerPrefs((s) => s.set)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [web, setWeb] = useState<OwnerWebStatus | null>(null)
  const [limitDraft, setLimitDraft] = useState<string | null>(null)
  const [board, setBoard] = useState<ComputeSlotBoard | null>(null)
  useEffect(() => {
    // Read the board as last observed; opening settings never probes other machines.
    let live = true
    void window.cclinkStudio.computeSlots
      ?.getBoard()
      .then((r) => live && r.success && setBoard(r.value))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    let live = true
    void window.cclinkStudio.ownerWeb
      .status()
      .then((s) => live && setWeb(s))
      .catch(() => live && setWeb({ ready: false, reason: '联网搜索服务未就绪' }))
    return () => {
      live = false
    }
  }, [])
  async function run(fn: () => Promise<OwnerPreferencesView | null>) {
    setBusy(true)
    setError('')
    try {
      const next = await fn()
      if (next) setPrefs(next)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const api = window.cclinkStudio.ownerPreferences
  if (!prefs)
    return (
      <div className="own-settings">
        <h1>Bot 全局默认</h1>
        {loadError ? <p role="alert">{loadError}</p> : <p>读取中…</p>}
        <DeletedOwners />
      </div>
    )
  // An older main process may not report runtimes yet; show the defaults it would use.
  const limit = Number(limitDraft)
  const validLimit = Number.isInteger(limit) && limit >= 1 && limit <= 200
  const runtimes = prefs.runtimes ?? defaultRuntimeOrder()
  const fixed = prefs.runtimeFixed ?? defaultRuntimeFixed()
  // Slots on other machines show up so the user sees why they cannot be chosen (ADR 0043 §4).
  const elsewhere =
    board?.nodes
      .filter((n) => n.source !== 'local')
      .flatMap((n) =>
        n.runtimes
          .filter((r) => r.status !== 'not-installed')
          .map((r) => ({
            id: ownerSlotId(n.nodeId, r.runtimeId),
            name: r.name + ' · 经 ' + n.name,
          })),
      ) ?? []
  const references = prefs.roots.filter((r) => r.purpose === 'reference')
  return (
    <div className="own-settings">
      <h1>Bot 全局默认</h1>
      <button onClick={() => showBotList(false)}>旧版 Bot 管理</button>
      <div className="own-banner">
        适用于所有项目中跟随默认的 Bot。单个 Bot 已自定义的设置保持不变。登记目录不会授予读取权限。
      </div>
      {error && <p role="alert">{error}</p>}

      <section className="own-set">
        <h3>常用参考目录</h3>
        <div>
          {references.map((r) => (
            <div className="own-box" key={r.id} data-owner-root={r.label}>
              <span title={r.path}>📁 {r.path}</span>
              <span className="own-tag">
                已登记 · {r.grantedAffairs ? '已授权给 ' + r.grantedAffairs + ' 件事务' : '未授权'}
              </span>
              <span className="own-flex" />
              <button disabled={busy} onClick={() => void run(() => api.remove(r.id))}>
                移除
              </button>
              {r.error && <small role="alert">{r.error}</small>}
            </div>
          ))}
          <button disabled={busy} onClick={() => void run(() => api.register('reference'))}>
            ＋ 登记目录…
          </button>
          <small>
            登记后只出现在授权时的候选列表；要在具体事务里选择并确认授权后才能读取。移除登记不撤销已有授权。
          </small>
        </div>
      </section>

      <section className="own-set" data-owner-channels>
        <h3>取证通道</h3>
        <div>
          <div className="own-box" data-owner-channel="web">
            <span>
              <b>公开网页</b>
              <small>
                搜索、读取公开网页；按联网搜索策略调用，各家分别计费，用量计入"Bot 调研"
              </small>
            </span>
            <span className="own-flex" />
            <span className={'own-tag' + (web?.ready ? ' ok' : '')}>
              {web ? (web.ready ? '已就绪' : '未开放') : '检查中…'}
            </span>
          </div>
          {web && !web.ready && <small role="status">{web.reason}</small>}
          <div className="own-box">
            <span>
              <b>GitHub 仓库文件</b>
              <small>公开仓库的 README、文档和源码；沿用已保存的 GitHub 凭证</small>
            </span>
            <span className="own-flex" />
            <span className="own-tag ok">已就绪</span>
          </div>
          <div className="own-box">
            <span>
              <b>本地参考目录</b>
              <small>按事务授权，只读</small>
            </span>
            <span className="own-flex" />
            <span className="own-tag ok">已就绪</span>
          </div>
          <label className="own-check" data-owner-web-limit>
            每件事务默认联网上限{' '}
            <input
              type="number"
              min={1}
              max={200}
              value={limitDraft ?? String(prefs.webLimit ?? DEFAULT_WEB_LIMIT)}
              disabled={busy}
              onChange={(e) => setLimitDraft(e.target.value)}
              style={{ width: 64 }}
            />{' '}
            次
          </label>
          {limitDraft !== null && (
            <div className="own-settings-row">
              <button
                disabled={busy || !validLimit}
                onClick={() =>
                  void run(async () => {
                    const next = await api.update({ webLimit: limit })
                    setLimitDraft(null)
                    return next
                  })
                }
              >
                保存联网上限
              </button>
              <button disabled={busy} onClick={() => setLimitDraft(null)}>
                取消
              </button>
              {!validLimit && <small role="alert">请输入 1 到 200 的整数</small>}
            </div>
          )}
          <small>
            搜索和读取一页各算 1
            次。新调研按这个值起草，已有方案不变。是否需要确认追加次数取决于当前权限。
          </small>
        </div>
      </section>

      <section className="own-set" data-owner-runtimes>
        <h3>运行时分工</h3>
        <div>
          <label>
            主聊天默认运行时{' '}
            <select
              disabled={busy}
              aria-label="主聊天默认运行时"
              value={prefs.deskSlot}
              onChange={(e) =>
                void run(() => api.update({ deskSlot: deskSlot.parse(e.target.value) }))
              }
            >
              {deskSlot.options.map((slot) => (
                <option key={slot} value={slot}>
                  {slotTitle(slot)}
                </option>
              ))}
            </select>
          </label>
          {WORK.map(([type, title, hint]) => {
            const order = runtimes[type]
            const save = (next: OwnerSlotId[]) =>
              void run(() => api.update({ runtimes: { ...runtimes, [type]: next } }))
            const option = (slot: OwnerSlotId) => (
              <option key={slot} value={slot}>
                {slotTitle(slot)}
              </option>
            )
            return (
              <div className="own-box" key={type} data-owner-work-type={type}>
                <span>
                  <b>{title}</b>
                  <small>{hint}</small>
                </span>
                <span className="own-flex" />
                <label>
                  首选{' '}
                  <select
                    aria-label={title + '首选算力位'}
                    value={order[0]}
                    disabled={busy}
                    onChange={(e) => {
                      const first = e.target.value
                      save([first, ...order.filter((k) => k !== first)].slice(0, order.length))
                    }}
                  >
                    {ownerLocalSlots.map(option)}
                    {order[0] && !ownerSlotKind(order[0]) && option(order[0])}
                  </select>
                </label>
                <label>
                  备选{' '}
                  <select
                    aria-label={title + '备选算力位'}
                    value={order[1] ?? ''}
                    disabled={busy}
                    onChange={(e) => save(e.target.value ? [order[0], e.target.value] : [order[0]])}
                  >
                    <option value="">不用备选</option>
                    {ownerLocalSlots.filter((k) => k !== order[0]).map(option)}
                  </select>
                </label>
                <label
                  className="own-fixed"
                  title="只用首选；它不可用时这一步停下等你处理，不改用备选"
                >
                  <input
                    type="checkbox"
                    aria-label={title + '固定使用首选'}
                    checked={fixed[type]}
                    disabled={busy}
                    onChange={(e) =>
                      void run(() =>
                        api.update({ runtimeFixed: { ...fixed, [type]: e.target.checked } }),
                      )
                    }
                  />{' '}
                  固定，不回落
                </label>
              </div>
            )
          })}
          {elsewhere.length > 0 && (
            <div className="own-box" data-owner-slots-elsewhere>
              <span>
                <b>其他算力位（暂不可选）</b>
                <small>{OWNER_SLOT_NEEDS_STUDIO_TOOLS}。</small>
                {elsewhere.map((s) => (
                  <small key={s.id} aria-disabled="true">
                    {s.name}
                  </small>
                ))}
              </span>
            </div>
          )}
          <small>
            新开会话时按顺序取第一个就绪的算力位；勾选“固定”后只用首选，不可用时这一步报错等你处理。单件交办可以在交办详情里指定算力位，它也不回落。原因写进事务的分工和工作记录；已有会话不换算力位。各算力位的账号和额度在“设置
            → 运行时额度”查看。agy 仅支持纯文本交办。
          </small>
        </div>
      </section>

      <section className="own-set">
        <h3>常用来源</h3>
        <div>
          {(
            [
              ['github', '官方 GitHub 仓库'],
              ['docs', '官方文档站'],
              ['thirdParty', '论文与第三方博客'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="own-check">
              <input
                type="checkbox"
                checked={prefs.sources[key]}
                disabled={busy}
                onChange={(e) =>
                  void run(() =>
                    api.update({ sources: { ...prefs.sources, [key]: e.target.checked } }),
                  )
                }
              />
              {label}
            </label>
          ))}
          <small>Bot 拟约定时参考这些偏好；具体范围以每件事务确认的约定为准。</small>
        </div>
      </section>

      <section className="own-set">
        <h3>需要我时提醒</h3>
        <div>
          <label className="own-check">
            <input
              type="checkbox"
              checked={prefs.reminders.topbarCount}
              disabled={busy}
              onChange={(e) =>
                void run(() => api.update({ reminders: { topbarCount: e.target.checked } }))
              }
            />
            Bot 面板收起时在顶栏显示待决数量
          </label>
          <small>只计本项目开启提醒的 Bot 的待决事务。</small>
        </div>
      </section>
      <DeletedOwners />
    </div>
  )
}
