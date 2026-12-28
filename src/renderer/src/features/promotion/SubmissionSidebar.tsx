import { RemoteFileTree } from '../cclink-remote/RemoteFileTree'
import { isManuscript } from '@shared/article-publishing/submission'
import { frozenSource } from './submission-navigation'
import { writingFiles } from '@shared/promotion-writing'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProjectRef } from '@shared/workspace-ref'
import type { Manuscript, ManuscriptPlatform } from '@shared/article-publishing/submission'
import {
  IconHistory,
  IconPlus,
  IconClipboard,
  IconFolder,
  IconFile,
} from '../../components/common/Icons'
import { useTabStore } from '../../stores/tab-store'
import { articlePublishingPlatformLabel } from '../article-publishing/launch-article-publishing'
import {
  createArticleMarkdownOpenDialogOptions,
  sameSubmission,
} from '../article-publishing/article-publishing-tab'
import { STATUS_LABELS } from '../article-publishing/ArticlePublishingSidebar'
import {
  isTerminal,
  needsAttention,
  recordStatuses,
  usePublishingHistory,
} from '../article-publishing/publishing-history'
import {
  matchingRow,
  openRecords,
  openSubmission,
  readManuscript,
  useRecordFilters,
} from './submission-navigation'
import { manuscriptPath, platforms as writingPlatforms } from '@shared/promotion-writing'
import { useWritingIndex } from './writing-store'
import { copyReference } from './AssetPreview'
import { ManuscriptFiles } from './ManuscriptFiles'
import './submissions.css'

const platforms = {
  ...writingPlatforms,
  weibo: { glyph: '微', color: '#c03423' },
  toutiao: { glyph: '头', color: '#db3b3b' },
} satisfies Record<ManuscriptPlatform, { glyph: string; color: string }>

export function SubmissionSidebar({
  workspaceRef,
  onNewPublishing,
}: {
  workspaceRef: ProjectRef
  onNewPublishing: () => void
}) {
  const remote = workspaceRef.kind === 'remote'
  const [picker, setPicker] = useState<boolean>()
  const { tasks, error, retry } = usePublishingHistory()
  const tabs = useTabStore((s) => s.tabs)
  const activeId = useTabStore((s) => s.activeTabId)
  const active = tabs.find((t) => t.id === activeId)
  const { handoff, index } = useWritingIndex(workspaceRef)
  const root = remote ? '' : workspaceRef.path.replace(/[\\/]+$/, '') + '/'
  const filters = useRecordFilters(workspaceRef)
  const recordsTab = active?.promotionStage === 'publish'
  const [overview, setOverview] = useState(recordsTab)
  const activeRef = active?.articlePublishing?.submission
  const legacyId =
    !activeRef && active?.articlePublishing?.fromPromotion
      ? active.articlePublishing.affairId
      : undefined
  const legacyPlatform = legacyId ? tasks?.find((row) => row.id === legacyId)?.adapterId : undefined
  const [platform, setPlatform] = useState<ManuscriptPlatform>(
    () =>
      activeRef?.platform ??
      legacyPlatform ??
      handoff?.platformId ??
      tasks?.[0]?.adapterId ??
      'zhihu',
  )
  const [history, setHistory] = useState<boolean>()
  const [loaded, setSelection] = useState<Manuscript>()
  // Render only a verified selection for this platform, including the frame before effects run.
  const selection = loaded?.ref.platform === platform ? loaded : undefined
  const [problem, setProblem] = useState('')
  const [loading, setLoading] = useState(false)
  const request = useRef(0)
  const rows = tasks?.filter((row) => row.adapterId === platform) ?? []
  const queue = rows.filter((row) => !isTerminal(row))
  const records = rows.filter(isTerminal)
  const localTabs = tabs.filter((t) => {
    const ref = t.articlePublishing?.submission
    return (
      !remote &&
      t.workspaceRef?.kind === 'local' &&
      t.workspaceRef.path === workspaceRef.path &&
      ref?.platform === platform &&
      !t.articlePublishing?.affairId &&
      !matchingRow(rows, ref)
    )
  })
  const count = queue.length
  const archived = history ?? (!count && !localTabs.length && !!records.length)
  const target = selection && matchingRow(rows, selection.ref)
  const ready = index?.drafts.filter((d) => d.platformId === platform && d.final) ?? []
  const frozen = remote && selection ? frozenSource(selection.ref.markdownPath) : undefined
  const updated =
    frozen &&
    rows.some((row) => {
      const previous = frozenSource(row.submission?.markdownPath ?? row.markdownPath ?? '')
      return previous?.source === frozen.source && previous.version !== frozen.version
    })
  const selectedDraft = ready.find((d) =>
    remote
      ? manuscriptPath(d) + '/' + writingFiles.body === frozen?.source
      : root + manuscriptPath(d) === selection?.ref.path,
  )
  const defaultPath = ready[0] && root + manuscriptPath(ready[0])
  // A platform switch must never reinterpret the previous platform's folder as a new target.
  const picked = useRef(new Map<ManuscriptPlatform, string>())
  const lastHandoff = useRef(handoff)
  useEffect(() => setOverview(recordsTab), [recordsTab])
  useEffect(() => {
    const changed = lastHandoff.current !== handoff
    lastHandoff.current = handoff
    if (handoff && (changed || (!activeRef && !legacyId && !picked.current.size))) {
      picked.current.set(handoff.platformId, root + handoff.folderPath)
      setPlatform(handoff.platformId)
      if (changed) setOverview(false)
    } else if (activeRef) {
      picked.current.set(activeRef.platform, activeRef.path)
      setPlatform(activeRef.platform)
    } else if (legacyPlatform) {
      setPlatform(legacyPlatform)
    }
    setHistory(undefined)
  }, [activeRef, handoff, root, legacyId, legacyPlatform])
  const load = useCallback(
    async (path: string, ticket: number) => {
      setLoading(true)
      setProblem('')
      try {
        const result = await readManuscript(workspaceRef, path, platform)
        if (ticket === request.current) {
          setSelection(result)
          picked.current.set(platform, remote ? path : result.ref.path)
        }
      } catch (err) {
        if (ticket === request.current) {
          setSelection(undefined)
          setProblem(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (ticket === request.current) setLoading(false)
      }
    },
    [workspaceRef, platform, remote],
  )
  useEffect(() => {
    setPicker(undefined)
    const ticket = ++request.current
    setProblem('')
    setSelection(undefined)
    setLoading(false)
    const chosen = picked.current.get(platform) ?? defaultPath
    if (chosen && !overview) void load(chosen, ticket)
    return () => {
      request.current++
    }
  }, [platform, activeRef, handoff, defaultPath, load, overview])
  async function choose(folder: boolean) {
    if (remote) {
      setPicker(folder)
      return
    }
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
          const { glyph, color } = platforms[id]
          const title = articlePublishingPlatformLabel(id)
          const pending = tasks?.filter((row) => row.adapterId === id && needsAttention(row)) ?? []
          return (
            <button
              type="button"
              key={id}
              title={title + (pending.length ? ' · 待处理 ' + pending.length : '')}
              aria-label={title}
              aria-pressed={!overview && platform === id}
              onClick={() => {
                setOverview(false)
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
          aria-pressed={overview}
          onClick={() => {
            setOverview(true)
            openRecords(workspaceRef)
          }}
        >
          <IconHistory size={16} />
        </button>
      </nav>
      {overview ? (
        <div className="submission-summary">
          <button
            type="button"
            aria-pressed={!filters.status && !filters.keyword && !filters.platform}
            onClick={() => filters.change({ status: '', platform: '', keyword: '' })}
          >
            <strong>全部投稿记录 · {tasks?.filter(isTerminal).length ?? '…'}</strong>
          </button>
          {tasks &&
            recordStatuses.map((status) => (
              <button
                key={status}
                type="button"
                aria-pressed={filters.status === status}
                onClick={() => filters.change({ status, platform: '', keyword: '' })}
              >
                <span>{STATUS_LABELS[status]}</span>
                {tasks.filter((row) => row.status === status).length}
              </button>
            ))}
        </div>
      ) : (
        <>
          <section className="submission-pick">
            <header>
              <strong>选择投递稿件（文件夹）</strong>
              <button
                type="button"
                title="新建文章发布"
                aria-label="新建文章发布"
                onClick={remote ? () => setPicker(false) : onNewPublishing}
              >
                <IconPlus size={13} />
              </button>
            </header>
            <div className="submission-inputs">
              {ready.length > 0 && (
                <div className="submission-ready">
                  <select
                    aria-label="选择本平台已定稿文件夹"
                    disabled={loading}
                    value={selectedDraft ? manuscriptPath(selectedDraft) : ''}
                    onChange={(e) => void load(root + e.target.value, ++request.current)}
                  >
                    {!selectedDraft && (
                      <option value="" disabled>
                        本平台已定稿 · {ready.length}
                      </option>
                    )}
                    {ready.map((d) => (
                      <option key={d.folder} value={manuscriptPath(d)}>
                        {d.folder}/
                      </option>
                    ))}
                  </select>
                  {selectedDraft && (
                    <button
                      type="button"
                      aria-label="复制稿件路径"
                      title="复制稿件路径"
                      onClick={() => void copyReference(manuscriptPath(selectedDraft))}
                    >
                      <IconClipboard size={13} />
                    </button>
                  )}
                </div>
              )}
              <div className="submission-choices">
                <button
                  type="button"
                  aria-label="选择文件夹"
                  title="选择文件夹"
                  disabled={loading}
                  onClick={() => void choose(true)}
                >
                  <IconFolder size={14} />
                  {!ready.length && '选择文件夹'}
                </button>
                <button
                  type="button"
                  aria-label="选择 Markdown"
                  title="选择 Markdown"
                  disabled={loading}
                  onClick={() => void choose(false)}
                >
                  <IconFile size={14} />
                  {!ready.length && 'Markdown'}
                </button>
              </div>
            </div>
            {remote && <small>投递将在本机快照项目中打开，使用本机 Agent 和平台账号。</small>}
            {workspaceRef.kind === 'remote' && picker !== undefined && (
              <>
                <button onClick={() => setPicker(undefined)}>取消选择</button>
                <RemoteFileTree
                  workspaceRef={workspaceRef}
                  filterFile={isManuscript}
                  pick={{
                    folder: picker,
                    choose: (path) => {
                      setPicker(undefined)
                      void load(path, ++request.current)
                    },
                  }}
                />
              </>
            )}
            {frozen && (
              <small>
                固定版本 {frozen.version.slice(0, 12)} · {frozen.source}
              </small>
            )}
            {updated && <p role="alert">远程稿件或图片已更新。已有投稿保留原快照。</p>}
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
                  {target ||
                  localTabs.some((t) =>
                    sameSubmission(t.articlePublishing!.submission!, selection.ref),
                  )
                    ? '打开'
                    : '新建'}
                  {articlePublishingPlatformLabel(platform)}专属投稿 Tab
                </button>
              </>
            )}
          </section>
          <div className="submission-segments">
            <button type="button" aria-pressed={!archived} onClick={() => setHistory(false)}>
              进行中 ({count}){localTabs.length > 0 && ' · 未提交 ' + localTabs.length}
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
              {!archived &&
                localTabs.map((tab) => (
                  <button
                    className="article-publishing-history-row"
                    key={tab.id}
                    type="button"
                    aria-current={activeId === tab.id}
                    title={tab.articlePublishing?.submission?.path}
                    onClick={() => openSubmission(workspaceRef, tab.articlePublishing!.submission!)}
                  >
                    <span className="article-publishing-history-title">{tab.title}</span>
                    <span className="article-publishing-status">未提交</span>
                  </button>
                ))}
              {(archived ? records.length : count + localTabs.length) === 0 && (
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
                    {(row.phone || row.submission) && (
                      <>{row.phone ?? row.submission?.path.split(/[\\/]/u).at(-1)} · </>
                    )}
                    {new Date(row.updatedAt).toLocaleString()}
                  </small>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
