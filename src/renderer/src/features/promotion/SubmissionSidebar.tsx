import { useEffect, useRef, useState } from 'react'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import type { Manuscript, ManuscriptPlatform } from '@shared/article-publishing/submission'
import { IconHistory, IconPlus } from '../../components/common/Icons'
import { useTabStore } from '../../stores/tab-store'
import { articlePublishingPlatformLabel } from '../article-publishing/launch-article-publishing'
import { createArticleMarkdownOpenDialogOptions } from '../article-publishing/article-publishing-tab'
import { STATUS_LABELS } from '../article-publishing/ArticlePublishingSidebar'
import {
  isTerminal,
  needsAttention,
  usePublishingHistory,
} from '../article-publishing/publishing-history'
import { matchingRow, openRecords, openSubmission, readManuscript } from './submission-navigation'
import { useWriting } from './writing-store'
import { ManuscriptFiles } from './ManuscriptFiles'
import './submissions.css'

const platforms: Record<ManuscriptPlatform, [string, string]> = {
  zhihu: ['知', '#1769e9'],
  xiaohongshu: ['红', '#e03448'],
  juejin: ['掘', '#1179ec'],
  csdn: ['C', '#cc4826'],
  bilibili: ['B', '#de5181'],
  weibo: ['微', '#c03423'],
  toutiao: ['头', '#db3b3b'],
  jike: ['即', '#946113'],
  wechat: ['公', '#079756'],
}

export function SubmissionSidebar({
  workspaceRef,
  onNewPublishing,
}: {
  workspaceRef: LocalWorkspaceRef
  onNewPublishing: () => void
}) {
  const { tasks, error, retry } = usePublishingHistory()
  const active = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  const { handoff } = useWriting(workspaceRef)
  const activeRef = active?.articlePublishing?.submission
  const [platform, setPlatform] = useState<ManuscriptPlatform>(
    () => activeRef?.platform ?? handoff?.platformId ?? tasks?.[0]?.adapterId ?? 'zhihu',
  )
  const [history, setHistory] = useState<boolean>()
  const [selection, setSelection] = useState<Manuscript>()
  const [problem, setProblem] = useState('')
  const [loading, setLoading] = useState(false)
  const request = useRef(0)
  const rows = tasks?.filter((row) => row.adapterId === platform) ?? []
  const queue = rows.filter((row) => !isTerminal(row))
  const records = rows.filter(isTerminal)
  const archived = history ?? (!queue.length && !!records.length)
  const target = selection && matchingRow(rows, selection.ref)
  const pickedPath = useRef<string>(undefined)
  const lastHandoff = useRef(handoff)
  useEffect(() => {
    const changed = lastHandoff.current !== handoff
    lastHandoff.current = handoff
    if (handoff && (changed || (!activeRef && !pickedPath.current))) {
      pickedPath.current = workspaceRef.path.replace(/[\\/]+$/, '') + '/' + handoff.folderPath
      setPlatform(handoff.platformId)
    } else if (activeRef) {
      pickedPath.current = activeRef.path
      setPlatform(activeRef.platform)
    }
    setHistory(undefined)
  }, [activeRef, handoff, workspaceRef.path])
  useEffect(() => {
    const ticket = ++request.current
    setProblem('')
    setSelection(undefined)
    setLoading(false)
    const chosen = pickedPath.current
    if (chosen) void load(chosen, ticket)
    return () => {
      request.current++
    }
  }, [platform, activeRef, handoff, workspaceRef.path])
  async function load(path: string, ticket: number) {
    setLoading(true)
    try {
      const result = await readManuscript(workspaceRef, path, platform)
      if (ticket === request.current) {
        setSelection(result)
        pickedPath.current = result.ref.path
      }
    } catch (err) {
      if (ticket === request.current) {
        setSelection(undefined)
        setProblem(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (ticket === request.current) setLoading(false)
    }
  }
  async function choose(folder: boolean) {
    const ticket = ++request.current
    setLoading(true)
    setProblem('')
    try {
      const result = await window.cclinkStudio.dialog.showOpenDialog(
        folder
          ? { selectDirectory: true, title: '选择稿件文件夹', defaultPath: workspaceRef.path }
          : createArticleMarkdownOpenDialogOptions(workspaceRef),
      )
      if (ticket === request.current && !result.canceled && result.filePaths[0])
        await load(result.filePaths[0], ticket)
    } catch (err) {
      if (ticket === request.current) setProblem(String(err))
    } finally {
      if (ticket === request.current) setLoading(false)
    }
  }
  return (
    <div className="submission-sidebar">
      <nav className="submission-platforms" aria-label="切换投稿平台">
        {(Object.keys(platforms) as ManuscriptPlatform[]).map((id) => {
          const [glyph, color] = platforms[id]
          const title = articlePublishingPlatformLabel(id)
          const pending = tasks?.filter((row) => row.adapterId === id && needsAttention(row)) ?? []
          return (
            <button
              type="button"
              key={id}
              title={title + (pending.length ? ' · 待处理 ' + pending.length : '')}
              aria-label={title}
              aria-pressed={platform === id}
              onClick={() => {
                setPlatform(id)
                setHistory(undefined)
              }}
            >
              <span aria-hidden style={{ background: color }}>
                {glyph}
              </span>
              {!!pending.length && (
                <i
                  role="status"
                  className={
                    pending.some((row) => ['failed', 'result-unknown'].includes(row.status))
                      ? 'danger'
                      : ''
                  }
                  aria-label={pending.length + ' 项待处理'}
                />
              )}
            </button>
          )
        })}
        <button
          type="button"
          title="全部投稿记录"
          aria-label="全部投稿记录"
          onClick={() => openRecords(workspaceRef)}
        >
          <IconHistory size={16} />
        </button>
      </nav>
      <section className="submission-pick">
        <header>
          <strong>选择本次投递稿件</strong>
          <button
            type="button"
            title="新建文章发布"
            aria-label="新建文章发布"
            onClick={onNewPublishing}
          >
            <IconPlus size={13} />
          </button>
        </header>
        <div className="submission-choices">
          <button type="button" disabled={loading} onClick={() => void choose(true)}>
            选择文件夹
          </button>
          <button type="button" disabled={loading} onClick={() => void choose(false)}>
            Markdown
          </button>
        </div>
        {problem && (
          <div role="alert" className="article-publishing-error">
            {problem}
          </div>
        )}
        {loading && <small>正在核对稿件…</small>}
        {selection && (
          <>
            <ManuscriptFiles manuscript={selection} />
            <button
              type="button"
              className="submission-open"
              disabled={loading || !tasks || selection.ref.platform !== platform}
              onClick={() => openSubmission(workspaceRef, target ?? selection.ref)}
            >
              {target ? '打开' : '打开 / 新建'}
              {articlePublishingPlatformLabel(platform)}专属投稿 Tab
            </button>
          </>
        )}
      </section>
      <header>
        <strong>{articlePublishingPlatformLabel(platform)}</strong>
        <small>
          {platform === 'wechat'
            ? '手动投稿'
            : platform === 'xiaohongshu'
              ? 'Android 真机'
              : '本平台队列'}
        </small>
      </header>
      <div className="submission-segments">
        <button type="button" aria-pressed={!archived} onClick={() => setHistory(false)}>
          进行中 ({queue.length})
        </button>
        <button type="button" aria-pressed={archived} onClick={() => setHistory(true)}>
          投稿记录 ({records.length})
        </button>
      </div>
      {error ? (
        <div className="article-publishing-error" role="alert">
          {error}
          <button type="button" onClick={retry}>
            重试
          </button>
        </div>
      ) : !tasks ? (
        <p>正在读取投稿…</p>
      ) : (
        <div className="article-publishing-history-list">
          {(archived ? records : queue).length === 0 && (
            <p>本平台暂无{archived ? '投稿记录' : '进行中投稿'}</p>
          )}
          {(archived ? records : queue).map((row) => (
            <button
              type="button"
              className="article-publishing-history-row"
              key={row.id}
              aria-current={active?.articlePublishing?.affairId === row.id}
              title={row.submission?.path ?? row.markdownPath}
              onClick={() => openSubmission(workspaceRef, row)}
            >
              <span className="article-publishing-history-title">{row.title}</span>
              <span className={'article-publishing-status ' + row.status}>
                {STATUS_LABELS[row.status]}
              </span>
              <small>
                {row.phone ?? row.submission?.path.split(/[\\/]/u).at(-1)} ·{' '}
                {new Date(row.updatedAt).toLocaleString()}
              </small>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
