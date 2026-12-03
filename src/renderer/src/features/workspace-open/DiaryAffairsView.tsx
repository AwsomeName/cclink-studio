import { useEffect, useMemo, useRef, useState } from 'react'
import { editorSessionState } from '../editor-save-target'
import { useEditorStore } from '../../stores/editor-store'
import { useDiaryCalendar } from './diary-calendar-store'
import { useDiaryNavigation } from './personal-diary-navigation'
import {
  AFFAIR_STALE_DAYS,
  affairKey,
  affairKeywords,
  daysBetween,
  diffText,
  findMentions,
  groupTodos,
  isStale,
  latestAddition,
  parseAffairsSection,
  plainText,
  summarizeAffairs,
  writeAffair,
  type AffairDiaryInput,
  type AffairVersion,
  type DiaryAffair,
  type DiffPart,
} from './diary-affairs'
import { JOURNAL_DONE_SECTION, journalDoneItems } from '@shared/project-journal'
import './diary-affairs.css'

/** Most recent diaries read, as for 财务 / 健康; older days stay in the diaries themselves. */
const AFFAIRS_DIARY_LIMIT = 120
/** Timeline nodes shown before 「展开更早的」. */
const TIMELINE_STEP = 12
/** The group tab last looked at; a UI preference only, the diary stays the source of truth. */
const GROUP_KEY = 'cclink.diaryAffairs.group'
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

const short = (date: string): string => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`
const dayLabel = (date: string): string =>
  `${short(date)} ${weekdays[new Date(date + 'T00:00:00Z').getUTCDay()]}`
/** Words that differ between My Space's diary and a project journal (docs/features/project-journal.md). */
export type AffairsMode = 'diary' | 'journal'
const WORDS = {
  diary: { doc: '日记', page: '事务', today: '今天的进展' },
  journal: { doc: '日志', page: '进度', today: '今天这一行' },
} as const
const docTag = (mode: AffairsMode, date: string): string =>
  `${WORDS[mode].doc} ${date.slice(5).replace('-', '')}`
const fileName = (path: string): string => path.split('/').pop() ?? path
const groupLabel = (group: string): string => group || '未分组'

type Filter = 'active' | 'week' | 'stale'

function Diff({ parts, added }: { parts: DiffPart[]; added?: boolean }): React.ReactElement {
  return (
    <>
      {parts.map((part, index) =>
        part.kind === 'add' ? (
          <ins key={index}>{part.text}</ins>
        ) : part.kind === 'del' ? (
          added ? null : (
            <del key={index}>{part.text}</del>
          )
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  )
}

function ageLabel(affair: DiaryAffair, today: string): { text: string; stale: boolean } {
  if (affair.status === 'removed')
    return { text: `${short(affair.latest.date)} 移出`, stale: false }
  if (affair.status === 'idle') return { text: '未开始', stale: false }
  const days = daysBetween(affair.lastChange, today)
  const stale = isStale(affair, today)
  return { text: days <= 0 ? '今天' : stale ? `${days} 天没动` : `${days} 天前`, stale }
}

const changedThisWeek = (affair: DiaryAffair, today: string): boolean =>
  affair.status === 'active' && daysBetween(affair.lastChange, today) < 7

interface TimelineNode {
  date: string
  path: string
  kind: 'appeared' | 'changed' | 'same' | 'missing' | 'quiet'
  version?: AffairVersion
  mentions: Array<{ section: string; text: string }>
  /** For a run of quiet days: the first and count. */
  from?: string
  count?: number
}

/** Newest first: changes, days that mention the item, and quiet runs folded into one node. */
function timeline(
  affair: DiaryAffair,
  diaries: AffairDiaryInput[],
  journal = false,
): TimelineNode[] {
  const words = affairKeywords(affair.name)
  const byDate = new Map(affair.versions.map((version) => [version.path, version]))
  const missing = new Set(affair.missingDates)
  const nodes: TimelineNode[] = []
  const days = diaries
    .filter((diary) => diary.date >= affair.firstSeen && parseAffairsSection(diary.content))
    .sort((a, b) => a.date.localeCompare(b.date) || a.path.localeCompare(b.path))
  for (const diary of days) {
    const version = byDate.get(diary.path)
    const changed =
      version &&
      (version.appeared || version.progressChanged || version.planChanged || version.goalChanged)
    // A journal day lists what was done (its commits) when this row changed that day.
    const mentions: TimelineNode['mentions'] = journal
      ? changed
        ? journalDoneItems(diary.content)
            .slice(0, 5)
            .map((text) => ({ section: JOURNAL_DONE_SECTION, text: plainText(text) }))
        : []
      : findMentions(diary.content, words)
    const kind: TimelineNode['kind'] = version
      ? version.appeared
        ? 'appeared'
        : version.progressChanged || version.planChanged || version.goalChanged
          ? 'changed'
          : mentions.length
            ? 'same'
            : 'quiet'
      : missing.has(diary.date)
        ? 'missing'
        : 'quiet'
    const last = nodes.at(-1)
    if (kind === 'quiet' && last?.kind === 'quiet') {
      last.count = (last.count ?? 1) + 1
      last.date = diary.date
      continue
    }
    nodes.push({
      date: diary.date,
      path: diary.path,
      kind,
      version,
      mentions,
      ...(kind === 'quiet' ? { from: diary.date, count: 1 } : {}),
    })
  }
  return nodes.reverse()
}

/** The 01:00 drafts Studio kept for these diaries; none when the space or ledger is unavailable. */
async function readDrafts(
  workspacePath: string | undefined,
  paths: string[],
): Promise<Map<string, string>> {
  const drafts = new Map<string, string>()
  if (!workspacePath) return drafts
  const prefix = workspacePath.replace(/\/+$/, '') + '/'
  const relative = paths
    .filter((path) => path.startsWith(prefix))
    .map((path) => path.slice(prefix.length))
  if (!relative.length) return drafts
  const result = await window.cclinkStudio.scheduledTasks
    .readDrafts(workspacePath, relative)
    .catch(() => null)
  for (const draft of result?.drafts ?? []) drafts.set(prefix + draft.relativePath, draft.markdown)
  return drafts
}

const SOURCE_LABEL = { draft: '起草更新', you: '你改的', both: '起草后你又改了' } as const
/** A first appearance is an addition, not an edit. */
const ADDED_LABEL = { draft: '起草加的', you: '你加的', both: '起草加的，你又改了' } as const
const SOURCE_TITLE = {
  draft: '01:00 起草时改的，之后没人动过',
  you: '起草之后，这一行是你改的',
  both: '起草改了这一行，你之后又改了',
} as const

function SourceChip({ version }: { version: AffairVersion }): React.ReactElement | null {
  if (!version.source) return null
  return (
    <span
      className={`diary-affairs-chip source ${version.source}`}
      title={SOURCE_TITLE[version.source]}
    >
      {(version.appeared ? ADDED_LABEL : SOURCE_LABEL)[version.source]}
    </span>
  )
}

/**
 * 事务 (docs/design/my-space-affairs-2026-11-27/mockup-v3.html): the 「项目进度与计划」 section
 * of My Space's diaries, read live, one `###` group at a time. Nothing is stored by this page;
 * editing changes only that row's cells in today's diary.
 */
export function DiaryAffairsView({
  workspacePath,
  diaries,
  today,
  todayPath,
  revision,
  openFile,
  mode = 'diary',
  todayTemplate,
  onOpenDay,
  onWritten,
  header,
}: {
  /** My Space root, used to find the drafts Studio kept. */
  workspacePath?: string
  diaries: Array<{ path: string; year: string; month: string; day: string }>
  /** YYYY-MM-DD in the diary's timezone. */
  today: string
  /** Today's diary when it exists; a journal passes where today's file goes even before it does. */
  todayPath?: string
  revision: number
  openFile: (file: { path: string; name: string }) => void
  mode?: AffairsMode
  /** Journal: content of today's file when it does not exist yet; writing creates it. */
  todayTemplate?: string
  /** Opens one day's file; defaults to My Space's diary page. */
  onOpenDay?: (date: string, path: string) => void
  /** Called after this page wrote a file. */
  onWritten?: () => void
  /** Extra line under the title (journal: commits read, skipped files). */
  header?: React.ReactNode
}): React.ReactElement {
  const words = WORDS[mode]
  const journal = mode === 'journal'
  const [inputs, setInputs] = useState<AffairDiaryInput[] | null>(null)
  const [error, setError] = useState('')
  const [ownRevision, setOwnRevision] = useState(0)
  const [filter, setFilter] = useState<Filter>('active')
  const [group, setGroup] = useState<string | null>(() => window.localStorage.getItem(GROUP_KEY))
  const [selected, setSelected] = useState<string | null>(null)
  const [folded, setFolded] = useState<'idle' | 'removed' | null>(null)
  const recent = diaries.slice(0, AFFAIRS_DIARY_LIMIT)
  const key = recent.map((file) => file.path).join('\n')
  useEffect(() => {
    let alive = true
    setError('')
    void Promise.all([
      Promise.all(
        recent.map(async (file) => {
          const result = await window.cclinkStudio.fs.readFile(file.path)
          return {
            date: `${file.year}-${file.month}-${file.day}`,
            path: file.path,
            content: result.encoding === 'utf-8' ? result.content : '',
          }
        }),
      ),
      journal
        ? Promise.resolve(new Map<string, string>())
        : readDrafts(
            workspacePath,
            recent.map((file) => file.path),
          ),
    ])
      .then(([read, drafts]) => {
        const items: AffairDiaryInput[] = read.map((item) => {
          const draft = drafts.get(item.path)
          return draft === undefined ? item : { ...item, draft }
        })
        if (alive) setInputs(items)
      })
      .catch((e) => {
        if (alive) setError(String(e))
      })
    return () => {
      alive = false
    }
    // `key` stands for the diary list.
  }, [key, revision, ownRevision, workspacePath, journal])
  const summary = useMemo(() => (inputs ? summarizeAffairs(inputs) : null), [inputs])
  const openDay = (date: string, path: string): void => {
    if (onOpenDay) return onOpenDay(date, path)
    useDiaryCalendar.getState().select(date)
    useDiaryNavigation.getState().setPage('日记')
  }
  const written = (): void => {
    setOwnRevision((value) => value + 1)
    onWritten?.()
  }
  const [adding, setAdding] = useState(false)
  const affairs = summary?.affairs ?? []
  const latest = summary?.latest ?? null
  const groups = summary?.groups ?? []
  const current = group !== null && groups.includes(group) ? group : (groups[0] ?? '')
  const inGroup = affairs.filter((item) => item.group === current)
  const active = inGroup
    .filter((item) => item.status === 'active')
    // Most recently changed first; stalled items end up last.
    .sort((a, b) => b.lastChange.localeCompare(a.lastChange))
  const counts: Record<Filter, number> = {
    active: active.length,
    week: active.filter((item) => changedThisWeek(item, today)).length,
    stale: active.filter((item) => isStale(item, today)).length,
  }
  const shown =
    filter === 'week'
      ? active.filter((item) => changedThisWeek(item, today))
      : filter === 'stale'
        ? active.filter((item) => isStale(item, today))
        : active
  const idle = inGroup.filter((item) => item.status === 'idle')
  const removed = inGroup.filter((item) => item.status === 'removed')
  const listed = [...shown, ...(folded === 'idle' ? idle : folded === 'removed' ? removed : [])]
  const affair =
    inGroup.find((item) => item.key === selected) ??
    listed[0] ??
    inGroup.find((item) => item.status !== 'removed') ??
    null
  const todos = latest ? groupTodos(latest.content, current) : { done: 0, total: 0 }
  const pickGroup = (next: string): void => {
    setGroup(next)
    setSelected(null)
    setFolded(null)
    window.localStorage.setItem(GROUP_KEY, next)
  }
  const filters: Array<[Filter, string]> = [
    ['active', '进行中'],
    ['week', '本周有进展'],
    ['stale', `超过 ${AFFAIR_STALE_DAYS} 天没动`],
  ]
  const live = affairs.filter((item) => item.status !== 'removed')
  return (
    <div className={`diary-affairs ${mode}`} aria-label={words.page}>
      <header className="diary-affairs-head">
        <h2 title={`${words.doc}里「项目进度与计划」的每一行`}>{words.page}</h2>
        {summary && latest ? (
          <>
            <span
              className="muted diary-affairs-counts"
              title={`读了最近 ${recent.length} 篇${words.doc}，其中 ${summary.diariesWithSection} 篇有「项目进度与计划」`}
            >
              {short(latest.date)} 的表格 · {live.length} 项 · 本周有进展{' '}
              {live.filter((item) => changedThisWeek(item, today)).length} · 超过{' '}
              {AFFAIR_STALE_DAYS} 天没动 {live.filter((item) => isStale(item, today)).length}
            </span>
            <button
              type="button"
              className="diary-link diary-affairs-open"
              title={`打开这篇${words.doc}`}
              onClick={() => openFile({ path: latest.path, name: fileName(latest.path) })}
            >
              打开 {fileName(latest.path)} ›
            </button>
          </>
        ) : (
          <span className="muted">{words.doc}里「项目进度与计划」的每一行</span>
        )}
        {journal && todayPath && latest?.path !== todayPath && (
          <button
            type="button"
            className="diary-link diary-affairs-open"
            onClick={() => openFile({ path: todayPath, name: fileName(todayPath) })}
            disabled={!diaries.some((file) => file.path === todayPath)}
            title={
              diaries.some((file) => file.path === todayPath)
                ? '打开今天的日志'
                : '今天还没有日志；新增或修改一项时会创建'
            }
          >
            今天的日志 ›
          </button>
        )}
      </header>
      {header}
      {error && <p role="alert">{error}</p>}
      {!summary && !error && (
        <p className="muted" role="status">
          正在读取…
        </p>
      )}
      {summary && journal && !affairs.length && (
        <div className="diary-affairs-empty">
          <p>还没有事项。新增一件，会写进今天日志的「项目进度与计划」。</p>
          <AddAffair
            groups={groups}
            defaultGroup=""
            journal
            todayPath={todayPath}
            todayTemplate={todayTemplate}
            written={written}
          />
        </div>
      )}
      {summary && !latest && !journal && (
        <div className="diary-affairs-empty">
          <p>
            最近 {recent.length} 篇日记里还没有「## 项目进度与计划」。在日记里加这一节，按「###
            分组」写「| 事项 | 进展记录 | 计划 |」表格，这里就会列出每一件事。
          </p>
          <button type="button" onClick={() => useDiaryNavigation.getState().setPage('今天')}>
            去今天的日记
          </button>
        </div>
      )}
      {summary && latest && (!journal || affairs.length > 0) && (
        <>
          {latest.date !== today && (
            <p className={`${journal ? 'muted' : 'warn'} diary-affairs-note`} role="status">
              {journal
                ? `今天还没有日志，显示的是 ${short(latest.date)} 的；改动会写进今天的新日志`
                : `今天的日记还没有「项目进度与计划」，显示的是 ${short(latest.date)} 的`}
            </p>
          )}
          <div className="diary-affairs-tabs" role="tablist" aria-label="分组">
            {groups.map((name) => (
              <button
                key={name || '-'}
                type="button"
                role="tab"
                aria-selected={name === current}
                onClick={() => pickGroup(name)}
              >
                {groupLabel(name)}
                <span className="n">
                  {
                    affairs.filter((item) => item.group === name && item.status !== 'removed')
                      .length
                  }
                </span>
              </button>
            ))}
          </div>
          <div className="diary-affairs-body">
            <section className="diary-affairs-list" aria-label={`${groupLabel(current)}的事项`}>
              <div className="diary-affairs-filters" role="group" aria-label="筛选">
                {filters.map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={filter === id}
                    className={counts[id] ? undefined : 'empty'}
                    onClick={() => setFilter(id)}
                  >
                    {label} <span className="n">{counts[id]}</span>
                  </button>
                ))}
              </div>
              {todos.total > 0 && (
                <p className="muted diary-affairs-todos">
                  今日待做 {todos.total} 条，已勾 {todos.done}
                </p>
              )}
              {listed.map((item) => {
                const age = ageLabel(item, today)
                const addition = latestAddition(item)
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-current={item.key === affair?.key ? 'true' : undefined}
                    className={`diary-affairs-row ${item.status}`}
                    onClick={() => setSelected(item.key)}
                  >
                    <span className={`dot ${item.status}`} />
                    <span className="name">{plainText(item.name)}</span>
                    <span className={`age${age.stale ? ' stale' : ''}`}>{age.text}</span>
                    {journal && plainText(item.latest.goal) && (
                      <span className="goal">
                        <i>目标</i>
                        {plainText(item.latest.goal)}
                      </span>
                    )}
                    <span className={`line${addition ? ' added' : ''}`}>
                      {addition ? `+ ${addition}` : plainText(item.latest.progress) || '—'}
                    </span>
                  </button>
                )
              })}
              {journal &&
                (adding ? (
                  <AddAffair
                    groups={groups}
                    defaultGroup={current}
                    journal
                    todayPath={todayPath}
                    todayTemplate={todayTemplate}
                    written={(name?: string) => {
                      setAdding(false)
                      if (name) setSelected(affairKey(current, name))
                      written()
                    }}
                    cancel={() => setAdding(false)}
                  />
                ) : (
                  <button
                    type="button"
                    className="diary-affairs-add"
                    onClick={() => setAdding(true)}
                  >
                    ＋ 新增事项（写入今天日志）
                  </button>
                ))}
              {!shown.length && (
                <p className="muted diary-affairs-none">
                  {filter === 'active' ? '这一组没有进行中的事项。' : '没有符合这个筛选的事项。'}
                </p>
              )}
              {(idle.length > 0 || removed.length > 0) && (
                <div className="diary-affairs-fold">
                  {idle.length > 0 && (
                    <button
                      type="button"
                      aria-expanded={folded === 'idle'}
                      onClick={() => setFolded(folded === 'idle' ? null : 'idle')}
                    >
                      {folded === 'idle' ? '▾' : '▸'} 未开始 {idle.length}
                      {folded !== 'idle' && (
                        <span className="muted">
                          {idle.map((item) => plainText(item.name)).join('、')}
                        </span>
                      )}
                    </button>
                  )}
                  {removed.length > 0 && (
                    <button
                      type="button"
                      aria-expanded={folded === 'removed'}
                      onClick={() => setFolded(folded === 'removed' ? null : 'removed')}
                    >
                      {folded === 'removed' ? '▾' : '▸'} 已移出 {removed.length}
                      {folded !== 'removed' && (
                        <span className="muted">
                          {removed.map((item) => plainText(item.name)).join('、')}
                        </span>
                      )}
                    </button>
                  )}
                </div>
              )}
            </section>
            {affair && inputs && (
              <AffairDetail
                key={affair.key}
                mode={mode}
                affair={affair}
                diaries={inputs}
                today={today}
                todayPath={todayPath}
                todayTemplate={todayTemplate}
                openDay={openDay}
                written={written}
              />
            )}
          </div>
        </>
      )}
    </div>
  )
}

function AffairDetail({
  mode,
  affair,
  diaries,
  today,
  todayPath,
  todayTemplate,
  openDay,
  written,
}: {
  mode: AffairsMode
  affair: DiaryAffair
  diaries: AffairDiaryInput[]
  today: string
  todayPath?: string
  todayTemplate?: string
  openDay: (date: string, path: string) => void
  written: () => void
}): React.ReactElement {
  const words = WORDS[mode]
  const journal = mode === 'journal'
  const nodes = useMemo(() => timeline(affair, diaries, journal), [affair, diaries, journal])
  const [limit, setLimit] = useState(TIMELINE_STEP)
  const changes = affair.versions.filter((version) => version.progressChanged).length
  const status =
    affair.status === 'removed' ? '已移出' : affair.status === 'idle' ? '未开始' : '进行中'
  return (
    <section
      className="diary-affairs-detail"
      aria-label={`${words.page}：${plainText(affair.name)}`}
    >
      <header className="diary-affairs-detail-head">
        <h3>{plainText(affair.name)}</h3>
        <span className={`diary-affairs-chip ${affair.status}`}>{status}</span>
      </header>
      <p className="muted diary-affairs-meta">
        {groupLabel(affair.group)} · {short(affair.firstSeen)} 首次出现 · 进展变过 {changes} 次 ·
        最近 {short(affair.lastChange)}
        {isStale(affair, today) && (
          <span className="warn"> · {daysBetween(affair.lastChange, today)} 天没动</span>
        )}
      </p>
      <TodayRow
        mode={mode}
        affair={affair}
        today={today}
        todayDiary={
          diaries.find((diary) => diary.path === todayPath) ??
          (journal && todayPath && todayTemplate !== undefined
            ? { date: today, path: todayPath, content: todayTemplate }
            : undefined)
        }
        todayPath={todayPath}
        written={written}
      />
      <h4 className="diary-affairs-sub">
        经过
        <span className="muted">
          {journal
            ? '这一行变过的日子，和当天日志里「今天做了什么」'
            : '这一行变过的日子，和当天提到它的打卡、待做、总结'}
        </span>
      </h4>
      <ol className="diary-affairs-timeline" aria-label="进展记录">
        {nodes.slice(0, limit).map((node) => (
          <li key={node.path + node.kind} className={node.kind}>
            <div className="when">
              <b>
                {node.kind === 'quiet' && node.count && node.count > 1
                  ? `${short(node.from!)} – ${short(node.date)}`
                  : dayLabel(node.date)}
              </b>
              {node.kind === 'quiet' ? (
                <span className="muted">
                  {node.count} 篇{words.doc}，这一行没变
                </span>
              ) : (
                <button
                  type="button"
                  className="diary-ledger-tag diary"
                  title={`打开这篇${words.doc}`}
                  onClick={() => openDay(node.date, node.path)}
                >
                  {docTag(mode, node.date)}
                </button>
              )}
              {node.kind === 'appeared' && (
                <span className="diary-affairs-chip state">
                  {node.version?.previous ? '重新出现' : '首次出现'}
                </span>
              )}
              {node.version && (node.kind === 'appeared' || node.kind === 'changed') && (
                <SourceChip version={node.version} />
              )}
              {node.kind === 'same' && <span className="muted">表格这一行和前一篇一样</span>}
              {node.kind === 'missing' && <span className="muted">这一天的表格里没有这一行</span>}
            </div>
            {node.version && (node.kind === 'appeared' || node.kind === 'changed') && (
              <div className="txt">
                {journal &&
                  (node.kind === 'appeared'
                    ? plainText(node.version.goal)
                    : node.version.goalChanged) && (
                    <div className="goal">
                      <i>目标</i>
                      {node.version.previous && node.version.goalChanged ? (
                        <Diff parts={diffText(node.version.previous.goal, node.version.goal)} />
                      ) : (
                        plainText(node.version.goal) || '—'
                      )}
                    </div>
                  )}
                {(node.kind === 'appeared' || node.version.progressChanged) && (
                  <div>
                    <i>进展</i>
                    {node.version.previous && node.version.progressChanged ? (
                      <Diff
                        parts={diffText(node.version.previous.progress, node.version.progress)}
                      />
                    ) : (
                      plainText(node.version.progress) || '—'
                    )}
                  </div>
                )}
                {(node.kind === 'appeared' || node.version.planChanged) && (
                  <div className="plan">
                    <i>计划</i>
                    {node.version.previous && node.version.planChanged ? (
                      <Diff parts={diffText(node.version.previous.plan, node.version.plan)} />
                    ) : (
                      plainText(node.version.plan) || '—'
                    )}
                  </div>
                )}
                {node.version.drafted && (
                  <p className="drafted">
                    <span className="k">起草时写的</span>
                    {plainText(node.version.drafted.progress) || '—'}
                    {plainText(node.version.drafted.plan) !== plainText(node.version.plan) && (
                      <>　计划：{plainText(node.version.drafted.plan) || '—'}</>
                    )}
                  </p>
                )}
              </div>
            )}
            {node.mentions.map((mention, index) => (
              <p key={index} className="mention">
                <span className="k">{mention.section}</span>
                {mention.text}
              </p>
            ))}
          </li>
        ))}
      </ol>
      {nodes.length > limit && (
        <div className="diary-ledger-fold">
          <button type="button" onClick={() => setLimit((value) => value + TIMELINE_STEP)}>
            ▾ 展开更早的（还有 {nodes.length - limit} 个节点）
          </button>
        </div>
      )}
    </section>
  )
}

interface Written {
  path: string
  before: string
  after: string
  line: number
  /** The write created the file (a journal day); undoing removes it again. */
  created?: boolean
}

type Field = 'goal' | 'progress' | 'plan'

/** Reads a file for a write; a journal day that has no file yet starts from the template. */
export async function readForWrite(
  path: string,
  template?: string,
): Promise<{ content: string; created: boolean }> {
  try {
    const result = await window.cclinkStudio.fs.readFile(path)
    return { content: result.encoding === 'utf-8' ? result.content : '', created: false }
  } catch (error) {
    if (template === undefined) throw error
    const exists = await window.cclinkStudio.fs.stat(path).then(
      () => true,
      () => false,
    )
    if (exists) throw error
    return { content: template, created: true }
  }
}

export async function writeDay(path: string, content: string): Promise<void> {
  await window.cclinkStudio.fs.mkdir(path.slice(0, path.lastIndexOf('/')))
  await window.cclinkStudio.fs.writeFile(path, content)
}

/**
 * Today's row, edited where it is shown: clicking a cell turns it into a text box; ⌘↩ writes
 * only that row of today's diary after showing it before and after, Esc gives up.
 */
function TodayRow({
  mode,
  affair,
  today,
  todayDiary,
  todayPath,
  written,
}: {
  mode: AffairsMode
  affair: DiaryAffair
  today: string
  todayDiary?: AffairDiaryInput
  todayPath?: string
  written: () => void
}): React.ReactElement {
  const row = todayDiary
    ? parseAffairsSection(todayDiary.content)?.rows.find(
        (item) => affairKey(item.group, item.name) === affair.key,
      )
    : undefined
  const journal = mode === 'journal'
  const words = WORDS[mode]
  const base = {
    goal: row?.goal ?? affair.latest.goal,
    progress: row?.progress ?? affair.latest.progress,
    plan: row?.plan ?? affair.latest.plan,
  }
  const edit = (cells: typeof base) => ({
    group: affair.group,
    name: affair.name,
    progress: cells.progress,
    plan: cells.plan,
    ...(journal ? { goal: cells.goal } : {}),
  })
  const [editing, setEditing] = useState<Field[]>([])
  const [values, setValues] = useState(base)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState<Written | null>(null)
  const boxes = useRef<Partial<Record<Field, HTMLTextAreaElement | null>>>({})
  const name = todayPath ? fileName(todayPath) : ''
  const todayVersion = affair.versions.find((version) => version.date === today)
  const preview =
    todayDiary && editing.length ? writeAffair(todayDiary.content, edit(values)) : null
  const changed = preview !== null && preview.content !== todayDiary?.content
  const start = (field: Field): void => {
    if (!todayPath || saving) return
    if (!editing.length) setValues(base)
    if (!editing.includes(field)) setEditing([...editing, field])
    setDone(null)
    setError('')
    requestAnimationFrame(() => boxes.current[field]?.focus())
  }
  const cancel = (): void => {
    setEditing([])
    setValues(base)
    setError('')
  }
  const blocked = (path: string): string => {
    const session = editorSessionState(useEditorStore.getState().files, path)
    return session.dirty || session.conflict
      ? `${fileName(path)} 在编辑器里有未保存的修改，先保存再写入，避免覆盖你正在写的内容。`
      : ''
  }
  const reloadEditor = async (path: string): Promise<void> => {
    if (useEditorStore.getState().files[path])
      await useEditorStore.getState().checkExternalChange(path)
  }
  const save = async (): Promise<void> => {
    if (!todayPath || !changed || saving) return
    setError('')
    const problem = blocked(todayPath)
    if (problem) return setError(problem)
    setSaving(true)
    try {
      // Read again right before writing: the diary may have changed since it was shown.
      const template = journal && todayDiary ? todayDiary.content : undefined
      const { content: current, created } = await readForWrite(todayPath, template)
      const next = writeAffair(current, edit(values))
      await writeDay(todayPath, next.content)
      await reloadEditor(todayPath)
      setDone({ path: todayPath, before: current, after: next.content, line: next.line, created })
      setEditing([])
      written()
    } catch (e) {
      setError(`没写进去：${String(e)}`)
    } finally {
      setSaving(false)
    }
  }
  const undo = async (): Promise<void> => {
    if (!done || saving) return
    setError('')
    const problem = blocked(done.path)
    if (problem) return setError(problem)
    setSaving(true)
    try {
      const result = await window.cclinkStudio.fs.readFile(done.path)
      if ((result.encoding === 'utf-8' ? result.content : '') !== done.after)
        throw new Error(`${fileName(done.path)} 在写入后又改过，没有撤销；请在编辑器里手动改回`)
      if (done.created) await window.cclinkStudio.fs.delete(done.path)
      else await window.cclinkStudio.fs.writeFile(done.path, done.before)
      await reloadEditor(done.path)
      setDone(null)
      written()
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally {
      setSaving(false)
    }
  }
  const cell = (field: Field, label: string): React.ReactElement => {
    const text = plainText(base[field])
    if (editing.includes(field))
      return (
        <label className={`field ${field} editing`}>
          <i>{label}</i>
          <textarea
            ref={(element) => {
              boxes.current[field] = element
            }}
            aria-label={label}
            rows={field === 'progress' ? 3 : field === 'goal' ? 1 : 2}
            value={values[field]}
            onChange={(event) => setValues({ ...values, [field]: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                cancel()
              } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                void save()
              }
            }}
          />
        </label>
      )
    const last = affair.versions.filter((version) => version.progressChanged).at(-1)
    return (
      <button
        type="button"
        className={`field ${field}`}
        disabled={!todayPath}
        title={todayPath ? `点击编辑${label}` : undefined}
        aria-label={`${label}：${text || '—'}`}
        onClick={() => start(field)}
      >
        <i>{label}</i>
        <span className="v">
          {/* Highlight what the last change added, while the row still reads as it did then. */}
          {field === 'progress' &&
          last?.previous &&
          affair.status !== 'removed' &&
          plainText(base.progress) === plainText(affair.latest.progress) ? (
            <Diff parts={diffText(last.previous.progress, base.progress)} added />
          ) : (
            text || '—'
          )}
        </span>
        {todayPath && <span className="pen">✎ 点击编辑</span>}
      </button>
    )
  }
  return (
    <div className="diary-affairs-today">
      <div className="diary-affairs-today-head">
        <span>
          {words.today}
          {todayVersion && (todayVersion.progressChanged || todayVersion.planChanged) && (
            <SourceChip version={todayVersion} />
          )}
        </span>
        <span className="muted">
          {editing.length
            ? '⌘↩ 写入　Esc 放弃'
            : todayPath
              ? row
                ? `点文字直接改，改的是今天${words.doc}里这一行`
                : `今天的${journal ? '日志' : '表格'}里还没有这一行，写入时会补上`
              : ''}
        </span>
      </div>
      <div className="diary-affairs-card" role="group" aria-label="今天这一行">
        {journal && cell('goal', '目标')}
        {cell('progress', '进展')}
        {cell('plan', '计划')}
        {editing.length > 0 && (
          <div className="foot">
            {changed && preview && (
              <div className="diary-affairs-diff" aria-label="将改动">
                <div className="h">
                  {preview.before
                    ? `将改动 ${name} 第 ${preview.line} 行（只改这一行${journal ? '的目标、进展和计划' : '的进展和计划'}）`
                    : `今天的${words.doc}里还没有这一行，将加在第 ${preview.line} 行`}
                </div>
                {preview.before && <div className="l m">- {preview.before}</div>}
                <div className="l p">+ {preview.after}</div>
              </div>
            )}
            <div className="bar">
              {changed && (
                <button
                  type="button"
                  className="primary"
                  disabled={saving}
                  onClick={() => void save()}
                >
                  {saving ? '正在写入…' : `写入今天${words.doc}`}
                </button>
              )}
              <button type="button" onClick={cancel}>
                放弃
              </button>
              <span className="muted">
                {changed ? '写入后可撤销' : `和今天${words.doc}里的一样，没有要写的`}
              </span>
            </div>
          </div>
        )}
      </div>
      {!todayPath && (
        <p className="diary-affairs-today-missing">
          <span className="muted">今天的日记还没生成，生成后才能在这里改。</span>
          <button type="button" onClick={() => useDiaryNavigation.getState().setPage('今天')}>
            先生成今天的日记
          </button>
        </p>
      )}
      {done && (
        <p className="diary-affairs-written" role="status">
          ✓ 已写入 {fileName(done.path)} 第 {done.line} 行
          <button type="button" disabled={saving} onClick={() => void undo()}>
            撤销这次写入
          </button>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

/**
 * A new item, written as one row of today's journal: name, group (an existing one or a new
 * `###`), 目标, 进展 and 计划. The row only exists in the journal file.
 */
function AddAffair({
  groups,
  defaultGroup,
  journal,
  todayPath,
  todayTemplate,
  written,
  cancel,
}: {
  groups: string[]
  defaultGroup: string
  journal: boolean
  todayPath?: string
  todayTemplate?: string
  written: (name?: string) => void
  cancel?: () => void
}): React.ReactElement {
  const [values, setValues] = useState({
    group: defaultGroup,
    name: '',
    goal: '',
    progress: '',
    plan: '',
  })
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const set =
    (field: keyof typeof values) =>
    (event: React.ChangeEvent<HTMLInputElement>): void =>
      setValues({ ...values, [field]: event.target.value })
  const save = async (): Promise<void> => {
    const name = values.name.trim()
    if (!todayPath || !name || saving) return
    setError('')
    const session = editorSessionState(useEditorStore.getState().files, todayPath)
    if (session.dirty || session.conflict)
      return setError(`${fileName(todayPath)} 在编辑器里有未保存的修改，先保存再新增。`)
    setSaving(true)
    try {
      const { content } = await readForWrite(todayPath, todayTemplate)
      const exists = parseAffairsSection(content)?.rows.some(
        (row) => affairKey(row.group, row.name) === affairKey(values.group.trim(), name),
      )
      if (exists) throw new Error(`「${name}」已经在这一组里了`)
      const next = writeAffair(content, {
        group: values.group.trim(),
        name,
        progress: values.progress,
        plan: values.plan,
        ...(journal ? { goal: values.goal } : {}),
      })
      await writeDay(todayPath, next.content)
      if (useEditorStore.getState().files[todayPath])
        await useEditorStore.getState().checkExternalChange(todayPath)
      written(name)
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <form
      className="diary-affairs-new"
      aria-label="新增事项"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && cancel) {
          event.preventDefault()
          cancel()
        }
      }}
    >
      <label>
        <i>事项</i>
        <input autoFocus aria-label="事项" value={values.name} onChange={set('name')} />
      </label>
      <label>
        <i>分组</i>
        <input
          aria-label="分组"
          list="diary-affairs-groups"
          placeholder="可写新分组"
          value={values.group}
          onChange={set('group')}
        />
        <datalist id="diary-affairs-groups">
          {groups.map((group) => (
            <option key={group} value={group} />
          ))}
        </datalist>
      </label>
      {journal && (
        <label>
          <i>目标</i>
          <input aria-label="目标" value={values.goal} onChange={set('goal')} />
        </label>
      )}
      <label>
        <i>进展</i>
        <input aria-label="进展" value={values.progress} onChange={set('progress')} />
      </label>
      <label>
        <i>计划</i>
        <input aria-label="计划" value={values.plan} onChange={set('plan')} />
      </label>
      <div className="bar">
        <button type="submit" className="primary" disabled={!values.name.trim() || saving}>
          {saving ? '正在写入…' : '写入今天日志'}
        </button>
        {cancel && (
          <button type="button" onClick={cancel}>
            取消
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  )
}
