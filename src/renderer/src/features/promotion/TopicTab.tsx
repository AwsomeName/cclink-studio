import { usePromotionAgent } from './use-promotion-agent'
import { promotionKey } from './promotion-store'
import type { ProjectRef } from '@shared/workspace-ref'
import { weekdayOf } from '../workspace-open/diary-calendar-store'
import { useProjectNavigationScope } from '../workspace-open/use-project-navigation-scope'
import { TopicCalendar, TopicStatus } from './TopicCalendar'
import { CreateTopic, TopicEditor } from './TopicEditor'
import { topicAssetLabel, topicViews, useTopicPlan, type TopicState } from './topic-store'
import './topics.css'

export function TopicTab({ tabId }: { tabId: string }) {
  const { projectRef } = useProjectNavigationScope()
  return projectRef ? (
    <Plan tabId={tabId} key={promotionKey(projectRef)} workspace={projectRef} />
  ) : null
}

function Plan({ workspace, tabId }: { workspace: ProjectRef; tabId: string }) {
  const state = useTopicPlan(workspace)
  const { data, view, filter, busy, error, run, change, message, creating, source, feature } = state
  const items = [...state.scheduled].sort((a, b) => a.date.localeCompare(b.date))
  const current =
    items.find((t) => t.id === state.selected) ?? (view === 'scheduled' ? items[0] : undefined)
  usePromotionAgent(workspace, tabId, 'topics', () => ({
    视图: topicViews[view],
    功能筛选: filter || '全部',
    选题: creating
      ? '新建中'
      : current
        ? [current.title, current.date, current.platforms.join(' / '), current.status].join(' · ')
        : data
          ? '未选择'
          : '尚未读取',
  }))
  const missing = !!filter && !feature
  return (
    <main className="topic-page" aria-label="选题与排期">
      <nav aria-label="选题与排期视图">
        {Object.entries(topicViews).map(([key, label]) => (
          <button
            key={key}
            aria-pressed={key === view}
            onClick={() => change({ view: key as keyof typeof topicViews })}
          >
            {label}
          </button>
        ))}
        <small className="topic-warning">排期只做节奏提醒，不授予自动公开发布权限。</small>
      </nav>
      <div className="topic-body">
        <header className="topic-row">
          <h1>{topicViews[view]}</h1>
          {filter && <button onClick={() => change({ filter: '' })}>{filter} ×</button>}
          {view === 'daily' ? (
            <button
              disabled={!!busy || !data || missing}
              className="topic-primary"
              onClick={() =>
                run(filter ? { type: 'generate', feature: filter } : { type: 'generate' })
              }
            >
              {busy === 'generate'
                ? '正在生成…'
                : filter
                  ? '基于此功能生成选题'
                  : '立即生成今日题目'}
            </button>
          ) : (
            <button
              className="topic-primary"
              disabled={!data || missing}
              onClick={() => change({ creating: true })}
            >
              ＋ 手动新建主题
            </button>
          )}
        </header>
        {source && (
          <section className="topic-notice topic-source" aria-label="选题来源">
            <div className="topic-row">
              <div>
                <strong>来自素材库 · {source.relativePath}</strong>
                {data &&
                  (feature ? (
                    <p>
                      {feature.metadataError ? (
                        '过期状态未知，已跳过该功能的全部素材。'
                      ) : (
                        <>
                          {topicAssetLabel(feature)} · 效果图 {feature.available.image} · 动图{' '}
                          {feature.available.gif} · 视频 {feature.available.video}
                          {feature.outdatedCount > 0 &&
                            ` · 已跳过 ${feature.outdatedCount} 份过期素材`}
                        </>
                      )}
                    </p>
                  ) : (
                    <p>功能目录已移动或不可读，请刷新或清除筛选。</p>
                  ))}
              </div>
              {view === 'daily' && (
                <button disabled={!feature || !!busy} onClick={() => change({ creating: true })}>
                  基于此功能新建主题
                </button>
              )}
            </div>
          </section>
        )}
        {error && (
          <div role="alert">
            {error} <button onClick={() => run({ type: 'read' })}>重试</button>
          </div>
        )}
        {message && <div role="status">{message}</div>}
        {data ? (
          <Views state={{ ...state, data }} items={items} current={current} />
        ) : (
          !error && '正在读取本项目排期…'
        )}
        {data && creating && <CreateTopic state={{ ...state, data }} />}
      </div>
    </main>
  )
}

function Views({
  state,
  items,
  current,
}: {
  state: TopicState
  items: TopicState['scheduled']
  current?: TopicState['scheduled'][number]
}) {
  const { data, filter, view, change, run, busy, candidates } = state
  if (view === 'calendar') return <TopicCalendar state={state} items={items} />
  if (view === 'scheduled')
    return (
      <>
        <div className="topic-row">
          <span>{items.length} 条主题 · 选择主题可调整日期和目标平台，修改自动保存。</span>
          <button
            disabled={!current}
            onClick={() => change({ view: 'calendar', selected: current?.id })}
          >
            在日历中查看
          </button>
        </div>
        {current ? (
          <div className="topic-columns">
            <div className="topic-list">
              {items.map((item) => (
                <button
                  key={item.id}
                  className="topic-item"
                  aria-pressed={item.id === current.id}
                  onClick={() => change({ selected: item.id })}
                >
                  <div className="topic-row">
                    <span>
                      {item.date} {weekdayOf(item.date)}
                    </span>
                    <TopicStatus topic={item} today={data.today} />
                  </div>
                  <strong>{item.title}</strong>
                  <small>
                    {item.feature && item.feature + ' · '}
                    {item.platforms.join(' / ') || '待选平台'}
                  </small>
                </button>
              ))}
            </div>
            <TopicEditor key={current.id} topic={current} state={state} />
          </div>
        ) : (
          <div className="topic-empty">
            <p>{filter ? '该功能暂无已排期主题' : '还没有已排期主题'}</p>
            <button onClick={() => change({ view: 'daily' })}>查看今日自动出题</button>
          </div>
        )}
      </>
    )
  return (
    <>
      <div className="topic-row">
        <span>
          {candidates.length} 条待处理 ·{' '}
          {data.enabled ? '每天 ' + data.time + ' 自动出题' : '自动出题已暂停'}
        </span>
        <button onClick={() => change({ view: 'scheduled' })}>查看已排期 ({items.length})</button>
      </div>
      <div className="topic-notice">
        <strong>本地规则生成 · 未调用模型</strong>　采纳只加入排期，不写正文、不发帖。
        {data.scheduleNotice && <p>{data.scheduleNotice}</p>}
        {data.assetNotice && <p>{data.assetNotice}</p>}
        {data.lastGeneratedDate && (
          <p>
            上次{data.lastSource === 'daily' ? '自动' : '手动'}生成 · {data.lastGeneratedDate} ·{' '}
            {data.summary}
          </p>
        )}
        {!!candidates.length && (
          <p>再次生成会替换{filter ? '该功能' : '全部'}未处理的推荐，已排期主题保留。</p>
        )}
      </div>
      {!candidates.length && (
        <div className="topic-empty">
          {filter
            ? '该功能下暂无待处理推荐。'
            : data.lastGeneratedDate === data.today
              ? '今日暂无待处理推荐，可重新生成或手动新建。'
              : '今天还没有生成题目。'}
          {!state.source && (
            <div>
              <button
                disabled={!!filter && !state.feature}
                onClick={() => change({ creating: true })}
              >
                ＋ 手动新建主题
              </button>
            </div>
          )}
        </div>
      )}
      {candidates.map((item) => (
        <article key={item.id} className="topic-card">
          <div className="topic-row">
            <h3>{item.title}</h3>
            <div className="topic-actions">
              <button disabled={!!busy} onClick={() => run({ type: 'skip', id: item.id })}>
                跳过
              </button>
              <button
                className="topic-primary"
                disabled={!!busy}
                onClick={() => run({ type: 'adopt', id: item.id })}
              >
                采纳并排期
              </button>
            </div>
          </div>
          <p>
            <strong>切入角度　</strong>
            {item.angle}
          </p>
          <p>
            <strong>推荐理由　</strong>
            {item.reason}
          </p>
          <div className="topic-row">
            {item.feature ? (
              <button title="只显示此功能的选题" onClick={() => change({ filter: item.feature! })}>
                {item.feature} ·{' '}
                {topicAssetLabel(data.features.find((f) => f.name === item.feature))}
              </button>
            ) : (
              <span>项目概览</span>
            )}
            <div className="topic-actions">
              建议平台
              {item.platforms.map((p) => (
                <span key={p} className="topic-chip">
                  {p}
                </span>
              ))}
            </div>
          </div>
        </article>
      ))}
    </>
  )
}
