import { usePromotionAgent } from './use-promotion-agent'
import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import { useLayoutEffect, useRef, useState } from 'react'
import type { ProjectRef } from '@shared/workspace-ref'
import {
  bodyFramework,
  manuscriptPath,
  newNode,
  outlineMarkdown,
  parseOutline,
  platforms,
  writingFiles,
  type Outline,
  type WritingMode,
  type WritingPacket,
  type WritingTabRef,
  type WritingTopic,
} from '@shared/promotion-writing'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useProjectNavigationScope } from '../workspace-open/use-project-navigation-scope'
import { PlatformBadge, origin } from './WritingSidebar'
import { useWritingAgent } from './writing-agent'
import { useWritingPlan } from './topic-store'
import { editWriting, topicProgress, useWriting } from './writing-store'
import './writing.css'

function WritingOverviewAgent({ workspace, tabId }: { workspace: ProjectRef; tabId: string }) {
  usePromotionAgent(workspace, tabId, 'drafts')
  return null
}
export function WritingPage({ tabId }: { tabId: string }) {
  const { projectRef } = useProjectNavigationScope()
  const tab = useTabStore((s) =>
    s.activeTabId === tabId ? s.tabs.find((t) => t.id === tabId) : undefined,
  )
  if (
    !projectRef ||
    !tab?.workspaceRef ||
    !sameWorkspaceIdentity(tab.workspaceRef, projectRef) ||
    tab.promotionStage !== 'drafts'
  )
    return null
  return <Page key={tab.id} tab={tab} workspaceRef={projectRef} />
}
function Page({ tab, workspaceRef: ref }: { tab: Tab; workspaceRef: ProjectRef }) {
  const { index, refresh, error, path, packet, choose, topicId } = useWriting(ref)
  const { scheduled } = useWritingPlan(ref)
  const committing = useWorkspaceStore((s) => s.committing)
  const w = tab.writing
  const topic = index?.topics.find((t) => t.id === w?.topicId)
  const verifiedPacket =
    w &&
    topic &&
    path === manuscriptPath(w) &&
    index?.drafts.some((d) => manuscriptPath(d) === path && d.topicId === w.topicId)
      ? packet
      : undefined
  const agentError = useWritingAgent(
    ref,
    tab.id,
    w,
    topic?.title ?? '',
    verifiedPacket?.conversationId,
  )
  const initial = useRef(w)
  useLayoutEffect(() => {
    if (committing) return
    void refresh(initial.current)
  }, [refresh, committing])
  if (committing) return null
  if (!w)
    return (
      <main className="pw pw-overview">
        <WritingOverviewAgent workspace={ref} tabId={tab.id} />
        <div className="pw-row">
          <h1>全部主题</h1>
          <button onClick={() => void refresh()}>刷新</button>
        </div>
        {error && <div role="alert">{error}</div>}
        {!index?.topics.length && <p>可在左栏创建临时主题，或从项目排期中选择。</p>}
        <div className="pw-grid">
          {index?.topics.map((topic) => {
            const drafts = index.drafts.filter((d) => d.topicId === topic.id)
            const progress = topicProgress(drafts, scheduled.get(topic.id)?.platforms)
            return (
              <button
                key={topic.id}
                aria-pressed={topicId === topic.id}
                onClick={() => choose(topic.id)}
              >
                <div className="pw-row">
                  <strong>{origin(topic)}</strong>
                  <small>{progress.status}</small>
                </div>
                <h2>{topic.title}</h2>
                <small>{topic.featureFolder ?? '未关联功能'}</small>
                <div className="pw-row">
                  {drafts.map((d) => (
                    <PlatformBadge key={manuscriptPath(d)} id={d.platformId} />
                  ))}
                  {drafts.length
                    ? progress.done + '/' + progress.total + ' 定稿'
                    : '从左栏新增平台'}
                </div>
              </button>
            )
          })}
        </div>
      </main>
    )
  if (!topic || !verifiedPacket) {
    return (
      <div className="pw pw-overview">
        <p>{error || '正在读取稿件…'}</p>
        <button onClick={() => void refresh(w)}>重新读取</button>
        {[w.outline, w.body].map(
          (edit, i) =>
            edit && (
              <textarea key={i} aria-label="保留的未保存内容" readOnly value={edit.content} />
            ),
        )}
      </div>
    )
  }
  return (
    <Editor
      workspaceRef={ref}
      tab={tab}
      writing={w}
      packet={verifiedPacket}
      topic={topic}
      agentError={agentError}
    />
  )
}

function Editor({
  workspaceRef: ref,
  tab,
  writing: w,
  agentError,
  packet,
  topic,
}: {
  workspaceRef: ProjectRef
  tab: Tab
  writing: WritingTabRef
  agentError: string
  packet: WritingPacket
  topic: WritingTopic
}) {
  const { busy, error, save, refresh, point, node, caret, index } = useWriting(ref)
  const area = useRef<HTMLTextAreaElement>(null)
  const [confirmedBody, setConfirmedBody] = useState<string>()
  const platform = platforms[w.platformId]
  const body = w.body?.content ?? packet.body.content
  const source = w.outline?.content ?? packet.outline.content
  const outline = parseOutline(source)
  const inOutline = w.mode === 'outline'
  const edit = (mode: WritingMode, value: string) => editWriting(tab.id, mode, value, packet[mode])
  const switchMode = (mode: WritingMode) => {
    setConfirmedBody(undefined)
    useTabStore.getState().updateWriting(tab.id, (current) => ({ ...current, mode }))
  }
  const generate = () => {
    if (!outline) return
    edit('body', bodyFramework(outline))
    switchMode('body')
    if (ref.kind === 'remote') {
      const updated = useTabStore.getState().getActiveTab()
      if (updated?.id === tab.id) void save(updated)
    }
  }
  const final = index?.drafts.find((d) => manuscriptPath(d) === manuscriptPath(w))?.final
  useLayoutEffect(() => {
    if (!busy && caret !== undefined && area.current && document.activeElement !== area.current)
      area.current.setSelectionRange(caret, caret)
  }, [caret, busy])
  return (
    <main className="pw pw-page">
      <header>
        <div className="pw-row">
          <PlatformBadge id={w.platformId} />
          <strong>
            {platform.name} · {topic.title}
          </strong>
          <small>
            {tab.dirty ? '未保存' : final ? '已定稿' : '已保存'} ·{' '}
            {inOutline ? (outline?.nodes.length ?? 0) + ' 节' : body.length + ' 字'}
          </small>
          <button disabled={busy} title="刷新稿件并核对外部修改" onClick={() => void refresh(w)}>
            刷新
          </button>
          <button disabled={busy || !tab.dirty} onClick={() => void save(tab)}>
            保存
          </button>
        </div>
        <div className="pw-row">
          <div className="pw-modes" role="group" aria-label="写稿模式切换">
            <button disabled={busy} aria-pressed={inOutline} onClick={() => switchMode('outline')}>
              大纲模式
            </button>
            <button disabled={busy} aria-pressed={!inOutline} onClick={() => switchMode('body')}>
              正文模式
            </button>
          </div>
          <button
            className="pw-primary"
            disabled={busy || !body.trim()}
            title={!body.trim() ? '请先填写正文' : undefined}
            onClick={() => void save(tab, true)}
          >
            定稿并送入【{platform.name}】投稿管理 →
          </button>
        </div>
        {(error || agentError) && <div role="alert">{error || agentError}</div>}
        {(['outline', 'body'] as const).map((mode) => {
          const draft = w[mode]
          if (!draft || draft.hash === packet[mode].hash || draft.content === packet[mode].content)
            return null
          return (
            <details key={mode} className="pw-conflict">
              <summary>{writingFiles[mode]} 已在外部修改，草稿已保留 · 核对磁盘版本</summary>
              <textarea readOnly aria-label="磁盘版本" value={packet[mode].content} />
              <button disabled={busy} onClick={() => edit(mode, packet[mode].content)}>
                放弃本地修改，采用磁盘版本
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  useTabStore.getState().updateWriting(tab.id, (current) => ({
                    ...current,
                    [mode]: { ...draft, hash: packet[mode].hash },
                  }))
                }
              >
                已核对，保留草稿待保存
              </button>
            </details>
          )
        })}
      </header>
      <div className="pw-scroll">
        {ref.kind === 'remote' && (
          <p>远程正文只读，请在右侧远程会话中写稿或改稿。大纲保存和正文框架同步也由该会话执行。</p>
        )}
        <fieldset disabled={busy} className="pw-sheet" data-writing-tab-id={tab.id}>
          <small>{platform.style}</small>
          {inOutline ? (
            outline ? (
              <OutlineEditor
                outline={outline}
                node={node}
                select={(i) => point(i)}
                change={(next) => edit('outline', outlineMarkdown(next))}
              />
            ) : (
              <>
                <div role="alert">大纲格式无法识别，已保留原始 Markdown。</div>
                <textarea
                  className="pw-body"
                  aria-label="大纲 Markdown"
                  value={source}
                  onChange={(e) => edit('outline', e.target.value)}
                />
              </>
            )
          ) : (
            <textarea
              className="pw-body"
              ref={area}
              aria-label="正文 Markdown"
              readOnly={ref.kind === 'remote'}
              placeholder={'专注写' + platform.name + '正文，可从左栏插入素材…'}
              value={body}
              onSelect={(e) => point(node, e.currentTarget.selectionEnd)}
              onChange={(e) => {
                point(node, e.target.selectionEnd)
                edit('body', e.target.value)
              }}
            />
          )}
          {inOutline && outline && (
            <div className="pw-sync">
              {confirmedBody === body ? (
                <>
                  <span>
                    正文已有内容，替换将丢弃当前正文中的手写内容。
                    {ref.kind === 'remote'
                      ? '确认后将发送给远程会话写入。'
                      : '保存后才会写入文件。'}
                  </span>
                  <button onClick={() => setConfirmedBody(undefined)}>取消</button>
                  <button className="pw-primary" onClick={generate}>
                    替换正文框架
                  </button>
                </>
              ) : (
                <button
                  className="pw-primary"
                  onClick={() => (body.length ? setConfirmedBody(body) : generate())}
                >
                  按大纲{body.length ? '同步' : '生成'}正文框架并切至正文模式 →
                </button>
              )}
            </div>
          )}
          <footer>
            <div className="pw-row">
              <strong>稿件文件夹 · {packet.files.length} 个文件</strong>
              <small>{manuscriptPath(w)}/</small>
            </div>
            <div className="pw-row">
              {packet.files.map((name) => (
                <span
                  className="pw-chip"
                  data-kind={
                    name === writingFiles.outline
                      ? 'outline'
                      : name === writingFiles.body
                        ? 'body'
                        : 'media'
                  }
                  key={name}
                  title={name === writingFiles.outline ? '仅用于写作规划' : name}
                >
                  {name}
                </span>
              ))}
            </div>
          </footer>
        </fieldset>
      </div>
    </main>
  )
}
function OutlineEditor({
  outline,
  node,
  select,
  change,
}: {
  outline: Outline
  node: number
  select: (i: number) => void
  change: (value: Outline) => void
}) {
  const { nodes } = outline
  const update = (i: number, patch: Partial<Outline['nodes'][number]>) =>
    change({ ...outline, nodes: nodes.map((n, j) => (i === j ? { ...n, ...patch } : n)) })
  const move = (i: number, to: number) => {
    const next = nodes.slice()
    next.splice(to, 0, ...next.splice(i, 1))
    select(to)
    change({ ...outline, nodes: next })
  }
  return (
    <>
      <input
        className="pw-title"
        aria-label="主标题"
        placeholder="输入主标题"
        value={outline.title}
        onChange={(e) => change({ ...outline, title: e.target.value })}
      />
      <div className="pw-brief">
        <label>
          目标读者
          <input
            value={outline.audience}
            onChange={(e) => change({ ...outline, audience: e.target.value })}
          />
        </label>
        <label>
          核心切入角度
          <input
            value={outline.angle}
            onChange={(e) => change({ ...outline, angle: e.target.value })}
          />
        </label>
      </div>
      <div className="pw-row">
        <strong>结构大纲 · 大纲.md</strong>
        <button
          onClick={() => {
            select(nodes.length)
            change({ ...outline, nodes: [...nodes, newNode()] })
          }}
        >
          + 添加大纲节点
        </button>
      </div>
      {nodes.map((n, i) => (
        <section
          className="pw-node"
          key={i}
          data-selected={i === node}
          onMouseDown={() => select(i)}
          onFocus={() => select(i)}
        >
          <div className="pw-row">
            <b>{i + 1}</b>
            <input
              aria-label={'小标题 ' + (i + 1)}
              placeholder="章节 / 图卡 / 分镜标题"
              value={n.heading}
              onChange={(e) => update(i, { heading: e.target.value })}
            />
          </div>
          <textarea
            aria-label={'要点 ' + (i + 1)}
            placeholder="本节核心论点、真实依据或口播要点…"
            value={n.points}
            onChange={(e) => update(i, { points: e.target.value })}
          />
          <div className="pw-row">
            {!n.assets.length ? (
              <small>{node === i ? '可从素材箱插入到本节' : '未配素材'}</small>
            ) : (
              n.assets.map((a, j) => (
                <button
                  key={a + j}
                  title="解除关联，保留文件"
                  onClick={() => update(i, { assets: n.assets.filter((_, k) => k !== j) })}
                >
                  {a} ×
                </button>
              ))
            )}
            <div className="pw-controls">
              <button title="上移" disabled={!i} onClick={() => move(i, i - 1)}>
                ↑
              </button>
              <button title="下移" disabled={i === nodes.length - 1} onClick={() => move(i, i + 1)}>
                ↓
              </button>
              <button
                title="删除节点"
                onClick={() => {
                  select(Math.max(0, i - 1))
                  change({ ...outline, nodes: nodes.filter((_, j) => j !== i) })
                }}
              >
                ×
              </button>
            </div>
          </div>
        </section>
      ))}
    </>
  )
}
