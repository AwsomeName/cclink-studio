import { useState } from 'react'
import { shiftTopicDay, type ScheduledTopic } from '@shared/promotion-topics'
import { shiftMonth } from '../workspace-open/diary-calendar-store'
import { TopicDialog, TopicEditor } from './TopicEditor'
import type { TopicState } from './topic-store'

export function TopicStatus({ topic, today }: { topic: ScheduledTopic; today: string }) {
  return (
    <span className="topic-status">
      {topic.date < today && <b>已延期 · </b>}
      {topic.status === 'handed' ? '已转稿件' : '待写文案'}
    </span>
  )
}

function visibleDates(anchor: string, month: boolean) {
  const first = month ? anchor.slice(0, 7) + '-01' : anchor
  const lead = new Date(first).getUTCDay()
  const last = shiftTopicDay(shiftMonth(anchor.slice(0, 7), 1) + '-01', -1)
  const size = month ? Math.ceil((lead + new Date(last).getUTCDate()) / 7) * 7 : 7
  return Array.from({ length: size }, (_, i) => shiftTopicDay(first, i - lead))
}

export function TopicCalendar({ state, items }: { state: TopicState; items: ScheduledTopic[] }) {
  const { today } = state.data
  const [browsing, setBrowsing] = useState(() => items.find((t) => t.id === state.selected)?.date)
  const [month, setMonth] = useState(false)
  const [editing, setEditing] = useState<string>()
  const current = items.find((t) => t.id === editing)
  const anchor = browsing ?? today
  const dates = visibleDates(anchor, month)
  const move = (step: number) =>
    setBrowsing(
      month ? shiftMonth(anchor.slice(0, 7), step) + '-01' : shiftTopicDay(anchor, step * 7),
    )
  const events = new Map<string, ScheduledTopic[]>()
  for (const item of items) {
    if (!events.has(item.date)) events.set(item.date, [])
    events.get(item.date)!.push(item)
  }
  const late = items.filter((t) => t.date < today)
  return (
    <>
      <small>点击主题修改排期或目标平台，修改自动保存。</small>
      <div className="topic-row">
        <div className="topic-actions">
          <button aria-label="上一期" onClick={() => move(-1)}>
            ‹
          </button>
          <strong>{month ? anchor.slice(0, 7) : dates[0] + ' — ' + dates[6]}</strong>
          <button aria-label="下一期" onClick={() => move(1)}>
            ›
          </button>
          <button onClick={() => setBrowsing(undefined)}>今天</button>
        </div>
        <div className="topic-actions">
          <button aria-pressed={!month} onClick={() => setMonth(false)}>
            周视图
          </button>
          <button aria-pressed={month} onClick={() => setMonth(true)}>
            月视图
          </button>
        </div>
      </div>
      {!!late.length && (
        <button className="topic-late" onClick={() => setBrowsing(late[0].date)}>
          已延期 {late.length} 条 · 定位最早主题
        </button>
      )}
      <div className="topic-scroll">
        <div className={'topic-grid' + (month ? '' : ' topic-week')}>
          {['日', '一', '二', '三', '四', '五', '六'].map((day) => (
            <small key={day}>周{day}</small>
          ))}
          {dates.map((day) => (
            <section
              key={day}
              aria-label={day}
              aria-current={day === today ? 'date' : undefined}
              className={
                month && day.slice(0, 7) !== anchor.slice(0, 7) ? 'topic-other' : undefined
              }
            >
              <small>
                {day.slice(5).replace('-', '/')} {day === today && '今天'}
              </small>
              {events.get(day)?.map((item) => (
                <button
                  key={item.id}
                  onClick={() => {
                    state.change({ selected: item.id })
                    setEditing(item.id)
                  }}
                  title={item.title}
                >
                  <strong>{item.title}</strong>
                  <small>{item.platforms.join(' / ') || '待选平台'}</small>
                  <TopicStatus topic={item} today={today} />
                </button>
              ))}
            </section>
          ))}
        </div>
      </div>
      {current && (
        <TopicDialog title="调整排期" close={() => setEditing(undefined)}>
          <TopicEditor topic={current} state={state} close={() => setEditing(undefined)} />
          <button
            className="topic-primary"
            disabled={!!state.busy}
            onClick={() => {
              setBrowsing(current.date)
              setEditing(undefined)
            }}
          >
            完成并查看排期
          </button>
        </TopicDialog>
      )}
    </>
  )
}
