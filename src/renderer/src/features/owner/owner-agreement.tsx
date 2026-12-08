import { useState, type ReactNode } from 'react'
import type { Affair } from './affair'
import type { AffairStep } from './affair-plan'
import { AuthorizationCard, ProposalDiff, RosterCard, SessionsCard } from './owner-board'
import { acceptDirectory } from './owner-store'
import { TierTag } from './owner-flow'

/**
 * The agreement as one document: what this affair wants and what it may do. Only the user
 * confirms it; every change becomes a draft version first. Sections link to the officer chat.
 */
export function AgreementDoc({
  a,
  steps,
  version,
  sourceGrants,
  canConfirm,
  busy,
  running,
  confirm,
  confirmRevision,
  withdraw,
  ask,
}: {
  a: Affair
  steps: AffairStep[]
  version: { current: number; draft?: number }
  sourceGrants: number
  canConfirm: boolean
  busy: boolean
  running?: string
  confirm: () => void
  confirmRevision: () => void
  withdraw: () => void
  ask: (prefix: string) => void
}) {
  const r = a.research!
  const plan = r.plan
  const amendments = r.amendments ?? []
  const section = (name: string, body: ReactNode, hint?: string) => (
    <section className="own-agree-sec">
      <h4>
        {name}
        {hint && <small>{hint}</small>}
        <button className="own-link" onClick={() => ask('改约定 · ' + name + '：')}>
          改
        </button>
      </h4>
      {body}
    </section>
  )
  return (
    <section className="own-doc own-agree" data-owner-agreement={plan ? '' : undefined}>
      <small className="own-crumb">约定 · 这件事要什么、允许做什么 · 只有你能确认</small>
      <div className="own-agree-head">
        <h3>约定</h3>
        <div className="own-versions" aria-label="约定版本">
          {Array.from({ length: version.current }, (_, i) => (
            <span key={i} className={'own-ver' + (i + 1 === version.current ? ' current' : '')}>
              v{i + 1}
              {i + 1 === version.current ? ' · 生效中' : ''}
            </span>
          ))}
          {version.draft && (
            <span className="own-ver draft">
              v{version.draft} · {version.current ? '修改稿' : '草稿'}
            </span>
          )}
        </div>
      </div>
      {!plan ? (
        <p className="own-agree-empty">
          Bot 正在把你的要求整理成目标、交付物和授权；需要补充时会在本页的交办沟通里问你。
        </p>
      ) : (
        <>
          {!a.confirmed && (
            <div className="own-banner amber">
              <div>
                <b>约定 v1 草稿 · 确认后才会开始执行</b>
                <small>
                  确认后按下面的范围执行，具体操作仍受 Studio 权限模式和 Bot
                  级别约束。想改哪一节，点它旁边的“改”或在本页的交办沟通里说。
                </small>
              </div>
              <div className="own-card-actions">
                <button
                  className="own-primary"
                  disabled={!canConfirm || busy}
                  onClick={confirm}
                  data-owner-confirm-doc
                >
                  确认约定，开始
                </button>
                <TierTag t="confirm" />
              </div>
            </div>
          )}
          {r.proposal && (
            <div className="own-banner amber">
              <div>
                <b>
                  修改稿 v{version.draft} · 确认前仍按 v{version.current} 执行
                </b>
                <small>{r.proposal.why}</small>
              </div>
              <ProposalDiff a={a} />
              <div className="own-card-actions">
                <button className="own-primary" disabled={busy} onClick={confirmRevision}>
                  确认修订并继续
                </button>
                <TierTag t="confirm" />
                <button disabled={busy} onClick={withdraw}>
                  不改，返回
                </button>
                <TierTag t="now" />
              </div>
            </div>
          )}
          {section(
            '目标',
            <dl className="own-kv">
              <dt>要弄清</dt>
              <dd>{a.goal}</dd>
              <dt>范围</dt>
              <dd>{plan.scope}</dd>
              <dt>时间</dt>
              <dd>{plan.timing ?? '无硬截止 · 无投入上限 · 按回执推进'}</dd>
            </dl>,
          )}
          {section(
            '交付物',
            <dl className="own-kv">
              <dt>交付与验收</dt>
              <dd>{plan.output}</dd>
              {(plan.outcomes ?? []).length > 0 && (
                <>
                  <dt>交付结果</dt>
                  <dd data-owner-outcomes>
                    {plan.outcomes!.map((o, i) => (
                      <div key={i}>
                        <span className={'own-tool' + (o.required ? ' required' : '')}>
                          {o.required ? '必需' : '可选'}
                        </span>
                        {o.text}
                      </div>
                    ))}
                    <small>必需结果依赖的步骤被跳过时，不会标为已交付。</small>
                  </dd>
                </>
              )}
              {a.directory && (
                <>
                  <dt>保存位置</dt>
                  <dd className="own-path">{a.directory.path}</dd>
                </>
              )}
            </dl>,
          )}
          {section(
            '授权',
            <>
              {a.directory && a.ownerId && <WriteScope key={a.id} a={a} busy={busy} />}
              <AuthorizationCard a={a} />
              {!a.confirmed && sourceGrants > (plan.folders ?? []).length && (
                <small>
                  另有已授权的本地目录未列入约定；需要使用时，在本页的交办沟通里告诉 Bot 加入。
                </small>
              )}
            </>,
            '扩大授权一律要你确认',
          )}
          {section(
            '分工',
            <>
              <RosterCard steps={steps} />
              <SessionsCard a={a} running={running} />
            </>,
            '哪类工作用哪个运行时',
          )}
          {amendments.length > 0 && (
            <section className="own-agree-sec">
              <h4>版本记录</h4>
              <ol className="own-ver-log">
                <li>
                  <b>v1</b> 首次确认
                </li>
                {amendments.map((m, i) => (
                  <li key={i}>
                    <b>v{i + 2}</b> {new Date(m.at).toLocaleString()} ·{' '}
                    {m.kind === 'goal' ? '调整目标' : '扩大来源'}：{m.text}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </>
      )}
    </section>
  )
}

function WriteScope({ a, busy }: { a: Affair; busy: boolean }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const dirs = a.writableSubdirs ?? []
  async function change(remove?: string) {
    setSaving(true)
    setError('')
    try {
      const api = window.cclinkStudio.ownerDirectories
      const picked = remove ? null : await api.pickWriteDirectory(a.id)
      const next = remove
        ? dirs.filter((d) => d !== remove)
        : [...new Set([...dirs, ...(picked ? [picked] : [])])]
      if (next.length !== dirs.length)
        acceptDirectory(await api.save({ ...a, writableSubdirs: next }, a.directory!.revision))
    } catch (e) {
      setError(String(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <fieldset disabled={saving || busy || a.confirmed}>
      <legend>执行会话可写目录</legend>
      <div>交办目录 · {a.directory!.path}</div>
      {dirs.map((dir) => (
        <label key={dir}>
          <input type="checkbox" checked onChange={() => void change(dir)} />
          所在项目 / {dir}
        </label>
      ))}
      {!a.confirmed && (
        <button disabled={dirs.length >= 16} onClick={() => void change()}>
          选择项目子目录
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  )
}
