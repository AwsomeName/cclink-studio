import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  nextTopicDate,
  shiftTopicDay,
  topicPlatforms,
  type ScheduledTopic,
  type TopicPlatform,
} from '@shared/promotion-topics'
import { topicAssetLabel, type TopicState } from './topic-store'

export function TopicDialog({
  title,
  children,
  close,
}: {
  title: string
  children: ReactNode
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog className="topic-dialog" aria-label={title} ref={ref} onCancel={close}>
      <div className="topic-row">
        <strong>{title}</strong>
        <button type="button" aria-label="关闭" onClick={close}>
          ×
        </button>
      </div>
      {children}
    </dialog>
  )
}

function Platforms({
  value,
  change,
  disabled,
}: {
  value: TopicPlatform[]
  change: (platforms: TopicPlatform[]) => void
  disabled?: boolean
}) {
  return (
    <fieldset disabled={disabled}>
      <legend>勾选目标平台</legend>
      <div className="topic-actions">
        {topicPlatforms.map((p) => (
          <label key={p} className="topic-chip">
            <input
              type="checkbox"
              checked={value.includes(p)}
              onChange={(e) =>
                change(e.target.checked ? [...value, p] : value.filter((item) => item !== p))
              }
            />
            {p}
          </label>
        ))}
      </div>
      <small>
        各平台使用独立文案，
        {value.length ? '已选 ' + value.length + ' 个平台。' : '选择平台后即可去写稿。'}
      </small>
    </fieldset>
  )
}

export function CreateTopic({ state }: { state: TopicState }) {
  const { data, filter, busy, run, change, error } = state
  const [platforms, setPlatforms] = useState<TopicPlatform[]>([])
  const close = () => change({ creating: false })
  return (
    <TopicDialog title="手动新建主题" close={close}>
      <form
        className="topic-form"
        onSubmit={(e) => {
          e.preventDefault()
          const fields = new FormData(e.currentTarget)
          const value = (key: string) => String(fields.get(key) ?? '').trim()
          void run({
            type: 'create',
            topic: {
              title: value('title'),
              angle: value('angle'),
              feature: value('feature') || null,
              date: value('date'),
              platforms,
            },
          })
        }}
      >
        <label>
          主题标题
          <input name="title" autoFocus required pattern=".*\S.*" maxLength={240} />
        </label>
        <label>
          切入角度
          <textarea name="angle" rows={3} maxLength={1200} />
        </label>
        <label>
          关联核心功能
          <select name="feature" defaultValue={filter}>
            <option value="">不关联</option>
            {data.features.map((f) => (
              <option key={f.name} value={f.name}>
                {f.name} · {topicAssetLabel(f)}
              </option>
            ))}
          </select>
        </label>
        <label>
          计划日期
          <input
            type="date"
            name="date"
            required
            defaultValue={nextTopicDate(data.today, data.scheduled)}
          />
        </label>
        <Platforms value={platforms} change={setPlatforms} />
        <small>加入排期仅用于提醒，不授予自动公开发布权限。</small>
        {error && <div role="alert">{error}</div>}
        <div className="topic-actions">
          <button type="button" onClick={close}>
            取消
          </button>
          <button type="submit" className="topic-primary" disabled={!!busy}>
            加入排期
          </button>
        </div>
      </form>
    </TopicDialog>
  )
}

export function TopicEditor({
  topic,
  state,
  close,
}: {
  topic: ScheduledTopic
  state: TopicState
  close?: () => void
}) {
  const { run, data, busy, error } = state
  const [removing, setRemoving] = useState(false)
  const { id, date, platforms, feature } = topic
  const linked = data.features.find((f) => f.name === feature)
  const update = (values: Partial<Pick<ScheduledTopic, 'date' | 'platforms'>>) =>
    run({ type: 'edit', id, date, platforms, ...values })
  return (
    <aside className="topic-form">
      <h3>{topic.title}</h3>
      {topic.angle && <p>{topic.angle}</p>}
      {feature && (
        <small>
          {feature} · {topicAssetLabel(linked)}
        </small>
      )}
      <label>
        计划日期（仅节奏提醒）
        <input
          type="date"
          aria-label="计划日期"
          value={date}
          disabled={!!busy}
          onChange={(e) => e.target.value && void update({ date: e.target.value })}
        />
      </label>
      <div className="topic-actions">
        {['今天', '明天', '后天'].map((label, i) => (
          <button
            key={label}
            disabled={!!busy}
            onClick={() => update({ date: shiftTopicDay(data.today, i) })}
          >
            {label}
          </button>
        ))}
      </div>
      <Platforms
        value={platforms}
        disabled={!!busy}
        change={(values) => void update({ platforms: values })}
      />
      {close && error && <div role="alert">{error}</div>}
      <button
        className="topic-primary"
        disabled={!platforms.length || !!busy}
        onClick={async () => {
          if (await run({ type: 'handoff', id })) close?.()
        }}
      >
        去写各平台文案 →
      </button>
      {removing ? (
        <div className="topic-actions">
          <button onClick={() => setRemoving(false)}>取消</button>
          <button
            disabled={!!busy}
            onClick={async () => {
              if (await run({ type: 'remove', id })) close?.()
            }}
          >
            确认移出
          </button>
        </div>
      ) : (
        <button disabled={!!busy} onClick={() => setRemoving(true)}>
          移出排期池
        </button>
      )}
    </aside>
  )
}
