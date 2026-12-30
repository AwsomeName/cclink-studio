import { useToastStore } from '../../components/common/Toast'
import { memo, useEffect, useState, useRef } from 'react'
import type { DailyCommand, DailyRow } from '@shared/daily-report'
import { sameWorkspaceIdentity, workspaceRefKey, type ProjectRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-state'
import './daily-report.css'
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
  if (!row.error) return null
  return (
    <div role="alert">
      {row.error === 'gh-missing' ? (
        <>
          {location(row.ref)} 未安装 GitHub CLI (gh){' '}
          <button type="button" onClick={() => void install()}>
            复制安装命令
          </button>
        </>
      ) : row.error === 'gh' ? (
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
  const { ref, sessionId, status } = row
  if (!sessionId || ref.kind !== 'remote' || !['失败', '结果待核对'].includes(status ?? ''))
    return null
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
          for (const item of turn.items) if (item.kind === 'assistant') lines.push(item.text)
          if (turn.state === 'failed' || turn.state === 'interrupted')
            lines.push(turn.state === 'failed' ? '执行失败' : '已中断')
        }
      } else {
        for (const item of await window.cclinkStudio.cclink.listMessages(sessionId, ref)) {
          if (item.type === 'agentText' || item.type === 'system') lines.push(item.content)
          if (item.type === 'agentTool' && item.tool.error)
            lines.push(item.tool.name + ' · ' + item.tool.error)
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
    [busy, setBusy] = useState(false)
  const config = row.config,
    trimmedRepo = repo.trim(),
    trimmedProjectId = projectId.trim(),
    changed = trimmedRepo !== (config?.repo ?? '') || trimmedProjectId !== (config?.projectId ?? '')
  const enabled = !!config?.enabled && !changed
  const filled = !!trimmedRepo && !!trimmedProjectId
  const collapsed = loaded && filled && !editing
  const source = matching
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
    let live = true
    const untouched = () =>
      live && !submitted.current && !repoDirty.current && !projectIdDirty.current
    void (async () => {
      const [[r], defaultRepo] = await Promise.all([
        call({ action: 'read', ref }),
        readHubRepository(),
      ])
      if (!live || submitted.current) return
      setRow(r)
      if (!repoDirty.current) setRepo(r.config?.repo ?? defaultRepo)
      if (!projectIdDirty.current) setProjectId(r.config?.projectId ?? suggestProjectId(ref))
      setLoaded(true)
      if (r.config || !defaultRepo || !untouched()) return
      setMatching(true)
      const [found] = await call({ action: 'match', repo: defaultRepo, ref })
      if (!found?.match || !untouched()) return
      setProjectId(found.match)
      setMatched({ repo: defaultRepo, projectId: found.match })
    })()
      .catch(() => {})
      .finally(() => {
        if (live) setMatching(false)
      })
    return () => {
      live = false
    }
  }, [ref])
  async function submit(action: 'run' | 'bind' | 'take') {
    setBusy(true)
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
                enabled: !enabled,
              },
            }
          : action === 'take'
            ? { action, ref, config: config! }
            : { action, ref },
      )
      setRow(result)
      if (!result.error && action === 'bind') {
        setRepo(repo.trim())
        setProjectId(projectId.trim())
        setEditing(false)
      }
    } catch {
      setRow({ ...row, error: '请检查仓库名称与项目标识' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="workspace-settings-group dr" aria-label="每日汇报">
      <header>
        <strong>每日汇报</strong>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          title={!filled ? '请先填写私有汇报仓库和项目标识' : undefined}
          disabled={busy || matching || !filled || (!enabled && row.error?.startsWith('不是私有'))}
          onClick={() => void submit('bind')}
        >
          {enabled ? '已开启（每天 00:00）' : config ? '已关闭' : '未开启'}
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
      <Issue row={row} />
      {row.notice && <div>{row.notice}</div>}
      {enabled && !row.owned && (
        <div>
          该项目已配置好每日汇报。需要由当前这台电脑每天 00:00 自动触发吗？{' '}
          <button type="button" disabled={busy} onClick={() => void submit('take')}>
            由本机定时触发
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
          {busy ? '处理中…' : '立即汇报'}
        </button>
      </footer>
      <ExecutionSession key={row.sessionId} row={row} />
    </section>
  )
}
export function DailyReports({ initial }: { initial?: string } = {}) {
  const [rows, setRows] = useState<DailyRow[]>([]),
    [batch, setBatch] = useState(false),
    [repo, setRepo] = useState(''),
    [chosen, setChosen] = useState<string[]>([]),
    [selected, setSelected] = useState(initial),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const detail = rows.find((r) => key(r) === selected)
  async function list() {
    const data = await call({ action: 'list' })
    setRows(data)
    setRepo(data[0]?.config?.repo ?? '')
    setBatch(false)
  }
  useEffect(() => {
    if (batch) return
    let live = true,
      version = 0
    const refresh = () => {
      const generation = ++version
      void Promise.all([call({ action: 'list' }), readHubRepository()])
        .then(([data, defaultRepo]) => {
          if (!live || version !== generation) return
          setRows(data)
          setRepo((prev) => prev || data[0]?.config?.repo || defaultRepo)
        })
        .catch(() => {
          if (live) setError('读取汇报列表失败')
        })
    }
    const dispose = window.cclinkStudio.dailyReport.onDailyReportChanged?.(refresh)
    refresh()
    return () => {
      live = false
      dispose?.()
    }
  }, [batch])
  async function perform(work: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch {
      setError('请检查仓库名称与访问权限')
    } finally {
      setBusy(false)
    }
  }
  async function match() {
    const result = await call({ action: 'match', repo })
    setRows(result)
    setChosen(result.filter((r) => r.match).map(key))
  }
  async function bind() {
    const result = await Promise.all(
      rows
        .filter((r) => chosen.includes(key(r)) && r.match)
        .map(
          async (r) =>
            (
              await call({
                action: 'bind',
                ref: r.ref,
                config: { version: 1, repo, projectId: r.match!, enabled: true },
              })
            )[0],
        ),
    )
    const failed = result.filter((r) => r.error)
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
          <button onClick={() => void list()}>返回</button>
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
              disabled={busy}
              placeholder="例如：owner/hub-repo"
              value={repo}
              onChange={(e) => {
                setRepo(e.target.value)
                setRows([])
                setChosen([])
              }}
            />
          </label>
          <button disabled={busy || !repo} onClick={() => void perform(match)}>
            匹配项目
          </button>
          <button
            className="dr-primary"
            disabled={busy || !chosen.length}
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
                    disabled={!row.match || busy}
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
              <td>{batch ? row.match || '—' : time(row)}</td>
              <td>
                {batch ? (
                  row.error ? (
                    <Issue row={row} />
                  ) : row.match ? (
                    '就绪'
                  ) : (
                    '未匹配'
                  )
                ) : row.error && row.status !== '配置已丢失' ? (
                  <Issue row={row} />
                ) : (
                  <span title={row.error}>{row.status || '—'}</span>
                )}
              </td>
              <td>
                {!batch && (
                  <button
                    disabled={!row.owned || busy}
                    onClick={(e) => {
                      e.stopPropagation()
                      void perform(async () => {
                        const [r] = await call({ action: 'run', ref: row.ref })
                        setRows((current) => current.map((x) => (key(x) === key(row) ? r : x)))
                        setSelected(key(r))
                      })
                    }}
                  >
                    立即汇报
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
          <article>汇报配置已丢失，请到项目设置重新绑定。</article>
        ))}
      {detail && <ExecutionSession key={detail.sessionId} row={detail} />}
    </div>
  )
}
