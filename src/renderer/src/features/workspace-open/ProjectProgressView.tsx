import { useEffect, useState } from 'react'
import {
  AGENT_BLOCK_BODY,
  AGENT_BLOCK_END,
  AGENT_BLOCK_START,
  AGENT_INSTRUCTION_FILES,
  JOURNAL_FILE_PATTERN,
  PROJECT_JOURNAL_DIR,
  hasAgentBlock,
  journalTemplate,
  upsertAgentBlock,
  type AgentInstructionFile,
} from '@shared/project-journal'
import { editorSessionState } from '../editor-save-target'
import { useEditorStore } from '../../stores/editor-store'
import { useGitStore } from '../../stores/git-store'
import { useTabStore } from '../../stores/tab-store'
import { useToastStore } from '../../components/common/Toast'
import { DiaryAffairsView } from '../space-views/DiaryAffairsView'

/** Local calendar day, YYYY-MM-DD. */
export function localDay(now = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

interface JournalFile {
  path: string
  year: string
  month: string
  day: string
}

type Listing =
  | { state: 'loading' }
  | { state: 'off' }
  | { state: 'on'; files: JournalFile[]; skipped: string[] }
  | { state: 'error'; message: string }

const exists = (path: string): Promise<boolean> =>
  window.cclinkStudio.fs.stat(path).then(
    () => true,
    () => false,
  )

async function listJournal(root: string): Promise<Listing> {
  const dir = `${root}/${PROJECT_JOURNAL_DIR}`
  if (!(await exists(dir))) return { state: 'off' }
  const entries = await window.cclinkStudio.fs.readDir(dir)
  const files: JournalFile[] = []
  const skipped: string[] = []
  for (const entry of entries) {
    if (entry.type !== 'file') continue
    const match = JOURNAL_FILE_PATTERN.exec(entry.name)
    if (!match) {
      if (!entry.name.startsWith('.')) skipped.push(entry.name)
      continue
    }
    files.push({ path: entry.path, year: match[1], month: match[2], day: match[3] })
  }
  // Newest first, as the board reads the most recent ones.
  files.sort((a, b) => b.path.localeCompare(a.path))
  return { state: 'on', files, skipped }
}

/** Newest journal day before `today`, used to carry the progress table into a new day. */
export async function readPreviousJournal(
  root: string,
  today: string,
): Promise<string | undefined> {
  const listing = await listJournal(root).catch(() => null)
  if (listing?.state !== 'on') return undefined
  const previous = listing.files.find((file) => `${file.year}-${file.month}-${file.day}` < today)
  if (!previous) return undefined
  const result = await window.cclinkStudio.fs.readFile(previous.path).catch(() => null)
  return result?.encoding === 'utf-8' ? result.content : undefined
}

/**
 * 进度 (docs/features/project-journal.md): the project's own journal under
 * `.cclink-studio/shared/journal/`, read as a progress board. The journal files are the only
 * source; this page keeps nothing else.
 */
export function ProjectProgressView({
  workspacePath,
}: {
  workspacePath: string
}): React.ReactElement {
  const [listing, setListing] = useState<Listing>({ state: 'loading' })
  const [revision, setRevision] = useState(0)
  const [today, setToday] = useState(localDay)
  const root = workspacePath.replace(/\/+$/, '')
  const dir = `${root}/${PROJECT_JOURNAL_DIR}`
  useEffect(() => {
    let alive = true
    listJournal(root)
      .then((next) => alive && setListing(next))
      .catch((e) => alive && setListing({ state: 'error', message: String(e) }))
    return () => {
      alive = false
    }
  }, [root, revision])
  // Day changes while the page stays open.
  useEffect(() => {
    const timer = window.setInterval(() => setToday(localDay()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const enabled = listing.state === 'on'
  // Today's file does not exist until something is written; it then starts from the newest day.
  const [previous, setPrevious] = useState<string | undefined>()
  useEffect(() => {
    let alive = true
    if (enabled) void readPreviousJournal(root, today).then((text) => alive && setPrevious(text))
    return () => {
      alive = false
    }
  }, [root, today, enabled, revision])
  useEffect(() => {
    if (!enabled) return
    let alive = true
    let timer: number | undefined
    const stop = window.cclinkStudio.fs.watchDir(dir, () => {
      if (!alive) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setRevision((value) => value + 1), 150)
    })
    void stop.catch(() => undefined)
    return () => {
      alive = false
      window.clearTimeout(timer)
      void stop.then((dispose) => dispose()).catch(() => undefined)
    }
  }, [dir, enabled])
  const openFile = (file: { path: string; name: string }): void => {
    useTabStore.getState().openTab({
      type: 'editor',
      title: file.name,
      filePath: file.path,
      workspaceRef: { kind: 'local', path: root },
      icon: '📄',
    })
  }
  const refreshGit = (): void =>
    void useGitStore
      .getState()
      .refresh()
      .catch(() => undefined)
  if (listing.state === 'loading')
    return (
      <p className="muted" role="status">
        正在读取项目日志…
      </p>
    )
  if (listing.state === 'error') return <p role="alert">读取项目日志失败：{listing.message}</p>
  if (listing.state === 'off')
    return (
      <EnableJournal
        root={root}
        today={today}
        done={() => {
          setRevision((value) => value + 1)
          refreshGit()
        }}
      />
    )
  const todayPath = `${dir}/${today}.md`
  return (
    <DiaryAffairsView
      mode="journal"
      workspacePath={root}
      diaries={listing.files}
      today={today}
      todayPath={todayPath}
      todayTemplate={journalTemplate(today, previous)}
      revision={revision}
      openFile={openFile}
      onOpenDay={(_date, path) => openFile({ path, name: path.split('/').pop() ?? path })}
      onWritten={() => {
        setRevision((value) => value + 1)
        refreshGit()
      }}
      header={
        <p className="muted diary-affairs-note" role="status">
          读取 {Math.min(listing.files.length, 120)} 篇日志（{PROJECT_JOURNAL_DIR}）
          {listing.skipped.length > 0 && (
            <span className="warn">
              {' '}
              · 跳过 {listing.skipped.length} 个不是「YYYY-MM-DD.md」的文件：
              {listing.skipped.slice(0, 3).join('、')}
              {listing.skipped.length > 3 ? '…' : ''}
            </span>
          )}
        </p>
      }
    />
  )
}

/** First use: create the journal folder and today's journal, and, if chosen, the agent block. */
function EnableJournal({
  root,
  today,
  done,
}: {
  root: string
  today: string
  done: () => void
}): React.ReactElement {
  const [found, setFound] = useState<Record<AgentInstructionFile, boolean | null> | null>(null)
  const [chosen, setChosen] = useState<AgentInstructionFile[]>([])
  const [git, setGit] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    void Promise.all([
      ...AGENT_INSTRUCTION_FILES.map(async (name) => {
        const path = `${root}/${name}`
        if (!(await exists(path))) return [name, false] as const
        const result = await window.cclinkStudio.fs.readFile(path).catch(() => null)
        // null: present and already carries the block.
        return [
          name,
          result?.encoding === 'utf-8' && hasAgentBlock(result.content) ? null : true,
        ] as const
      }),
      exists(`${root}/.git`),
    ]).then((results) => {
      if (!alive) return
      const files = Object.fromEntries(results.slice(0, -1) as Array<[string, boolean | null]>)
      setFound(files as Record<AgentInstructionFile, boolean | null>)
      const present = AGENT_INSTRUCTION_FILES.filter((name) => files[name] === true)
      setChosen(
        present.length || AGENT_INSTRUCTION_FILES.some((name) => files[name] === null)
          ? present
          : ['AGENTS.md'],
      )
      setGit(results.at(-1) as boolean)
    })
    return () => {
      alive = false
    }
  }, [root])
  const offered = found
    ? AGENT_INSTRUCTION_FILES.filter(
        (name) =>
          found[name] === true ||
          (name === 'AGENTS.md' &&
            !AGENT_INSTRUCTION_FILES.some((other) => found[other] !== false)),
      )
    : []
  const enable = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      for (const name of chosen) {
        const path = `${root}/${name}`
        const session = editorSessionState(useEditorStore.getState().files, path)
        if (session.dirty || session.conflict)
          throw new Error(`${name} 在编辑器里有未保存的修改，先保存再开启`)
      }
      const dir = `${root}/${PROJECT_JOURNAL_DIR}`
      await window.cclinkStudio.fs.mkdir(dir)
      const todayPath = `${dir}/${today}.md`
      if (!(await exists(todayPath)))
        await window.cclinkStudio.fs.writeFile(todayPath, journalTemplate(today))
      const failed: string[] = []
      for (const name of chosen) {
        const path = `${root}/${name}`
        try {
          const current = (await exists(path))
            ? await window.cclinkStudio.fs.readFile(path).then((result) => {
                if (result.encoding !== 'utf-8') throw new Error('不是文本文件')
                return result.content
              })
            : ''
          await window.cclinkStudio.fs.writeFile(path, upsertAgentBlock(current))
          if (useEditorStore.getState().files[path])
            await useEditorStore.getState().checkExternalChange(path)
        } catch (e) {
          failed.push(`${name}：${String(e instanceof Error ? e.message : e)}`)
        }
      }
      // This screen goes away once the journal exists, so the notice goes to a toast.
      if (failed.length)
        useToastStore.getState().show(`日志已开启，但约定没写进去：${failed.join('；')}`, 'error')
      else useToastStore.getState().show('项目日志已开启', 'success')
      done()
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally {
      setBusy(false)
    }
  }
  const toggle = (name: AgentInstructionFile): void =>
    setChosen(chosen.includes(name) ? chosen.filter((item) => item !== name) : [...chosen, name])
  return (
    <div className="project-journal-enable">
      <h2>开启项目日志</h2>
      <p>
        Studio 会在项目里按天写日志，记录做了什么和每件事的目标、进展。进度看板只读这些日志，
        不另存状态；它和 Bot、工作模式里的工作和周期值守互不相关。
      </p>
      <div className="opt">
        <span className="box on" aria-hidden>
          ✓
        </span>
        <div>
          <b>
            日志放在 <code>{PROJECT_JOURNAL_DIR}/</code>，跟项目一起进 Git
          </b>
          <small>
            只在有提交或你手动记录的日子写，不补空文件。隐藏目录在文件树里看不到，可从看板「今天的日志」打开。
            {git === false && ' 这个项目不是 Git 仓库：看板照常可用，只是没有提交记录。'}
          </small>
        </div>
      </div>
      {found &&
        offered.map((name) => (
          <label key={name} className="opt">
            <input
              type="checkbox"
              checked={chosen.includes(name)}
              onChange={() => toggle(name)}
              aria-label={`在 ${name} 里写入日志约定`}
            />
            <div>
              <b>{found[name] ? `在 ${name} 里写入日志约定` : `新建 ${name} 并写入日志约定`}</b>
              <small>
                让 Agent 自己提交时也同步更新日志。只写下面这一段，以后可以删，删掉不会再补回。
              </small>
              <pre className="pre">{`${AGENT_BLOCK_START}\n${AGENT_BLOCK_BODY}\n${AGENT_BLOCK_END}`}</pre>
            </div>
          </label>
        ))}
      {found && AGENT_INSTRUCTION_FILES.some((name) => found[name] === null) && (
        <p className="muted">
          {AGENT_INSTRUCTION_FILES.filter((name) => found[name] === null).join('、')}{' '}
          里已有日志约定。
        </p>
      )}
      <div className="bar">
        <button
          type="button"
          className="primary"
          disabled={busy || !found}
          onClick={() => void enable()}
        >
          {busy ? '正在开启…' : '开启项目日志'}
        </button>
        <span className="muted">不安装 git hook；在终端里直接提交不会被拦</span>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
