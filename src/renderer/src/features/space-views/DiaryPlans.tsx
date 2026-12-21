import { isoWeek, type FsDirEntry, type ScheduledTaskSnapshot } from '../space-host/records'
import {
  DiaryPlanSidebar,
  MarkdownEditor,
  askAi,
  createConversationRunController,
  createConversationRuntimeForWorkspace,
  describeSchedule,
  editRule,
  ensurePlanTask,
  planOutputs,
  type PlanTaskKind,
  useAgentStore,
  useDiaryNavigation,
  useEditorStore,
  useUIStore,
} from '../space-host/ui'
import { spaceServices } from '../space-host/services'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './diary-plans.css'

function findPlanChat(
  state: ReturnType<typeof useAgentStore.getState>,
  workspace: string,
  path: string,
) {
  return Object.values(state.conversations).find(
    (conversation) =>
      conversation.id.startsWith('plan-chat-') &&
      !conversation.archivedAt &&
      conversation.runtime.workspaceRef?.kind === 'local' &&
      conversation.runtime.workspaceRef.path === workspace &&
      conversation.mountedResources.some(
        (resource) => resource.ref.type === 'file' && resource.ref.path === path,
      ),
  )
}

type Mode = PlanTaskKind
const labels: Record<Mode, string> = { weekly: '周度', monthly: '月度', yearly: '年度' }
const dayMs = 86400000
const iso = (date: Date) => date.toISOString().slice(0, 10)
function period(mode: Mode, date: Date) {
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth()
  if (mode === 'weekly') {
    const start = new Date(+date - ((date.getUTCDay() + 6) % 7) * dayMs)
    const end = new Date(+start + 6 * dayMs)
    const week = isoWeek(start)
    return {
      year: week.year,
      path: `周/${week.year}/${week.year}-W${week.week}.md`,
      label: `W${week.week}`,
      start: iso(start),
      end: iso(end),
    }
  }
  if (mode === 'monthly')
    return {
      year,
      path: `月/${year}/${iso(date).slice(0, 7)}.md`,
      label: `${month + 1} 月`,
      start: iso(new Date(Date.UTC(year, month, 1))),
      end: iso(new Date(Date.UTC(year, month + 1, 0))),
    }
  return {
    year,
    path: `年/${year}.md`,
    label: `${year} 年`,
    start: `${year}-01-01`,
    end: `${year}-12-31`,
  }
}
function progress(text: string) {
  const tasks = [...text.matchAll(/^\s*[-*+] \[([ xX])\]/gm)]
  return tasks.length ? `${tasks.filter((match) => match[1] !== ' ').length}/${tasks.length}` : ''
}
async function readDirectory(path: string) {
  try {
    return await spaceServices.fs.readDir(path)
  } catch (error) {
    if (/ENOENT/.test(String(error))) return []
    throw error
  }
}
interface Props {
  workspace: string
  planDirectory: string
  directory: string
  timezone: string
  today: string
  diaries: Array<{ year: string; month: string; day: string; name: string; path: string }>
  tasks: ScheduledTaskSnapshot[]
  openTask: (task: ScheduledTaskSnapshot) => void
  openFile: (file: { path: string; name: string }) => void
  refresh: () => void
}
export function DiaryPlans({
  workspace,
  planDirectory,
  directory,
  timezone,
  today,
  diaries,
  tasks,
  openTask,
  openFile,
  refresh,
}: Props) {
  const root = workspace + '/' + planDirectory + '/'
  const choice = useDiaryNavigation((state) => state.planByRoot[root])
  const { mode, offset, selected } = choice ?? { mode: 'weekly' as const, offset: 0, selected: '' }
  const other = selected !== '' && !selected.includes('/')
  const [otherOpen, setOtherOpen] = useState(!spaceServices.isolated)
  const [splitPercent, setSplitPercent] = useState(56)
  const [otherRevision, refreshOther] = useState(0)
  const [standalone, setStandalone] = useState<{
    root: string
    files: FsDirEntry[]
    error?: string
  }>()
  const otherList = standalone?.root === root ? standalone : undefined
  const [listingError, setListingError] = useState<{ key: string; message: string }>()
  const [revision, setRevision] = useState(0)
  const [listing, setListing] = useState<{
    key: string
    files: FsDirEntry[]
    counts: Record<string, string>
  } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let alive = true
    if (spaceServices.isolated) return
    async function list() {
      const entries = (await readDirectory(root.slice(0, -1))).filter(
        (f) =>
          f.type === 'file' &&
          !f.symbolicLink &&
          /\.(md|markdown)$/i.test(f.name) &&
          !/\.(work|longterm)\.md$/i.test(f.name) &&
          f.path === root + f.name,
      )
      // The desktop directory listing omits timestamps. Never open every Markdown body to sort.
      const files: FsDirEntry[] = []
      for (let i = 0; alive && i < entries.length; i += 8) {
        const batch = await Promise.all(
          entries.slice(i, i + 8).map(async (entry) => {
            if (entry.modifiedAt != null) return entry
            try {
              const info = await spaceServices.fs.stat(entry.path)
              return info.type === 'file' ? { ...entry, modifiedAt: info.modifiedAt } : null
            } catch (e) {
              if (/ENOENT/.test(String(e))) return null
              return entry
            }
          }),
        )
        for (const item of batch) if (item) files.push(item)
      }
      files.sort(
        (a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0) || a.name.localeCompare(b.name),
      )
      if (alive) setStandalone({ root, files })
    }
    void list().catch((e) => {
      if (alive) setStandalone({ root, files: [], error: String(e) })
    })
    return () => {
      alive = false
    }
  }, [root, otherRevision])
  const periods = useMemo(() => {
    const date = new Date(today + 'T00:00:00Z')
    return Array.from({ length: mode === 'weekly' ? 9 : mode === 'monthly' ? 12 : 5 }, (_, i) =>
      period(
        mode,
        mode === 'weekly'
          ? new Date(+date + (offset * 9 + i - 6) * 7 * dayMs)
          : mode === 'monthly'
            ? new Date(Date.UTC(date.getUTCFullYear() + offset, i, 1))
            : new Date(Date.UTC(date.getUTCFullYear() + i - 3, 0, 1)),
      ),
    )
  }, [mode, offset, today])
  const dirs = useMemo(
    () => [...new Set(periods.map((p) => p.path.slice(0, p.path.lastIndexOf('/'))))],
    [periods],
  )
  const key = root + periods[0].path
  useEffect(() => {
    let alive = true
    async function load() {
      const files = (await Promise.all(dirs.map((dir) => readDirectory(root + dir))))
        .flat()
        .filter((f) => f.type === 'file' && !f.symbolicLink && f.name.endsWith('.md'))
      const counts: Record<string, string> = {}
      await Promise.all(
        periods.map(async (p) => {
          const path = root + p.path
          if (!files.some((f) => f.path === path)) return
          try {
            counts[path] = progress((await spaceServices.fs.readTextDocument(path)).content)
          } catch {
            // One unreadable document must not block other periods. The editor reports read errors.
          }
        }),
      )
      if (alive) {
        setListingError(undefined)
        setListing({ key, files, counts })
      }
    }
    void load().catch((e) => {
      if (alive) setListingError({ key, message: String(e) })
    })
    return () => {
      alive = false
    }
  }, [key, root, dirs, periods, revision])
  const current =
    periods.find((p) => p.path === selected) ??
    periods.find((p) => p.start <= today && p.end >= today) ??
    periods[periods.length - 1]
  const files = listing?.key === key ? listing.files : []
  const path = root + (other ? selected : current.path)
  const file = (other ? otherList?.files : files)?.find((f) => f.path === path)
  const readError = other
    ? otherList?.error
    : listingError?.key === key
      ? listingError.message
      : undefined
  const loading = other ? !otherList : listing?.key !== key
  // Keep unsaved edits reachable through the editor's conflict and Save As controls.
  const dirty = useEditorStore((s) => s.files[path]?.dirty === true)
  const fileExists = Boolean(file)
  const text = useEditorStore((s) => s.files[path]?.currentContent ?? '')
  const modifiedAt = useEditorStore((s) => s.files[path]?.modifiedAt)
  const [showDiaries, setShowDiaries] = useState(false)
  const currentFile = useRef({ path, fileExists })
  useEffect(() => {
    currentFile.current = { path, fileExists }
  }, [path, fileExists])
  const task = tasks.find(
    (t) =>
      t.definition.outputPolicy.directory === planOutputs[mode][1] &&
      t.definition.outputPolicy.fileNameTemplate === planOutputs[mode][2],
  )
  const activation = task && spaceServices.taskActivation(task)
  const dated = diaries.filter(
    (d) =>
      !other &&
      [d.year, d.month, d.day].join('-') >= current.start &&
      [d.year, d.month, d.day].join('-') <= current.end,
  )
  const chat = useAgentStore((state) => findPlanChat(state, workspace, path))
  const chatId = chat?.id
  const needsConfirmation = useAgentStore(
    (s) => !!chatId && s.pendingConfirmations.some((r) => r.conversationId === chatId),
  )
  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
      setRevision((v) => v + 1)
    }
  }
  async function send(target: string, prompt: string) {
    const editors = useEditorStore.getState()
    if (editors.files[target]?.dirty && (await editors.saveFile(target)) !== 'saved')
      throw Error('请先处理文稿的保存冲突')
    if (spaceServices.isolated) {
      askAi(`当前计划：${target.slice(workspace.length + 1)}\n${prompt}\n${editRule}`)
      return
    }
    const store = useAgentStore.getState()
    let id = findPlanChat(store, workspace, target)?.id
    if (!id || !store.conversations[id]) {
      id = store.createConversation({
        id: 'plan-chat-' + crypto.randomUUID(),
        activate: false,
        runtime: createConversationRuntimeForWorkspace({ kind: 'local', path: workspace }),
      })
    }
    store.addMountedResource(
      {
        id: 'file:' + target,
        kind: 'file',
        label: target.split('/').pop()!,
        detail: target,
        ref: { type: 'file', path: target },
      },
      id,
    )
    const result = await createConversationRunController({ conversationId: id }).send(
      `当前计划：${target}\n${prompt}\n${editRule}`,
    )
    if (result.status === 'failed' || result.status === 'ignored')
      throw Error(result.status === 'failed' ? result.error : result.reason)
  }
  useEffect(() => {
    let alive = true
    let timer: number | undefined
    let changedOther = false
    let changedPeriods = false
    let changedFile = ''
    const stop = spaceServices.fs.watchDir(workspace, (event) => {
      if (!alive) return
      if (event.filePath === root.slice(0, -1)) {
        changedPeriods = changedOther = true
      } else if (!event.filePath.startsWith(root)) return
      const relative = event.filePath.slice(root.length)
      if (!relative.includes('/')) changedOther = true
      if (/^[周月年](\/|$)/.test(relative)) changedPeriods = true
      // MarkdownEditor already watches the open document. Its parent can disappear
      // without a file event, and the isolated editor has no desktop watcher.
      const open = currentFile.current.path
      if (
        (spaceServices.isolated && event.filePath === open) ||
        open.startsWith(event.filePath + '/')
      )
        changedFile = open
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const { path, fileExists } = currentFile.current
        if (changedFile === path && fileExists)
          void useEditorStore
            .getState()
            .checkExternalChange(path)
            .catch((e) => {
              if (alive && !String(e).includes('ENOENT')) setError(String(e))
            })
        if (changedOther) refreshOther((v) => v + 1)
        if (changedPeriods) setRevision((v) => v + 1)
        changedOther = changedPeriods = false
        changedFile = ''
      }, 120)
    })
    void stop.catch((e) => {
      if (alive) setError(String(e))
    })
    return () => {
      alive = false
      window.clearTimeout(timer)
      void stop.then(
        (fn) => fn(),
        () => {},
      )
    }
  }, [root, workspace])
  async function create(ai = false) {
    const target = path
    const title = target.split('/').pop()!.slice(0, -3)
    await spaceServices.fs.mkdir(target.slice(0, target.lastIndexOf('/')))
    await spaceServices.fs.createFile(target)
    const blank = await spaceServices.fs.readTextDocument(target)
    if (blank.content !== '') throw Error('文件已有内容，请重新打开')
    const saved = await spaceServices.fs.saveTextDocument({
      filePath: target,
      expectedHash: blank.hash,
      content:
        '# ' +
        title +
        '\n\n## 上期回顾\n\n## 本期目标\n\n## 待办\n\n## 备注\n' +
        (ai ? '' : '\n*起草来源：手写*\n'),
    })
    if (saved.status !== 'saved') throw Error('文件已变更，请重新打开')
    if (ai)
      await send(
        target,
        `请起草 ${current.start} 至 ${current.end} 的${labels[mode]}计划，参考上一期计划、已完成待办及 ${directory} 的相关日记，填入当前计划，完成后在末尾标注「起草来源：AI 生成」。`,
      )
  }
  function choose(next: Mode, page = 0, target = '') {
    setError('')
    setShowDiaries(false)
    useDiaryNavigation.setState((s) => ({
      planByRoot: { ...s.planByRoot, [root]: { mode: next, offset: page, selected: target } },
    }))
  }
  const isCurrent = (p: { start: string; end: string }) => p.start <= today && p.end >= today
  const md = (date: string) => date.slice(5).replace('-', '/')
  const heading =
    mode === 'weekly'
      ? `${current.year} 第${current.label.slice(1)}周 · ${md(current.start)}—${md(current.end)}`
      : mode === 'monthly'
        ? `${current.year} 年 ${current.label}`
        : current.label
  const source = text.includes('起草来源：AI 生成')
    ? 'AI 生成'
    : text.includes('起草来源：手写')
      ? '手写'
      : ''
  const unit = { weekly: '周', monthly: '月', yearly: '年' }[mode]
  // The sidebar can be hidden and remounted while the editor stays open.
  const reveal = useCallback((row: HTMLButtonElement | null) => {
    const list = row?.closest<HTMLElement>('.diary-plan-periods, .plan-other-files')
    if (!row || !list) return
    const rect = row.getBoundingClientRect()
    const bounds = list.getBoundingClientRect()
    if (rect.top < bounds.top || rect.bottom > bounds.bottom)
      list.scrollTop += rect.top - bounds.top - (bounds.height - rect.height) / 2
  }, [])
  function resize(value: number) {
    setSplitPercent(Math.max(28, Math.min(76, value)))
  }
  const retry = () => (other ? refreshOther((v) => v + 1) : setRevision((v) => v + 1))
  return (
    <div className="diary-plan-layout">
      <div className="diary-plan-center">
        {error && <p role="alert">{error}</p>}
        {readError && (
          <p role="alert">
            读取计划失败：{readError} <button onClick={retry}>重试</button>
          </p>
        )}
        {readError && !file && !dirty ? null : loading && !dirty ? (
          <p className="muted">正在读取计划…</p>
        ) : file || dirty ? (
          <div className="diary-plan-editor" data-file={file?.name ?? path.split('/').pop()}>
            <MarkdownEditor key={path} filePath={path} tabId={'plan:' + path} embedded />
          </div>
        ) : other ? (
          <p role="status">「{selected}」已移走或删除，请选择另一份计划。</p>
        ) : (
          <section className="diary-plan-empty">
            <h3>{heading}</h3>
            <p className="muted">还没有计划</p>
            <div className="diary-plan-actions">
              {current.end >= today && (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => void run(() => create(true))}
                >
                  AI 生成计划
                </button>
              )}
              <button disabled={busy} onClick={() => void run(() => create())}>
                {current.end < today ? '补写计划' : '空白计划'}
              </button>
            </div>
          </section>
        )}
      </div>
      <DiaryPlanSidebar workspace={workspace}>
        <div className="plan-navigation" aria-label="计划导航" role="region">
          <div
            className="plan-period-pane"
            style={{ flexBasis: otherOpen ? splitPercent + '%' : '100%' }}
          >
            <div className="plan-period-head">
              <div className="diary-plan-modes">
                {(Object.keys(labels) as Mode[]).map((m) => (
                  <button
                    key={m}
                    disabled={busy}
                    aria-pressed={mode === m}
                    onClick={() => choose(m)}
                  >
                    {labels[m]}
                  </button>
                ))}
              </div>
              <button className="plan-jump" disabled={busy} onClick={() => choose(mode)}>
                {mode === 'yearly' ? '今年' : '本' + unit}
              </button>
            </div>
            <div className="diary-plan-periods">
              {[...periods].reverse().map((p, index, rows) => {
                const active = !other && p.path === current.path
                const count = active && file ? progress(text) : listing?.counts[root + p.path]
                const [done, total] = count?.split('/').map(Number) ?? []
                const exists = files.some((f) => f.path === root + p.path)
                const divider = mode !== 'yearly' && p.year !== rows[index - 1]?.year
                return (
                  <div key={p.path}>
                    {divider && <div className="plan-year">{p.year}</div>}
                    <button
                      className="diary-plan-period"
                      disabled={busy}
                      aria-pressed={active}
                      ref={active ? reveal : undefined}
                      title={planDirectory + '/' + p.path}
                      onClick={() => choose(mode, offset, p.path)}
                    >
                      <b>{p.label}</b>
                      {isCurrent(p) && <small>{mode === 'yearly' ? '今年' : '本' + unit}</small>}
                      {mode === 'weekly' && (
                        <span className="range">
                          {md(p.start)}—{md(p.end)}
                        </span>
                      )}
                      {exists && <span className="state">{count || '有计划'}</span>}
                      {total > 0 && (
                        <span className="plan-meter">
                          <i style={{ width: (100 * done) / total + '%' }} />
                        </span>
                      )}
                    </button>
                  </div>
                )
              })}
              {mode !== 'yearly' && (
                <div className="diary-plan-pager">
                  <button disabled={busy} onClick={() => choose(mode, offset - 1)}>
                    ‹ 更早的{unit}
                  </button>
                  {offset < 0 && (
                    <button disabled={busy} onClick={() => choose(mode, offset + 1)}>
                      更晚的{unit} ›
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
          {otherOpen && (
            <div
              role="separator"
              aria-label="调整周期与其他列表高度"
              aria-orientation="horizontal"
              tabIndex={0}
              aria-valuemin={28}
              aria-valuemax={76}
              aria-valuenow={Math.round(splitPercent)}
              className="plan-split"
              onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                const bounds = e.currentTarget.parentElement!.getBoundingClientRect()
                resize(((e.clientY - bounds.top) * 100) / bounds.height)
              }}
              onDoubleClick={() => resize(56)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                e.preventDefault()
                resize(splitPercent + (e.key === 'ArrowUp' ? -5 : 5))
              }}
            />
          )}
          <button
            className="plan-other-head"
            aria-expanded={otherOpen}
            onClick={() => setOtherOpen(!otherOpen)}
          >
            <span aria-hidden="true">{otherOpen ? '⌄' : '›'}</span>其他
            {otherList && !otherList.error && <span>{otherList.files.length}</span>}
            {!spaceServices.isolated && <small>最近修改</small>}
          </button>
          {otherOpen && (
            <div className="plan-other-files">
              {spaceServices.isolated ? (
                <p>独立文稿请在 Studio 默认计划页查看</p>
              ) : !otherList ? (
                <p>正在读取…</p>
              ) : otherList.error ? (
                <p role="alert">
                  读取失败{' '}
                  <button title={otherList.error} onClick={() => refreshOther((v) => v + 1)}>
                    重试
                  </button>
                </p>
              ) : otherList.files.length === 0 ? (
                <p>暂无其他计划</p>
              ) : (
                otherList.files.map((f) => (
                  <button
                    key={f.path}
                    title={planDirectory + '/' + f.name}
                    disabled={busy}
                    aria-pressed={other && f.path === path}
                    ref={other && f.path === path ? reveal : undefined}
                    onClick={() => choose(mode, offset, f.name)}
                  >
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      aria-hidden="true"
                    >
                      <path d="M14 2H5v20h14V7zM14 2v6h5" />
                    </svg>
                    <span>{f.name.replace(/\.(md|markdown)$/i, '')}</span>
                    {!!f.modifiedAt && (
                      <time>{new Date(f.modifiedAt).toLocaleDateString('zh-CN')}</time>
                    )}
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </DiaryPlanSidebar>
      {(!other || file) && (
        <details key={path} className="plan-options">
          <summary>
            {other ? '计划详情' : file ? '计划详情与生成设置' : labels[mode] + '计划生成设置'}
          </summary>
          <div className="plan-details">
            {file && (
              <section className="diary-plan-info">
                <h4>这份计划</h4>
                <dl>
                  <dt>文件</dt>
                  <dd title={file.path}>{file.path.slice(workspace.length + 1)}</dd>
                  <dt>修改</dt>
                  <dd>{modifiedAt ? new Date(modifiedAt).toLocaleString() : '—'}</dd>
                  {source && (
                    <>
                      <dt>来源</dt>
                      <dd>{source}</dd>
                    </>
                  )}
                  {!other && (
                    <>
                      <dt>本{unit}日记</dt>
                      <dd>
                        <button className="link" onClick={() => setShowDiaries(!showDiaries)}>
                          {dated.length} 篇 {showDiaries ? '⌄' : '›'}
                        </button>
                      </dd>
                    </>
                  )}
                </dl>
                {!other &&
                  showDiaries &&
                  dated.map((d) => (
                    <button
                      className="link diary-plan-diary"
                      key={d.path}
                      onClick={() => openFile(d)}
                    >
                      {d.name.replace(/\.md$/, '')}
                    </button>
                  ))}
                <div className="diary-plan-actions">
                  {/* Adjusting a plan uses the one conversation panel on the right. */}
                  <button onClick={() => askAi(`调整计划 ${path.slice(workspace.length + 1)}：`)}>
                    让 AI 调整
                  </button>
                  {chat?.loading && <small role="status">AI 正在处理…</small>}
                  {chatId && (chat?.loading || needsConfirmation) && (
                    <button
                      className="link"
                      onClick={() => {
                        useAgentStore.getState().switchConversation(chatId)
                        useUIStore.getState().setAgentPanelMode('right', 'user')
                      }}
                    >
                      {needsConfirmation ? '查看待确认操作' : '查看'}
                    </button>
                  )}
                </div>
              </section>
            )}
            {!other && (
              <section className="diary-plan-info">
                <h4>{labels[mode]}计划生成</h4>
                {task && activation ? (
                  <>
                    <dl>
                      <dt>时机</dt>
                      <dd>{describeSchedule(task.definition.schedule)}</dd>
                      <dt>本机</dt>
                      <dd>
                        <span className={activation.enabled ? 'on' : 'muted'}>
                          {activation.enabled ? '已启用' : '未启用'}
                        </span>{' '}
                        <button
                          className="link"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              if (activation.review) {
                                openTask(task)
                                return
                              }
                              try {
                                await spaceServices.toggleScheduledTask(workspace, task)
                              } catch (error) {
                                refresh()
                                throw error
                              }
                            })
                          }
                        >
                          {activation.review ? '查看' : activation.enabled ? '停用' : '启用'}
                        </button>
                      </dd>
                    </dl>
                    <button onClick={() => openTask(task)}>编辑生成要求</button>
                  </>
                ) : (
                  <button
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await ensurePlanTask(workspace, directory, timezone, mode)
                        refresh()
                      })
                    }
                  >
                    创建{labels[mode]}计划任务
                  </button>
                )}
              </section>
            )}
          </div>
        </details>
      )}
    </div>
  )
}
