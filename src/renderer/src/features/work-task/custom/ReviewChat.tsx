import { useEffect, useRef, useState } from 'react'
import {
  changeLimits,
  eligible,
  ranked,
  reason,
  type Review,
  type ModeRules,
  type ReviewAnswer,
} from '@shared/work-task/custom-review'
import { choose } from './ReviewBoard'
import { limits, localEdit } from './review-tools'
import { memoryKey, inRoot } from './mode-library'

type Message = { q: string; a: string }
type Suggestion = NonNullable<ReviewAnswer['suggestion']>
function read(key: string): { messages: Message[]; draft: string } {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (
      Array.isArray(saved?.messages) &&
      saved.messages.every((m: Message) => typeof m?.q === 'string' && typeof m.a === 'string') &&
      typeof saved.draft === 'string'
    )
      return saved
  } catch {
    /* Ignore a damaged local draft. */
  }
  return { messages: [], draft: '' }
}
export function ReviewChat({
  root,
  id,
  rules,
  review,
  design,
  change,
  apply,
  finish,
  toggle,
  hasJob,
  version,
}: {
  root: string
  id: string
  rules?: ModeRules
  review?: Review
  design: boolean
  change: (r: Review) => void
  apply: (r: ModeRules) => string
  finish: boolean
  toggle: (d: boolean) => void
  hasJob: boolean
  version: number
}) {
  const key = memoryKey(root, design ? 'designer' : 'conversation', id)
  const [{ messages, draft }, set] = useState(() => read(key))
  const [pending, wait] = useState(false),
    [advice, suggest] = useState<Suggestion>(),
    [error, fail] = useState('')
  const log = useRef<HTMLDivElement>(null)
  const ticket = useRef(0)
  const quote = rules?.kind === 'quote'
  useEffect(
    () => () => {
      ticket.current++
    },
    [],
  )
  useEffect(() => {
    suggest(undefined)
  }, [review?.progress.price, review?.progress.days])
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [messages, pending])
  function store(next: ReturnType<typeof read>, target = key) {
    set(next)
    try {
      localStorage.setItem(target, JSON.stringify(next))
    } catch {
      fail('本机历史空间不足，请先备份任务')
    }
  }
  function record(q: string, a: string, modeId?: string) {
    store(
      { messages: [...messages.slice(-39), { q, a }], draft: q === draft.trim() ? '' : draft },
      modeId ? memoryKey(root, 'designer', modeId) : key,
    )
  }
  const latest = useRef(review)
  latest.current = review
  async function send(q: string, ai = false) {
    if (!q || pending) return
    fail('')
    const token = ++ticket.current
    try {
      if (!ai && design) {
        const edit = localEdit(q, rules)
        if (edit) {
          const created = apply(edit)
          record(q, '已启用「' + edit.name + '」，仅影响新任务。', created)
          return
        }
      }
      if (!ai && review && !design && !finish) {
        const ids = ranked(review)
        if (q === '列出所有符合条件的厂家') {
          record(
            q,
            ids.length
              ? ids.map((i) => review.input.rows[i].name).join('、') + '。尚未更改入围名单。'
              : '没有符合条件的厂家。',
          )
          return
        }
        if (q === '推荐一家' && quote) {
          if (ids.length) {
            const note = reason(review, ids[0])
            suggest({ row: ids[0], note })
            record(q, '按本次条件排序，请核对推荐。')
          } else record(q, '本轮无合格项，请填写原因。')
          return
        }
        if (q === '选中全部记录' || q === '清空选择') {
          const next = structuredClone(review)
          next.progress.items.forEach((x, i) => {
            x.picked = q === '选中全部记录' && eligible(review, i)
          })
          change(next)
          record(q, '已选择 ' + next.progress.items.filter((x) => x.picked).length + ' 项。')
          return
        }
        if (quote && /^本次(预算|单价|交期)\s*[\d.,]+\s*[元天]?$/.test(q)) {
          const l = limits(q)
          if (l.price || l.days) {
            const next = changeLimits(
              review,
              l.price ?? review.progress.price,
              l.days ?? review.progress.days,
            )
            change(next)
            record(q, '已按新条件重新筛选。符合条件 ' + ranked(next).length + ' 家。')
            return
          }
        }
      }
      if (!ai) {
        fail('本地未识别此要求。可点击「发送给 AI」进一步处理。')
        return
      }
      if (!design && !review) return
      wait(true)
      const result = await window.cclinkStudio.workTask.reviewChat({
        root,
        request: q,
        history: messages.slice(-5).map(({ q, a }) => ({ q, a: a.slice(0, 2000) })),
        context: design
          ? { kind: 'customize', rules: rules ?? null }
          : { kind: 'work', review: review! },
      })
      if (token !== ticket.current || !inRoot(root)) return
      if (!result.success) throw Error(result.error)
      if (!design && review !== latest.current) throw Error('任务已变化，请基于最新内容重新提问')
      const { reply, rules: edit, suggestion } = result.data
      const created = edit && design ? apply(edit) : undefined
      if (!design) suggest(suggestion)
      record(q, reply + (edit ? ' · 已生效，仅影响新任务。' : ''), created)
    } catch (e) {
      fail(e instanceof Error ? e.message : '发送失败，请重试')
    } finally {
      if (ticket.current === token) wait(false)
    }
  }
  const actions = design
    ? !rules
      ? ['创建供应商比选', '创建试戴反馈复盘']
      : quote
        ? ['交期优先，最多 10 天', '低价优先，预算 90 元', '交付前入围理由必填']
        : [rules.group ? '取消分组' : '按类别分组', '新增字段「负责人」，必填']
    : quote
      ? ['列出所有符合条件的厂家', '推荐一家', '清空选择']
      : ['选中全部记录', '清空选择']
  return (
    <section className="rv rv-chat" aria-label="能力助手">
      <div className="rv-switch">
        <button disabled={!hasJob} aria-pressed={!design} onClick={() => toggle(false)}>
          任务对话
        </button>
        <button aria-pressed={design} onClick={() => toggle(true)}>
          定制能力
        </button>
      </div>
      <small>
        {design ? '默认规则 · 仅影响新任务' : '本次任务 · V' + version + ' · 不修改默认规则'}
      </small>
      <div ref={log} role="log">
        <p>
          {design
            ? '说说你想反复做的任务、要比较的资料和最终成果。明确的定制直接生效。'
            : '可以在中间直接选择，也可让我提供建议。结果由你确认。'}
        </p>
        {messages.map((m, i) => (
          <div key={i}>
            <p className="rv-question">{m.q}</p>
            <p>{m.a}</p>
          </div>
        ))}
        {pending && <p>AI 正在处理…</p>}
      </div>
      {advice && review && !design && !finish && eligible(review, advice.row) && (
        <div className="rv-card">
          <b>建议 · {review.input.rows[advice.row].name}</b>
          <p>{advice.note}</p>
          {review.progress.items[advice.row].picked ? (
            <strong>{quote ? '已入围' : '已保留'}</strong>
          ) : (
            <button
              className="primary"
              onClick={() => change(choose(review, advice.row, advice.note))}
            >
              {quote ? '加入入围名单' : '采纳建议'}
            </button>
          )}
        </div>
      )}
      {error && <div role="alert">{error}</div>}
      {finish && !design ? (
        <p>本次任务已锁定。仍可查看对话，或切换到定制能力。</p>
      ) : (
        <div className="rv-compose">
          <div>
            {actions.map((q) => (
              <button key={q} disabled={pending} onClick={() => void send(q)}>
                {q}
              </button>
            ))}
          </div>
          <small>
            {design
              ? '发送给 AI 会附上能力规则与近期定制对话。'
              : '发送给 AI 会附上本次资料、选择、备注和近期任务对话。'}
          </small>
          <textarea
            aria-label={design ? '定制要求' : '任务要求'}
            rows={3}
            maxLength={1000}
            disabled={pending}
            value={draft}
            placeholder={
              design
                ? '创建「周会复盘」，按类别分组，导出行动清单'
                : quote
                  ? '本次交期 7 天'
                  : '请为第 1 条提出建议'
            }
            onChange={(e) => store({ messages, draft: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send(draft.trim())
              }
            }}
          />
          <div className="rv-row">
            <button disabled={pending || !draft.trim()} onClick={() => void send(draft.trim())}>
              本地处理 ↵
            </button>
            <button
              className="primary"
              disabled={pending || !draft.trim()}
              onClick={() => void send(draft.trim(), true)}
            >
              发送给 AI
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
