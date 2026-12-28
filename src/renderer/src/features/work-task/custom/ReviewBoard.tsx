import { useLayoutEffect, useState } from 'react'
import type { Tab } from '../../../types'
import {
  changeLimits,
  eligible,
  ranked,
  reason,
  missing,
  reviewReport,
  type Review,
  type ModeVersion,
} from '@shared/work-task/custom-review'
import { parseRequirements, makeInput, numberValue, sample } from './review-tools'

export function choose(r: Review, i: number, note?: string) {
  const next = structuredClone(r),
    item = next.progress.items[i]
  if (!eligible(next, i)) return r
  item.picked = note !== undefined || !item.picked
  if (item.picked && !item.notes[0].trim() && note) {
    item.notes[0] = note
    item.auto = r.input.mode.rules.kind === 'quote' && note === reason(r, i)
  }
  return next
}
export function QuotePlot({ value: r, pick }: { value: Review; pick: (i: number) => void }) {
  const rows = r.input.rows,
    p = r.progress
  const maxP = Math.max(...rows.map((x) => x.price), p.price) * 1.1,
    maxD = Math.max(...rows.map((x) => x.days), p.days) * 1.1
  const x = (n: number) => 50 + (420 * n) / maxP,
    y = (n: number) => 192 - (163 * n) / maxD
  return (
    <svg className="rv-plot" viewBox="0 0 510 230" aria-label="报价与交期散点图">
      <rect
        x="50"
        y={y(p.days)}
        width={x(p.price) - 50}
        height={192 - y(p.days)}
        fill="currentColor"
        opacity=".08"
      />
      <path d="M50 22 V192 H481" stroke="currentColor" fill="none" />
      <path
        d={'M50 ' + y(p.days) + ' H' + x(p.price) + ' V192'}
        stroke="currentColor"
        strokeDasharray="4 4"
        fill="none"
      />
      <text x="12" y="16">
        交期 / 天
      </text>
      <text x="12" y={y(p.days) + 5}>
        {p.days}
      </text>
      <text x={x(p.price)} y="209" textAnchor="middle">
        {p.price}
      </text>
      <text x="416" y="224">
        单价 / 元
      </text>
      {rows.map((row, i) => (
        <g
          key={i}
          transform={'translate(' + x(row.price) + ' ' + y(row.days) + ')'}
          role="button"
          aria-label={row.name}
          aria-pressed={p.items[i].picked}
          aria-disabled={!eligible(r, i)}
          tabIndex={0}
          onClick={() => pick(i)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              pick(i)
            }
          }}
        >
          <title>{row.name + ' · ' + row.price + ' 元 / ' + row.days + ' 天'}</title>
          <circle
            r="12"
            stroke="currentColor"
            fill={p.items[i].picked ? 'var(--accent-color)' : 'var(--bg-primary)'}
          />
          <text
            y="4"
            textAnchor="middle"
            style={{ fill: p.items[i].picked ? 'white' : 'currentColor' }}
          >
            {i + 1}
          </text>
        </g>
      ))}
    </svg>
  )
}
// Keep unsubmitted materials only for the life of this tab, outside project storage.
type FormKey = NonNullable<Tab['workTaskDraft']>
const forms = new WeakMap<
  FormKey,
  {
    title: string
    text: string
    request: string
    price: string
    days: string
    version: number
  }
>()
export function StartReview({
  formKey,
  mode,
  create,
  busy,
}: {
  formKey: FormKey
  mode: ModeVersion
  create: (title: string, input: Review['input']) => void
  busy: boolean
}) {
  const rules = mode.rules,
    quote = rules.kind === 'quote'
  const [saved] = useState(() => forms.get(formKey))
  const changed = saved && saved.version !== mode.version
  const [text, setText] = useState(saved?.text ?? ''),
    [title, setTitle] = useState(
      saved?.title ?? rules.name + ' · ' + new Date().toLocaleDateString(),
    ),
    [request, setRequest] = useState(saved?.request ?? '')
  const [price, setPrice] = useState(!changed && saved ? saved.price : String(rules.price)),
    [days, setDays] = useState(!changed && saved ? saved.days : String(rules.days))
  useLayoutEffect(() => {
    forms.set(formKey, { title, text, request, price, days, version: mode.version })
  }, [formKey, title, text, request, price, days, mode.version])
  const [error, setError] = useState(''),
    [conflict, setConflict] = useState(false)
  function submit(sync = false) {
    try {
      setError('')
      setConflict(false)
      if (!title.trim()) throw Error('请输入任务名称')
      const notes = request.trim()
      const input = makeInput(
        mode,
        text,
        text === sample(rules) ? '内置示例' : '手动输入或粘贴',
        notes,
      )
      if (quote) {
        const p = numberValue(price),
          d = numberValue(days, true),
          { result: goal, notes: remaining } = parseRequirements(request)
        if (
          (goal.days !== undefined && goal.days !== d) ||
          (goal.price !== undefined && goal.price !== p)
        ) {
          if (!sync) {
            setConflict(true)
            throw Error('文字要求与上限不一致，请核对后再创建')
          }
          if (goal.price) setPrice(String(goal.price))
          if (goal.days) setDays(String(goal.days))
          return
        }
        input.request = remaining
        input.mode.rules.price = p
        input.mode.rules.days = d
      }
      create(title.trim(), input)
    } catch (e) {
      setError(e instanceof Error && e.name !== 'ZodError' ? e.message : '请核对输入资料与能力规则')
    }
  }
  return (
    <form
      className="rv-card"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <h2>新建任务</h2>
      {changed && <p>已保留填写的资料。能力已更新，请重新核对规则与条件。</p>}
      <label>
        任务名称
        <input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="rv-row">
        <strong>本次资料</strong>
        <button type="button" disabled={!!text.trim()} onClick={() => setText(sample(rules))}>
          填入示例
        </button>
      </div>
      <label>
        {quote ? '每行填写厂家、单价（元）、交期（天）' : '每行一条记录，可附类别'}
        ，用逗号或制表符分隔
        <textarea
          rows={6}
          placeholder={sample(rules)}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={50000}
        />
      </label>
      {quote && (
        <div className="rv-row">
          <label>
            单价上限（元）
            <input value={price} onChange={(e) => setPrice(e.target.value)} />
          </label>
          <label>
            交期上限（天）
            <input value={days} onChange={(e) => setDays(e.target.value)} />
          </label>
        </div>
      )}
      <label>
        本次要求
        <textarea
          rows={2}
          value={request}
          maxLength={600}
          onChange={(e) => setRequest(e.target.value)}
          placeholder="补充要求将随任务保存，未识别的文字仅作备注"
        />
      </label>
      <p>资料与审核结果会写入项目中的 .work.md 文件。{quote ? '以核对后的数值上限为准。' : ''}</p>
      {error && <p role="alert">{error}</p>}
      {conflict && (
        <button type="button" onClick={() => submit(true)}>
          采用文字要求
        </button>
      )}
      <button className="primary" disabled={busy}>
        创建并开始任务
      </button>
    </form>
  )
}
function AdjustLimits({ value: r, change }: { value: Review; change: (r: Review) => void }) {
  const [price, setPrice] = useState(String(r.progress.price)),
    [days, setDays] = useState(String(r.progress.days)),
    [error, setError] = useState('')
  return (
    <form
      className="rv-row"
      onSubmit={(e) => {
        e.preventDefault()
        try {
          change(changeLimits(r, numberValue(price), numberValue(days, true)))
          setError('')
        } catch {
          setError('请核对单价与交期')
        }
      }}
    >
      <label>
        单价上限（元）
        <input value={price} onChange={(e) => setPrice(e.target.value)} />
      </label>
      <label>
        交期上限（天）
        <input value={days} onChange={(e) => setDays(e.target.value)} />
      </label>
      <button>更新本次条件</button>
      {error && <span role="alert">{error}</span>}
    </form>
  )
}
export function ReviewBoard({
  value: r,
  title,
  change,
  confirm,
  busy,
  demo = false,
}: {
  value: Review
  title: string
  change: (r: Review) => void
  confirm: () => void
  busy: boolean
  demo?: boolean
}) {
  const {
      input: {
        rows,
        mode: { rules },
      },
      progress: p,
    } = r,
    quote = rules.kind === 'quote'
  const pick = (i: number) => change(choose(r, i))
  const sorted = rows.map((_, i) => i)
  if (!quote && rules.group) sorted.sort((a, b) => rows[a].category.localeCompare(rows[b].category))
  const [preview, setPreview] = useState('')
  const problem = missing(r)
  if (preview)
    return (
      <div className="rv-card">
        <h2>{demo ? '示例成果' : '核对成果'}</h2>
        <pre>{preview}</pre>
        <div className="rv-row">
          <button disabled={busy} onClick={() => setPreview('')}>
            返回修改
          </button>
          {!demo && (
            <button
              className="primary"
              disabled={busy || preview !== reviewReport(title, r)}
              onClick={confirm}
            >
              确认保存
            </button>
          )}
        </div>
        {!demo && (
          <p>确认后将锁定这项任务。如果项目使用 Git，Studio 会提交对应的 .work.md 文件。</p>
        )}
      </div>
    )
  return (
    <>
      <div className="rv-card">
        <div className="rv-row">
          <h2>{quote ? '报价与交期' : rules.group ? '分类评审' : '逐条评审'}</h2>
          <small>
            {demo ? '示例数据' : r.input.source} · {rows.length} 条
          </small>
        </div>
        {quote && (
          <>
            <p>
              {rules.priority === 'price' ? '低价' : '交期'}优先 · 单价 ≤ {p.price} 元 · 交期 ≤{' '}
              {p.days} 天
            </p>
            {!demo && <AdjustLimits key={p.price + '-' + p.days} value={r} change={change} />}
            <QuotePlot value={r} pick={pick} />
          </>
        )}
        {sorted.map((i, k) => {
          const x = rows[i],
            item = p.items[i],
            can = eligible(r, i)
          const edit = (fn: (it: typeof item) => void) => {
            const next = structuredClone(r)
            fn(next.progress.items[i])
            change(next)
          }
          return (
            <div key={i}>
              {!quote && rules.group && (!k || rows[sorted[k - 1]].category !== x.category) && (
                <h3>{x.category}</h3>
              )}
              <section className={'rv-record' + (item.picked ? ' picked' : '')}>
                <div className="rv-row">
                  <b>
                    {i + 1}. {x.name}
                  </b>
                  <span>{quote ? x.price + ' 元 · ' + x.days + ' 天' : x.category}</span>
                  <button aria-pressed={item.picked} disabled={!can} onClick={() => pick(i)}>
                    {!can
                      ? [x.price > p.price ? '超预算' : '', x.days > p.days ? '超交期' : ''].join(
                          ' ',
                        )
                      : item.picked
                        ? '取消选择'
                        : quote
                          ? '入围'
                          : '保留'}
                  </button>
                </div>
                {item.picked &&
                  rules.fields.map((f, n) => (
                    <label key={n}>
                      {f.name}
                      {f.required ? ' · 必填' : ''}
                      <input
                        maxLength={500}
                        value={item.notes[n]}
                        onChange={(e) =>
                          edit((it) => {
                            it.notes[n] = e.target.value
                            if (!n) it.auto = false
                          })
                        }
                      />
                    </label>
                  ))}
                {item.picked && item.recheck && (
                  <button
                    onClick={() =>
                      edit((it) => {
                        it.recheck = false
                      })
                    }
                  >
                    条件已变化 · 已重新核对
                  </button>
                )}
              </section>
            </div>
          )
        })}
        {!ranked(r).length && (
          <label>
            本轮无合格项 · 原因
            <input
              maxLength={500}
              value={p.empty}
              onChange={(e) => change({ ...r, progress: { ...p, empty: e.target.value } })}
            />
          </label>
        )}
      </div>
      <div className="rv-row rv-foot">
        <span>
          {problem || '已选 ' + p.items.filter((x) => x.picked).length + ' 项 · ' + rules.output}
        </span>
        <button
          className="primary"
          disabled={busy || !!problem}
          onClick={() => setPreview(reviewReport(title, r))}
        >
          {demo ? '查看示例成果' : '确认成果'}
        </button>
      </div>
    </>
  )
}
