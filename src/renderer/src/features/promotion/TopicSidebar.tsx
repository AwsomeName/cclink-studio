import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import { platforms, platformIds, scheduledWritingId } from '@shared/promotion-writing'
import { useWriting } from './writing-store'
import { useUIStore } from '../../stores/ui-store'
import { topicViews, useTopicPlan } from './topic-store'
import './topics.css'

export function TopicSidebar({ workspace }: { workspace: LocalWorkspaceRef }) {
  const { data, view, filter, open, run, busy, error, source, feature, candidates, scheduled } =
    useTopicPlan(workspace)
  const counts = new Map(data?.features.map((f) => [f.name, f.metadataError ? '待核对' : f.count]))
  const names = new Set(counts.keys())
  for (const t of [...(data?.scheduled ?? []), ...(data?.candidates ?? [])]) {
    if (t.feature) names.add(t.feature)
  }
  if (filter) names.add(filter)
  return (
    <div className="topic-side">
      <nav aria-label="选题视图">
        {Object.entries(topicViews).map(([key, label]) => (
          <button
            key={key}
            aria-pressed={view === key}
            onClick={() => open({ view: key as keyof typeof topicViews })}
          >
            {label}
            {data && key !== 'calendar' && (
              <span className="topic-count">
                {key === 'daily' ? candidates.length : scheduled.length}
              </span>
            )}
          </button>
        ))}
      </nav>
      <button
        className="topic-primary"
        disabled={!data || (!!filter && !feature)}
        onClick={() => open({ creating: true })}
      >
        {source ? '＋ 基于此功能新建主题' : '＋ 手动新建主题'}
      </button>
      {error && (
        <div role="alert">
          {error} <button onClick={() => run({ type: 'read' })}>重试</button>
        </div>
      )}
      {data && (
        <>
          <section>
            <div className="topic-row">
              <strong>每日自动出题</strong>
              <button
                role="switch"
                aria-checked={data.enabled}
                aria-label="每日自动出题开关"
                disabled={!!busy}
                onClick={() => run({ type: 'settings', enabled: !data.enabled, time: data.time })}
              />
            </div>
            <label className="topic-row">
              触发时间
              <input
                type="time"
                aria-label="触发时间"
                value={data.time}
                disabled={!!busy}
                onChange={(e) =>
                  e.target.value &&
                  void run({ type: 'settings', enabled: data.enabled, time: e.target.value })
                }
              />
            </label>
            <small>
              {data.scheduleNotice ??
                (data.enabled
                  ? 'Studio 运行期间按本机时间出题，当天已生成则跳过。'
                  : '已暂停，仍可手动生成。')}
            </small>
          </section>
          <section>
            <div className="topic-row">
              <strong>按核心功能筛选</strong>
              <button disabled={!!busy} onClick={() => run({ type: 'read' })}>
                刷新
              </button>
            </div>
            {source && <small>来自素材库 · {source.featureId}</small>}
            <nav aria-label="核心功能">
              <button aria-pressed={!filter} onClick={() => open({ filter: '' })}>
                全部功能
              </button>
              {[...names].map((name) => (
                <button
                  key={name}
                  aria-pressed={filter === name}
                  onClick={() => open({ filter: name })}
                >
                  {name}
                  <small>{counts.get(name) ?? '缺失'}</small>
                </button>
              ))}
            </nav>
            <small>{data.assetNotice ?? '数字为可用素材数，已跳过过期素材。'}</small>
          </section>
        </>
      )}
    </div>
  )
}

export function DraftTopicContext({ workspace }: { workspace: LocalWorkspaceRef }) {
  const { data, open } = useTopicPlan(workspace)
  const { topicId, index, create, busy } = useWriting(workspace)
  const topic = data?.scheduled.find((t) => scheduledWritingId(t.id) === topicId)
  if (!topic) return null
  return (
    <aside className="topic-context">
      <div className="topic-row">
        来自选题与排期
        <button
          onClick={() => {
            useUIStore.getState().setPromotionStage('topics')
            open({ view: 'scheduled', filter: '', selected: topic.id })
          }}
        >
          返回排期
        </button>
      </div>
      <strong>{topic.title}</strong>
      {topic.angle && <p>{topic.angle}</p>}
      <p>
        {topic.feature && topic.feature + ' · '}
        {topic.date}
      </p>
      <p>各平台独立文案 · {topic.platforms.join(' / ') || '待选平台'}</p>
      <div className="topic-actions">
        {platformIds
          .filter(
            (id) =>
              topic.platforms.some((name) => name === platforms[id].name) &&
              !index?.drafts.some((d) => d.topicId === topicId && d.platformId === id),
          )
          .map((platformId) => (
            <button
              key={platformId}
              disabled={busy || !index?.topics.some((t) => t.id === topicId)}
              onClick={() =>
                void create({ action: 'create', platformId, topicId: scheduledWritingId(topic.id) })
              }
            >
              新建{platforms[platformId].name}稿件
            </button>
          ))}
      </div>
    </aside>
  )
}
