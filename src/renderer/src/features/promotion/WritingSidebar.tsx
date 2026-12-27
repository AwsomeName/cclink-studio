import { useEffect, useState } from 'react'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import type { PromotionLibrary } from '@shared/promotion-assets'
import {
  manuscriptPath,
  platformIds,
  platforms,
  type PlatformId,
  type WritingIndex,
  type WritingTopic,
} from '@shared/promotion-writing'
import { useTabStore } from '../../stores/tab-store'
import {
  useWorkspaceStore,
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { IconRefresh } from '../../components/common/Icons'
import { AssetPreview, copyReference } from './AssetPreview'
import { filters } from './asset-library'
import {
  openManuscript,
  statusFilters,
  topicStatus,
  useWritingIndex,
  writingOverview,
} from './writing-store'
import './writing.css'

type Props = { workspaceRef: LocalWorkspaceRef }
export function PlatformBadge({ id }: { id: PlatformId }) {
  const p = platforms[id]
  return (
    <span className="pw-glyph" style={{ background: p.color }}>
      {p.glyph}
    </span>
  )
}

function TopicList({ index, choose }: { index: WritingIndex; choose: (id: string) => void }) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<string>('全部')
  const topics = index.topics.filter((topic) => {
    const status = topicStatus(index.drafts.filter((d) => d.topicId === topic.id))
    return (
      (filter === '全部' || status === filter) &&
      [topic.title, topic.featureFolder]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase())
    )
  })
  return (
    <div className="pw-picker">
      <input
        autoFocus
        aria-label="搜索主题"
        placeholder="搜索主题或关联功能…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="pw-row">
        {statusFilters.map((f) => (
          <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f}
          </button>
        ))}
      </div>
      {topics.map((t) => (
        <button className="pw-topic" key={t.id} onClick={() => choose(t.id)}>
          {t.title}
          <small>
            {origin(t)} · {topicStatus(index.drafts.filter((d) => d.topicId === t.id))}
          </small>
        </button>
      ))}
      {!topics.length && <small>没有匹配的主题</small>}
    </div>
  )
}
export function origin(topic: WritingTopic) {
  return topic.scheduled ? '排期' + (topic.date ? ' · ' + topic.date : '') : '临时主题'
}

export function WritingSidebar({ workspaceRef: ref }: Props) {
  const state = useWritingIndex(ref)
  const { index, choose, create, busy, refresh } = state
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  const writing = tab?.type === 'promotion' ? tab.writing : undefined
  const topic =
    index?.topics.find((t) => t.id === (writing?.topicId ?? state.topicId)) ??
    (!writing ? index?.topics[0] : undefined)
  const drafts = index?.drafts.filter((d) => d.topicId === topic?.id) ?? []
  const [panel, setPanel] = useState<'selector' | 'topic' | 'platform'>()
  const [name, setName] = useState('')
  const [feature, setFeature] = useState('')
  const [library, setLibrary] = useState<PromotionLibrary>()
  const committing = useWorkspaceStore((s) => s.committing)
  const [problem, setProblem] = useState('')
  const [revision, reload] = useState(0)
  const featureFolder = topic?.featureFolder
  const selected = library?.selected
  const matches =
    !featureFolder || selected?.folder.normalize('NFC') === featureFolder.normalize('NFC')
  useEffect(() => {
    setPanel(undefined)
  }, [tab?.id])
  // Use only S01's read command. Its selected feature and pending edits remain independent.
  useEffect(() => {
    if (committing) return
    let live = true
    const target = captureActiveWorkspaceTarget()
    const scan = async () => {
      try {
        const result = await window.cclinkStudio.fs.promotionAssets({
          workspacePath: ref.path,
          command: { action: 'scan', folder: featureFolder },
        })
        if (!live || !isWorkspaceTargetCurrent(target)) return
        if (!result.success) throw Error(result.error.message)
        setLibrary(result.library)
        setProblem(result.warnings.join('\n'))
      } catch (error) {
        if (live && isWorkspaceTargetCurrent(target)) setProblem(String(error))
      }
    }
    void scan()
    return () => {
      live = false
    }
  }, [ref, featureFolder, revision, committing])
  const toggle = (value: typeof panel) => setPanel(panel === value ? undefined : value)
  const canInsert = !!writing && state.path === manuscriptPath(writing) && !!state.packet && !busy
  return (
    <section
      className="pw pw-side"
      aria-label="主题写稿"
      onKeyDown={(e) => {
        if (e.key === 'Escape') setPanel(undefined)
      }}
    >
      <div className="pw-row">
        <strong>当前写稿主题</strong>
        <button onClick={() => writingOverview(ref)}>全部主题</button>
        <button onClick={() => toggle('topic')}>+ 临时主题</button>
        <button
          aria-label="刷新主题和素材"
          disabled={busy}
          onClick={() => {
            reload((r) => r + 1)
            void refresh(writing)
          }}
        >
          <IconRefresh size={13} />
        </button>
      </div>
      <button
        className="pw-topic pw-current"
        aria-label="选择主题"
        aria-expanded={panel === 'selector'}
        onClick={() => toggle('selector')}
      >
        <span>
          {topic?.title ?? '选择主题'} <span aria-hidden>⌄</span>
        </span>
        {topic && (
          <small>
            {origin(topic)} · {topicStatus(drafts)} · {drafts.filter((d) => d.final).length}/
            {drafts.length} 定稿
          </small>
        )}
      </button>
      {panel === 'selector' && index && (
        <TopicList
          index={index}
          choose={(id) => {
            choose(id)
            setPanel(undefined)
          }}
        />
      )}
      {panel === 'topic' && (
        <form
          className="pw-picker"
          onSubmit={async (e) => {
            e.preventDefault()
            if (
              name.trim() &&
              (await create({
                action: 'createTopic',
                title: name.trim(),
                featureFolder: feature || undefined,
              }))
            ) {
              setName('')
              setFeature('')
              setPanel(undefined)
            }
          }}
        >
          <input
            autoFocus
            maxLength={300}
            aria-label="临时主题标题"
            placeholder="输入临时主题标题"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <select
            aria-label="关联功能"
            value={feature}
            onChange={(e) => setFeature(e.target.value)}
          >
            <option value="">暂不关联功能</option>
            {library?.folders.map((f) => (
              <option key={f.name}>{f.name}</option>
            ))}
          </select>
          <div className="pw-row">
            <button className="pw-primary" disabled={busy || !name.trim()}>
              创建主题
            </button>
            <button type="button" onClick={() => setPanel(undefined)}>
              取消
            </button>
          </div>
        </form>
      )}
      {state.error && <div role="alert">{state.error}</div>}
      {state.warning && <small>{state.warning}</small>}
      <div className="pw-row">
        <strong>平台稿件 · {drafts.length}</strong>
        <button
          disabled={!topic || busy}
          aria-expanded={panel === 'platform'}
          onClick={() => toggle('platform')}
        >
          + 新增平台
        </button>
      </div>
      {panel === 'platform' && topic && (
        <div className="pw-picker">
          {platformIds.map((id) => (
            <button
              key={id}
              className="pw-draft"
              disabled={busy || drafts.some((d) => d.platformId === id)}
              onClick={async () => {
                if (await create({ action: 'create', platformId: id, topicId: topic.id }))
                  setPanel(undefined)
              }}
            >
              <PlatformBadge id={id} />
              <span>
                {platforms[id].name}
                <small>{platforms[id].style}</small>
              </span>
            </button>
          ))}
        </div>
      )}
      {!drafts.length && (
        <small>{topic ? '新增平台，开始写第一份大纲。' : '选择排期主题，或创建临时主题。'}</small>
      )}
      {drafts.map((d) => (
        <button
          className="pw-draft"
          key={manuscriptPath(d)}
          title={manuscriptPath(d)}
          aria-pressed={!!writing && manuscriptPath(d) === manuscriptPath(writing)}
          onClick={() => openManuscript(ref, d, topic!.title)}
        >
          <PlatformBadge id={d.platformId} />
          <span>
            {platforms[d.platformId].name}
            <small>{d.folder}/</small>
          </span>
          <small>{d.final ? '已定稿' : '写作中'}</small>
        </button>
      ))}
      <details open className="pw-box">
        <summary>功能素材箱 {featureFolder && ' · ' + featureFolder}</summary>
        {problem && <small role="alert">{problem}</small>}
        {!featureFolder ? (
          <small>当前主题未关联功能。</small>
        ) : !matches || !selected?.assets.length ? (
          <small>暂无关联素材</small>
        ) : (
          selected.assets.map((asset) => (
            <div className="pw-draft" key={asset.path}>
              <AssetPreview asset={asset} />
              <span title={asset.name}>
                {asset.name}
                <small>
                  {filters[asset.kind]}
                  {asset.outdated ? ' · 需重录' : ''}
                </small>
              </span>
              <button
                disabled={!canInsert}
                title={
                  canInsert
                    ? writing?.mode === 'body'
                      ? '插入到正文'
                      : '关联到所选大纲节点'
                    : '请打开平台稿件'
                }
                onClick={() => {
                  if (tab) void state.insert(tab, selected.folder, asset)
                }}
              >
                插入
              </button>
            </div>
          ))
        )}
      </details>
    </section>
  )
}

export function FinalManuscripts({ workspaceRef: ref }: Props) {
  const { index, handoff, send } = useWritingIndex(ref)
  const ready = index?.drafts.filter((d) => d.final) ?? []
  if (!ready.length) return null
  return (
    <section className="pw pw-side" aria-label="已定稿稿件">
      <strong>已定稿 · {ready.length}</strong>
      {ready.map((d) => {
        const folderPath = manuscriptPath(d)
        const platform = d.platformId
        return (
          <div
            key={folderPath}
            className="pw-ready"
            data-platform={platform}
            data-folder={folderPath}
            aria-current={handoff?.folderPath === folderPath}
          >
            <div className="pw-row">
              <PlatformBadge id={platform} />
              <strong>{platforms[platform].name}投稿管理</strong>
            </div>
            <small>{folderPath}/</small>
            <button onClick={() => void copyReference(folderPath)}>复制稿件路径</button>
            <button onClick={() => send(d)}>选用此稿件</button>
          </div>
        )
      })}
    </section>
  )
}
