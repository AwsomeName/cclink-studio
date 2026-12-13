import { useState } from 'react'
import type { BoardEdit } from '@shared/owner/desk-revision'
import { useAffairPresentations } from './use-affair-presentations'
import { folderKey } from '@shared/owner/research'
import type { Affair } from './affair'
import type { AffairStep } from './affair-plan'
import { acceptDirectory, refreshAffair } from './owner-store'

export function AgreementDoc({
  a,
  steps,
  openStep,
}: {
  a: Affair
  steps: AffairStep[]
  openStep: (step: AffairStep) => void
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [addition, setAddition] = useState('')
  const directory = a.directory
  const presentation = useAffairPresentations()[a.id]
  const original = presentation?.plan
  const proposal = directory?.deskRevision
  const review = presentation?.deskRevision
  const pending = proposal?.source === 'board' && review?.current
  const preview = pending ? review : undefined
  const plan = preview?.plan ?? original
  const writable = preview?.writable ?? a.writableSubdirs ?? []
  const outcomes = plan?.outcomes ?? []
  const folders = plan?.folders ?? []
  async function save(field: BoardEdit | (() => Promise<BoardEdit | null>)) {
    if (!directory) return
    setSaving(true)
    setError('')
    try {
      const edit = typeof field === 'function' ? await field() : field
      if (!edit) return
      let revision = directory.revision
      if (a.confirmed) {
        // Progress receipts may advance the journal while someone edits a field.
        // Only rebase over receipts when the displayed binding and plan still match.
        const latest = await window.cclinkStudio.ownerDirectories.get(a.id)
        if (latest.directory?.revision !== revision) {
          if (
            !latest.directory ||
            latest.ownerId !== a.ownerId ||
            latest.closedAt ||
            !latest.confirmed ||
            JSON.stringify(latest.research?.plan) !== JSON.stringify(original) ||
            JSON.stringify(latest.writableSubdirs ?? []) !==
              JSON.stringify(a.writableSubdirs ?? []) ||
            JSON.stringify(latest.paused ?? null) !== JSON.stringify(a.paused ?? null) ||
            latest.directory.deskRevision?.id !== proposal?.id
          )
            throw Error('方案已变化，请核对后再改。')
          revision = latest.directory.revision
        }
      }
      const saved = acceptDirectory(
        await window.cclinkStudio.ownerDirectories.editPlan(
          a.id,
          revision,
          proposal?.id ?? null,
          edit,
        ),
      )
      if (saved.directory?.error) throw Error(saved.directory.error)
      return true
    } catch (e) {
      setError(String(e))
      await refreshAffair(a.id)
    } finally {
      setSaving(false)
    }
  }
  function addFolder() {
    return save(async () => {
      const sources = window.cclinkStudio.ownerSources
      const candidate = await sources.prepare(a.id, null)
      if (!candidate) return null
      const available = await sources.confirm(a.id, candidate.token, true)
      const grant = available.find((f) => f.path === candidate.path && !f.error)
      if (!grant) throw Error('目录已变化，请重新选择')
      const key = folderKey(grant.id)
      return folders.some((f) => f.key === key)
        ? null
        : { folders: [...folders, { key, label: grant.label }] }
    })
  }
  return (
    <section
      className="own-doc own-agree"
      tabIndex={-1}
      data-owner-agreement={plan ? '' : undefined}
    >
      <h3>
        方案{' '}
        {plan && (
          <small>
            v{(a.research?.amendments?.length ?? 0) + 1}
            {pending ? ' · 修改稿' : ''}
          </small>
        )}
      </h3>
      {plan ? (
        <>
          <p>{plan.scope}</p>
          <p>{plan.output}</p>
          <fieldset
            className="own-plan-fields"
            disabled={
              saving ||
              !directory ||
              !!directory.error ||
              !!a.research?.proposal ||
              (!!proposal &&
                !pending &&
                proposal.revision === directory?.revision &&
                proposal.expiresAt > Date.now())
            }
          >
            <legend>验收清单</legend>
            <div data-owner-outcomes>
              {outcomes.map((item, i) => (
                <div className="own-plan-row" key={i + '-' + item.text}>
                  <input
                    aria-label={'验收项 ' + (i + 1)}
                    defaultValue={item.text}
                    maxLength={300}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur()
                    }}
                    onBlur={(e) => {
                      const text = e.target.value.trim()
                      if (text !== item.text)
                        void save({
                          outcomes: outcomes.map((o, n) => (n === i ? { ...o, text } : o)),
                        })
                    }}
                  />
                  <select
                    aria-label={'验收项 ' + (i + 1) + ' 要求'}
                    value={item.required ? 'required' : 'optional'}
                    onChange={(e) =>
                      void save({
                        outcomes: outcomes.map((o, n) =>
                          n === i ? { ...o, required: e.target.value === 'required' } : o,
                        ),
                      })
                    }
                  >
                    <option value="required">必需</option>
                    <option value="optional">可选</option>
                  </select>
                  <button
                    aria-label={'删除验收项 ' + (i + 1)}
                    onClick={() => void save({ outcomes: outcomes.filter((_, n) => n !== i) })}
                  >
                    移除
                  </button>
                </div>
              ))}
            </div>
            {outcomes.length < 8 && (
              <form
                className="own-plan-row"
                onSubmit={(e) => {
                  e.preventDefault()
                  void save({
                    outcomes: [...outcomes, { text: addition.trim(), required: true }],
                  }).then((ok) => {
                    if (ok) setAddition('')
                  })
                }}
              >
                <input
                  aria-label="新验收项"
                  placeholder="新验收项"
                  maxLength={300}
                  value={addition}
                  onChange={(e) => setAddition(e.target.value)}
                />
                <button disabled={!addition.trim()}>添加验收项</button>
              </form>
            )}
            <h4>授权边界</h4>
            <label>
              联网上限{' '}
              <input
                key={plan.web?.limit ?? 0}
                type="number"
                aria-label="联网上限"
                min="0"
                max="200"
                defaultValue={plan.web?.limit ?? 0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                onBlur={(e) => {
                  const limit = e.target.valueAsNumber
                  if (limit !== (plan.web?.limit ?? 0)) void save({ webLimit: limit })
                }}
              />{' '}
              次
            </label>
            <h5>读</h5>
            {plan.repos.map((repo) => (
              <div key={repo}>{repo}</div>
            ))}
            {folders.map((f) => (
              <div key={f.key}>
                {f.label}{' '}
                <button
                  aria-label={'移除只读目录 ' + f.label}
                  onClick={() => void save({ folders: folders.filter((x) => x.key !== f.key) })}
                >
                  移除
                </button>
              </div>
            ))}
            <button disabled={folders.length >= 8} onClick={() => void addFolder()}>
              选择本地只读目录
            </button>
            <h5>写</h5>
            <div>事务目录</div>
            {writable.map((dir) => (
              <div key={dir}>
                所在项目 / {dir}{' '}
                <button
                  aria-label={'移除可写子目录 ' + dir}
                  onClick={() => void save({ writable: writable.filter((d) => d !== dir) })}
                >
                  移除
                </button>
              </div>
            ))}
            <button
              disabled={writable.length >= 16}
              onClick={() =>
                void save(async () => {
                  const dir = await window.cclinkStudio.ownerDirectories.pickWriteDirectory(a.id)
                  return dir && !writable.includes(dir) ? { writable: [...writable, dir] } : null
                })
              }
            >
              选择项目子目录
            </button>
            <h5>对外</h5>
            <p>公开发布或发送须单独授权。{plan.web && '联网搜索词和网址发送给搜索服务。'}</p>
          </fieldset>
          {preview && (
            <div className="own-plan-preview">
              <strong>待生效</strong>
              {preview.rows?.map((r, i) => (
                <p key={i}>
                  {r.label} · {r.before || '无'} → {r.after || '无'}
                </p>
              ))}
            </div>
          )}
          <h4>计划步骤</h4>
          <ol>
            {steps.map((step) => (
              <li key={step.key}>
                <button className="own-link" onClick={() => openStep(step)}>
                  {step.title}
                </button>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p>方案草稿尚未生成。</p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
