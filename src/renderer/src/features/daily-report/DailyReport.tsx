import { useToastStore } from '../../components/common/Toast'
import { memo, useEffect, useState, useRef } from 'react'
import type { DailyCommand, DailyProgress, DailyRow } from '@shared/daily-report'
import { sameWorkspaceIdentity, workspaceRefKey, type ProjectRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-state'
import './daily-report.css'
function cleanError(error: unknown) {
  const raw = (error instanceof Error ? error.message : String(error ?? ''))
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^(?:Error:\s*)+/, '')
    .trim()
  if (
    /\b(?:gh[pousr]_|github_pat_|Bearer\s|sk-)|(?:token|password|authorization|api[_-]?key)\s*[:=]|\S+:\/\/\S+@/i.test(
      raw,
    )
  )
    return '错误详情含敏感信息，已隐藏'
  return raw.slice(0, 480) || '操作失败'
}
const call = (input: DailyCommand) => window.cclinkStudio.dailyReport.command(input)
const location = (r: ProjectRef) => (r.kind === 'local' ? '本机' : r.endpointName || r.endpointId)
const name = (r: ProjectRef) =>
  (r.kind === 'remote' && r.label) || r.path.split(/[\\/]/).filter(Boolean).at(-1)
function suggestProjectId(r: ProjectRef): string {
  const raw = name(r)
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100)
  return raw && /^[a-z][a-z0-9-]{0,99}$/.test(raw) ? raw : ''
}
async function readHubRepository(): Promise<string> {
  const cached = useFixedSpacesStore.getState().spaces?.hubRepository?.trim()
  if (cached) return cached
  try {
    const spaces = await window.cclinkStudio?.workspaceState?.getFixedSpaces?.()
    return spaces?.hubRepository?.trim() ?? ''
  } catch {
    return ''
  }
}
const time = (row?: DailyRow) =>
  row?.reportedAt ? new Date(row.reportedAt).toLocaleString() : '暂无'
const key = (r: DailyRow) => workspaceRefKey(r.ref)!
async function login(ref: ProjectRef) {
  const data = 'gh auth login'
  try {
    if (!sameWorkspaceIdentity(useWorkspaceStore.getState().activeWorkspaceRef, ref)) {
      if (
        ref.kind === 'remote' &&
        !(await window.cclinkStudio.remote.getStatus(ref)).capabilities.shell.pty
      )
        throw Error()
      const { openWorkspaceRef } = await import('../workspace-open/workspace-open-controller')
      await openWorkspaceRef(ref)
    }
    if (!sameWorkspaceIdentity(useWorkspaceStore.getState().activeWorkspaceRef, ref)) throw Error()
    const { newTerminal } = await import('../../bootstrap/commands/terminal-navigation')
    await newTerminal()
    const terminalSessionId = useTabStore.getState().getActiveTab()?.terminal?.sessionId
    if (!terminalSessionId) throw Error()
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 150))
      if (useTabStore.getState().getActiveTab()?.terminal?.sessionId !== terminalSessionId) break
      if ((await window.cclinkStudio.terminal.writePty({ terminalSessionId, data })).success)
        return '已在 ' + location(ref) + ' 终端填入登录命令'
    }
  } catch {
    /* Relay connections may not have a terminal. */
  }
  await navigator.clipboard.writeText(data)
  return '已复制登录命令，请到 ' + location(ref) + ' 执行'
}
const actionText = {
  enable: '开启中…',
  disable: '关闭中…',
  take: '接管中…',
  run: '汇报中…',
}
function Progress({ value, showAction }: { value: DailyProgress; showAction?: boolean }) {
  const { action, label, step, total } = value
  return (
    <div className="dr-progress" role="status">
      <span>
        {showAction && actionText[action]}
        {label}
        {value.disableQueued && ' · 关闭已排队'}
      </span>
      <span>
        {step}/{total}
      </span>
      <progress aria-label={label} value={step} max={total} />
    </div>
  )
}
function Issue({ row }: { row: DailyRow }) {
  const notify = (message: string) => useToastStore.getState().show(message, 'info')
  const install = async () => {
    const windows = /^[a-z]:/i.test(row.ref.path)
    const cmd = windows
      ? 'winget install --id GitHub.cli'
      : row.ref.path.startsWith('/Users/')
        ? 'brew install gh'
        : 'sudo apt install gh'
    await navigator.clipboard.writeText(cmd)
    notify('已复制安装命令，请到 ' + location(row.ref) + ' 执行')
  }
  if (row.status === '运行中') return <span role="status">运行中</span>
  if (!row.error) return null
  return (
    <div role="alert">
      {row.error.startsWith('gh-missing') ? (
        <>
          {location(row.ref)} 未安装 GitHub CLI (gh){' '}
          <button type="button" onClick={() => void install()}>
            复制安装命令
          </button>
        </>
      ) : /^gh(?:：|$)/.test(row.error) ? (
        <>
          「{location(row.ref)}」尚未登录 GitHub (gh)，登录后即可开启汇报。{' '}
          <button type="button" onClick={() => void login(row.ref).then(notify)}>
            去登录
          </button>
        </>
      ) : (
        row.error
      )}
    </div>
  )
}
function ExecutionSession({ row }: { row: DailyRow }) {
  const [transcript, set] = useState('')
  const { ref, sessionId } = row
  if (!sessionId || ref.kind !== 'remote') return null
  const read = async () => {
    set('读取中…')
    try {
      const lines: string[] = []
      if (ref.transport === 'codexhost') {
        const result = await window.cclinkStudio.codexHostWorkspace.readSession({
          sessionId,
          recent: true,
        })
        if (
          !result.success ||
          result.value.session.machineId !== ref.endpointId ||
          result.value.session.id !== sessionId
        )
          throw Error()
        for (const turn of result.value.turns) {
          for (const item of turn.items) {
            if (item.kind === 'assistant') lines.push(item.text)
            if (item.kind === 'command' && (item.exitCode || item.status === 'failed'))
              lines.push(
                '命令失败（' + (item.exitCode ?? item.status) + '） ' + cleanError(item.output),
              )
            if (item.kind === 'other' && item.status === 'failed')
              lines.push(cleanError(item.label + ' ' + (item.detail ?? '')))
          }
          if (turn.error) lines.push(cleanError(turn.error))
          if (turn.state === 'failed' || turn.state === 'interrupted')
            lines.push(turn.state === 'failed' ? '执行失败' : '已中断')
        }
      } else {
        for (const item of await window.cclinkStudio.cclink.listMessages(sessionId, ref)) {
          if (item.type === 'agentText' || item.type === 'system') lines.push(item.content)
          if (item.type === 'agentTool' && item.tool.error)
            lines.push(cleanError(item.tool.name + ' · ' + item.tool.error))
        }
      }
      set(lines.join('\n\n') || row.error || '暂无执行记录')
    } catch {
      set('无法读取执行会话，请检查主机连接。')
    }
  }
  return (
    <div>
      <button type="button" onClick={() => (transcript ? set('') : void read())}>
        {transcript ? '收起执行会话' : '查看执行会话'}
      </button>
      {transcript && <article>{transcript}</article>}
    </div>
  )
}
const Preview = memo(
  function Preview({ target }: { target: ProjectRef }) {
    const [data, set] = useState<DailyRow>()
    useEffect(() => {
      let live = true
      call({ action: 'preview', ref: target })
        .then(([r]) => {
          if (live) set(r)
        })
        .catch(() => {
          if (live) set({ ref: target, error: '读取失败' })
        })
      return () => {
        live = false
      }
    }, [target])
    return (
      <article>
        {data?.error ||
          data?.body?.replace(/!\[.*?\]\(assets\/[^)]+\)/g, '').trim() ||
          (data ? '暂无已生成的日报' : '读取中…')}
        {data?.images?.map((src) => (
          <img src={src} key={src.slice(-120)} alt="项目进展" />
        ))}
      </article>
    )
  },
  (a, b) => sameWorkspaceIdentity(a.target, b.target) && a.target.path === b.target.path,
)
export function DailyReportCard({ target }: { target: ProjectRef }) {
  return (
    <ReportEditor key={JSON.stringify([workspaceRefKey(target), target.path])} target={target} />
  )
}
const editorTarget = (row: DailyRow) => row.progress?.target ?? row.failedTarget ?? row.config
function ReportEditor({ target: ref }: { target: ProjectRef }) {
  const repoDirty = useRef(false),
    projectIdDirty = useRef(false),
    submitted = useRef(false)
  async function openReport() {
    try {
      const { openResearchBoard } = await import('../project-hub/navigation')
      if (await openResearchBoard()) {
        const { useAppPageStore } = await import('../../stores/app-page-store')
        useAppPageStore.setState({ hubReportTarget: workspaceRefKey(ref)! })
        return
      }
    } catch {
      /* The hub may not yet have a workspace. */
    }
    useToastStore.getState().show('请先在「项目管理」连接私有汇报仓库', 'info')
  }
  const [row, setRow] = useState<DailyRow>({ ref }),
    [repo, setRepo] = useState(''),
    [projectId, setProjectId] = useState(''),
    [matched, setMatched] = useState<{ repo: string; projectId: string }>(),
    [matching, setMatching] = useState(false),
    [editing, setEditing] = useState(false),
    [loaded, setLoaded] = useState(false),
    [pending, setPending] = useState<Exclude<DailyProgress['action'], 'run'>>(),
    [runPending, setRunPending] = useState(false)
  const reporting = row.progress?.action === 'run' || runPending
  const action = row.progress?.disableQueued ? 'disable' : (pending ?? row.progress?.action)
  const busy = !!action || reporting
  const config = row.config,
    trimmedRepo = repo.trim(),
    trimmedProjectId = projectId.trim(),
    changed = trimmedRepo !== (config?.repo ?? '') || trimmedProjectId !== (config?.projectId ?? '')
  const enabled = !!config?.enabled && !changed
  const filled = !!trimmedRepo && !!trimmedProjectId
  const collapsed = loaded && filled && !editing
  const source = busy
    ? ''
    : matching
      ? '正在匹配…'
      : config && !changed
        ? ''
        : matched?.repo === trimmedRepo && matched.projectId === trimmedProjectId
          ? '已自动匹配'
          : !config && trimmedProjectId === suggestProjectId(ref)
            ? '按目录名预填'
            : '修改未保存'
  useEffect(() => {
    if (!window.cclinkStudio.dailyReport) return
    let live = true,
      updated = false
    const dispose = window.cclinkStudio.dailyReport.onDailyReportChanged?.((next) => {
      if (!live || !sameWorkspaceIdentity(next.ref, ref) || next.ref.path !== ref.path) return
      const target = editorTarget(next)
      if (!next.progress && !target) {
        if (next.error || updated) setRow(next)
        return
      }
      updated = true
      setRow(next)
      setLoaded(true)
      setMatching(false)
      if (target && !repoDirty.current) setRepo(target.repo)
      if (target && !projectIdDirty.current) setProjectId(target.projectId)
    })
    const untouched = () =>
      live && !updated && !submitted.current && !repoDirty.current && !projectIdDirty.current
    void (async () => {
      const [r] = await call({ action: 'read', ref })
      if (!live || updated || submitted.current) return
      const target = editorTarget(r)
      const defaultRepo = target || r.progress ? '' : await readHubRepository()
      if (!live || updated || submitted.current) return
      setRow(r)
      if (!repoDirty.current) setRepo(target?.repo ?? defaultRepo)
      if (!projectIdDirty.current) setProjectId(target?.projectId ?? suggestProjectId(ref))
      setLoaded(true)
      if (r.progress || target || !defaultRepo || !untouched()) return
      setMatching(true)
      const [found] = await call({ action: 'match', repo: defaultRepo, ref }).catch(() => [])
      if (!found?.match || !untouched()) return
      setProjectId(found.match)
      setMatched({ repo: defaultRepo, projectId: found.match })
    })()
      .catch((error: unknown) => {
        if (live && !updated) {
          setLoaded(true)
          setRow((row) => ({ ...row, error: cleanError(error) }))
        }
      })
      .finally(() => {
        if (live) setMatching(false)
      })
    return () => {
      live = false
      dispose?.()
    }
  }, [ref])
  async function submit(action: 'run' | 'bind' | 'take', retryOff = false) {
    if (action === 'run') setRunPending(true)
    else setPending(action === 'bind' ? (enabled || retryOff ? 'disable' : 'enable') : action)
    submitted.current = true
    try {
      const [result] = await call(
        action === 'bind'
          ? {
              action,
              ref,
              config: {
                version: 1,
                repo: repo.trim(),
                projectId: projectId.trim(),
                enabled: !enabled && !retryOff,
              },
            }
          : action === 'take'
            ? { action, ref, config: config! }
            : { action, ref },
      )
      setRow((current) =>
        action === 'run' &&
        (current.progress?.action === 'disable' || current.config?.enabled === false)
          ? current
          : result,
      )
      if (!result.error && action === 'bind') {
        repoDirty.current = false
        projectIdDirty.current = false
        setRepo(repo.trim())
        setProjectId(projectId.trim())
        setEditing(false)
      }
    } catch (error) {
      setRow((row) => ({ ...row, error: cleanError(error) }))
    } finally {
      if (action === 'run') setRunPending(false)
      else setPending(undefined)
    }
  }
  return (
    <section className="workspace-settings-group dr" aria-label="每日汇报">
      <header>
        <strong>每日汇报</strong>
        <button
          type="button"
          role="switch"
          aria-checked={action === 'enable' || (action !== 'disable' && enabled)}
          aria-busy={action === 'enable' || action === 'disable'}
          title={!filled ? '请先填写私有汇报仓库和项目标识' : undefined}
          disabled={
            !loaded ||
            (busy && !(reporting && enabled && (!action || action === 'run'))) ||
            matching ||
            !filled ||
            (!enabled && !row.failedTarget && !!row.error?.startsWith('不是私有'))
          }
          onClick={() => void submit('bind')}
        >
          {action === 'enable' || action === 'disable'
            ? actionText[action]
            : !loaded
              ? '读取中…'
              : enabled
                ? '已开启（每天 00:00）'
                : config
                  ? '已关闭'
                  : '未开启'}
          <i />
        </button>
      </header>
      {collapsed ? (
        <div className="dr-target">
          <span>
            汇报目标：{trimmedRepo} · {trimmedProjectId}
            {source && `（${source}）`}
          </span>
          <button type="button" disabled={busy} onClick={() => setEditing(true)}>
            修改
          </button>
        </div>
      ) : (
        <div className="dr-fields" onFocus={() => setEditing(true)}>
          <label>
            私有汇报仓库
            <input
              disabled={busy}
              placeholder="例如：owner/hub-repo"
              value={repo}
              onChange={(e) => {
                repoDirty.current = true
                setEditing(true)
                setMatching(false)
                setRepo(e.target.value)
                setRow({ ...row, error: undefined })
              }}
            />
          </label>
          <label>
            项目标识
            <input
              disabled={busy}
              placeholder="例如：cclink-studio（汇报仓里的项目 ID）"
              value={projectId}
              onChange={(e) => {
                projectIdDirty.current = true
                setEditing(true)
                setMatching(false)
                setProjectId(e.target.value)
                setRow({ ...row, error: undefined })
              }}
            />
          </label>
          {loaded && filled && (
            <button type="button" disabled={busy} onClick={() => setEditing(false)}>
              收起
            </button>
          )}
        </div>
      )}
      <p className="dr-hint">
        {!filled
          ? '请先填写私有汇报仓库和项目标识后再开启开关（也可在「项目管理 → 每日汇报 → 批量绑定」一键自动匹配）。'
          : enabled
            ? `每天 00:00 自动评估变更并推送至 report/${trimmedProjectId} 分支。`
            : collapsed
              ? `开启后每天 00:00 自动评估变更并推送至 report/${trimmedProjectId} 分支。`
              : `项目标识对应汇报仓库里的英文 ID，决定推送分支 report/${trimmedProjectId} 与汇总归属；核对无误后点击右上角开关即可开启。`}
      </p>
      {row.progress ? (
        <Progress value={row.progress} />
      ) : (
        !busy && (
          <>
            <Issue row={row} />
            {!enabled && filled && row.error?.startsWith('不是私有') && (
              <button type="button" onClick={() => void submit('bind')}>
                重新检查
              </button>
            )}
            {row.disablePending && row.error && !changed && (
              <button type="button" onClick={() => void submit('bind', true)}>
                重试关闭
              </button>
            )}
            {!row.error && enabled && row.status && <div role="status">{row.status}</div>}
            {row.notice && <div>{row.notice}</div>}
          </>
        )
      )}
      {enabled && (!row.owned || action === 'take') && action !== 'enable' && (
        <div>
          该项目已配置好每日汇报。需要由当前这台电脑每天 00:00 自动触发吗？{' '}
          <button type="button" disabled={busy} onClick={() => void submit('take')}>
            {action === 'take' ? actionText.take : '由本机定时触发'}
          </button>
        </div>
      )}
      <footer>
        <span>上次汇报：{time(row)}</span>
        <button
          type="button"
          disabled={!config || changed || busy}
          onClick={() => void openReport()}
        >
          查看日报
        </button>
        <button
          type="button"
          className="dr-primary"
          disabled={busy || !enabled || !row.owned}
          onClick={() => void submit('run')}
        >
          {reporting ? actionText.run : '立即汇报'}
        </button>
      </footer>
      {!busy && <ExecutionSession key={row.sessionId} row={row} />}
    </section>
  )
}
export function DailyReports({ initial }: { initial?: string } = {}) {
  const [rows, setRows] = useState<DailyRow[]>([]),
    [batch, setBatch] = useState(false),
    [repo, setRepo] = useState(''),
    [chosen, setChosen] = useState<string[]>([]),
    [selected, setSelected] = useState(initial),
    [batchBusy, setBatchBusy] = useState(false),
    [submitting, setSubmitting] = useState<string[]>([]),
    [error, setError] = useState('')
  const detail = rows.find((r) => key(r) === selected)
  async function list() {
    const data = await call({ action: 'list' })
    setRows(data)
    setError(data.warning ?? '')
    setRepo(data[0]?.config?.repo ?? '')
    setBatch(false)
  }
  useEffect(() => {
    if (batch)
      return window.cclinkStudio.dailyReport.onDailyReportChanged?.((next) => {
        setRows((current) =>
          current.map((row) =>
            key(row) === key(next)
              ? { ...row, progress: next.progress, error: next.error, sessionId: next.sessionId }
              : row,
          ),
        )
      })
    let live = true,
      loading = true,
      version = 0
    const refresh = () => {
      const generation = ++version
      void Promise.all([call({ action: 'list' }), readHubRepository()])
        .then(([data, defaultRepo]) => {
          if (!live || version !== generation) return
          loading = false
          setRows(data)
          setError(data.warning ?? '')
          setRepo((prev) => prev || data[0]?.config?.repo || defaultRepo)
        })
        .catch((error: unknown) => {
          if (live) setError(cleanError(error))
        })
    }
    const dispose = window.cclinkStudio.dailyReport.onDailyReportChanged?.((next) => {
      if (!next || loading) return refresh()
      setRows((current) => {
        if (current.some((row) => key(row) === key(next)))
          return current.map((row) => (key(row) === key(next) ? next : row))
        return next.config || next.progress ? [...current, next] : current
      })
    })
    refresh()
    return () => {
      live = false
      dispose?.()
    }
  }, [batch])
  async function perform(work: () => Promise<void>) {
    setBatchBusy(true)
    setError('')
    try {
      await work()
    } catch (error) {
      setError(cleanError(error))
    } finally {
      setBatchBusy(false)
    }
  }
  async function run(row: DailyRow) {
    const id = key(row)
    setSubmitting((ids) => [...ids, id])
    try {
      const [result] = await call({ action: 'run', ref: row.ref })
      setSelected((current) => (current === selected ? id : current))
      setRows((current) =>
        current.map((x) =>
          key(x) === id &&
          !x.match &&
          x.progress?.action !== 'disable' &&
          x.config?.enabled !== false
            ? result
            : x,
        ),
      )
    } catch (error) {
      setRows((current) =>
        current.map((x) => (key(x) === id ? { ...x, error: cleanError(error) } : x)),
      )
    } finally {
      setSubmitting((ids) => ids.filter((x) => x !== id))
    }
  }
  async function match() {
    const result = await call({ action: 'match', repo: repo.trim() })
    setRows(result)
    setChosen(result.filter((r) => r.match).map(key))
  }
  async function bind() {
    const targets = rows.filter((row) => chosen.includes(key(row)) && row.match?.trim())
    const result = await Promise.allSettled(
      targets.map(
        async (row) =>
          (
            await call({
              action: 'bind',
              ref: row.ref,
              config: {
                version: 1,
                repo: repo.trim(),
                projectId: row.match!.trim(),
                enabled: true,
              },
            })
          )[0],
      ),
    )
    const failed = result.flatMap<DailyRow>((item, i) => {
      const row = targets[i]
      if (item.status === 'rejected') return [{ ...row, error: cleanError(item.reason) }]
      return item.value.error ? [{ ...row, ...item.value, match: row.match }] : []
    })
    if (failed.length) {
      setRows(failed)
      setChosen([])
    } else await list()
  }
  return (
    <div className="hub-view dr">
      <header>
        <h3>{batch ? '批量绑定' : '每日汇报'}</h3>
        {batch ? (
          <button disabled={batchBusy} onClick={() => void list()}>
            返回
          </button>
        ) : (
          <>
            <span>{[...new Set(rows.map((r) => r.config?.repo))].join(' · ')}</span>
            <button
              onClick={() => {
                setBatch(true)
                setSelected(undefined)
                setRows([])
                setChosen([])
              }}
            >
              批量绑定…
            </button>
          </>
        )}
      </header>
      {batch && (
        <footer>
          <label>
            私有汇报仓库{' '}
            <input
              disabled={batchBusy}
              placeholder="例如：owner/hub-repo"
              value={repo}
              onChange={(e) => {
                setRepo(e.target.value)
                setRows([])
                setChosen([])
              }}
            />
          </label>
          <button disabled={batchBusy || !repo.trim()} onClick={() => void perform(match)}>
            匹配项目
          </button>
          <button
            className="dr-primary"
            disabled={
              batchBusy || !chosen.length || rows.some((r) => r.progress && chosen.includes(key(r)))
            }
            onClick={() => void perform(bind)}
          >
            绑定并开启
          </button>
        </footer>
      )}
      {error && <div role="alert">{error}</div>}
      <table>
        <thead>
          <tr>
            {['项目', '位置', batch ? '项目标识' : '上次汇报', '状态', ''].map((x) => (
              <th key={x}>{x}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={key(row)}
              aria-selected={selected === key(row)}
              onClick={() => {
                if (!batch) setSelected(key(row))
              }}
            >
              <td>
                {batch && (
                  <input
                    type="checkbox"
                    disabled={!row.match?.trim() || !!row.progress || batchBusy}
                    checked={chosen.includes(key(row))}
                    onChange={(e) =>
                      setChosen(
                        e.target.checked
                          ? [...chosen, key(row)]
                          : chosen.filter((k) => k !== key(row)),
                      )
                    }
                  />
                )}
                {name(row.ref)}
              </td>
              <td>{location(row.ref)}</td>
              <td>
                {batch ? (
                  <input
                    aria-label={name(row.ref) + ' 项目标识'}
                    value={row.match ?? ''}
                    disabled={batchBusy || !!row.progress}
                    placeholder="请手填项目标识"
                    onChange={(e) => {
                      const value = e.target.value
                      setRows((rows) =>
                        rows.map((r) =>
                          key(r) === key(row) ? { ...r, match: value, error: undefined } : r,
                        ),
                      )
                      if (!value.trim()) setChosen((ids) => ids.filter((id) => id !== key(row)))
                    }}
                  />
                ) : (
                  time(row)
                )}
              </td>
              <td>
                {row.progress ? (
                  <Progress value={row.progress} showAction />
                ) : batch ? (
                  row.error ? (
                    <Issue row={row} />
                  ) : row.match?.trim() ? (
                    '就绪'
                  ) : (
                    row.notice || '未匹配，请手填项目标识'
                  )
                ) : row.error && row.status !== '配置已丢失' ? (
                  <Issue row={row} />
                ) : (
                  <span title={row.error}>
                    {row.notice ||
                      (row.config?.enabled === false ? '已关闭' : row.status || '已开启')}
                  </span>
                )}
              </td>
              <td>
                {batch && <ExecutionSession row={row} />}
                {!batch && (
                  <button
                    disabled={!row.owned || !!row.progress || submitting.includes(key(row))}
                    onClick={(e) => {
                      e.stopPropagation()
                      void run(row)
                    }}
                  >
                    {row.progress?.action === 'run' || submitting.includes(key(row))
                      ? actionText.run
                      : '立即汇报'}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {detail &&
        (detail.config ? (
          <Preview
            key={JSON.stringify([
              key(detail),
              detail.config,
              detail.reportedAt,
              detail.status,
              detail.error,
            ])}
            target={detail.ref}
          />
        ) : (
          !detail.progress &&
          detail.status === '配置已丢失' && (
            <article>汇报配置已丢失，请到项目设置重新绑定。</article>
          )
        ))}
      {detail && !detail.progress && <ExecutionSession key={detail.sessionId} row={detail} />}
    </div>
  )
}
