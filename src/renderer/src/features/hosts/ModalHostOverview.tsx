import { useEffect, useState } from 'react'
import {
  MODAL_HOST,
  MODAL_TITLE,
  estimateModalGpu,
  type ModalJob,
  type ModalSnapshot,
} from '@shared/modal-compute'
import { useToastStore } from '../../components/common/Toast'
import { ModalSettings } from './ModalSettings'
import { useHostProjects, type HostProject } from './host-entries'
import { hostErrorText } from './hosts-store'
import { ComputeJobs, ComputeMetrics, useTime, type ComputeActions } from './ComputeJobs'
import { ModalTaskDialog, type ModalDraft } from './ModalTaskDialog'
import {
  modal,
  modalSummary,
  needsCheck,
  pendingResult,
  restoreModalTarget,
  useModalSnapshot,
  useModalTarget,
  useModalView,
  watchModal,
} from './modal-view'
import { openHostOverview } from './navigation'
import './modal-compute.css'

const statusText = {
  submitting: '提交中',
  running: '执行中',
  succeeded: '脚本成功',
  failed: '失败',
  stopped: '已停止',
  interrupted: '已中断',
  unknown: '状态待核实',
}
function JobStatus({ job, ready }: { job: ModalJob; ready: boolean }) {
  return (
    <>
      {!ready && !job.released && '上次记录 · '}
      {statusText[job.status]} ·{' '}
      {job.unsubmitted ? (
        '未启动 GPU'
      ) : job.released ? (
        'GPU 已释放'
      ) : !ready || needsCheck(job) ? (
        <span className="hosts-warn">释放待核实，可能仍在计费</span>
      ) : (
        'GPU 使用中'
      )}
      {job.fetched ? ' · 已取回并校验' : pendingResult(job) ? ' · 待取回' : null}
      {job.error && <div className="hosts-error">{job.error}</div>}
    </>
  )
}

export function ModalHostOverview({ busy, run }: ComputeActions) {
  const projects = useHostProjects({ local: true }).filter((p) => p.open && p.ref.kind === 'local')
  const target = useModalTarget()
  const state = useModalSnapshot()
  const unavailable = useModalView((s) => s.unavailable)
  const [checking, setChecking] = useState(false)
  const [draft, setDraft] = useState<ModalDraft>()
  const [selected, setSelected] = useState<string>()
  const [filter, setFilter] = useState('')
  const ready = !!state?.ready && !!state.profile
  const disabled = busy || checking
  useEffect(() => {
    let alive = true
    setChecking(true)
    setSelected(undefined)
    setFilter('')
    void modal({
      action: 'refresh',
      profile: useModalView.getState().snapshot?.profile ?? target.profile,
    })
      .catch(() => {}) // snapshot carries the diagnostic, including CLI failures
      .finally(() => {
        if (alive) setChecking(false)
      })
    return () => {
      alive = false
    }
  }, [target])
  function create(source?: ModalJob, cache?: string) {
    if (!ready || !state?.profile) return
    const last = restoreModalTarget().workspaceId
    const workspaceId =
      source?.workspaceId ??
      projects.find((p) => p.path === last)?.path ??
      (projects.length === 1 ? projects[0].path : '')
    setDraft({
      workspaceId,
      profile: state.profile,
      account: state.account,
      accountRevision: state.accountRevision,
      environment: state.environment,
      source,
      cache,
      guardrail: state.config.guardrail,
    })
  }
  const jobs = state?.jobs ?? []
  const volumes = jobs.filter((j) => !j.cleaned && !j.unsubmitted)
  const total = jobs.reduce(
    (sum, j) => sum + (j.unsubmitted ? 0 : estimateModalGpu(j.gpu, j.minutes)),
    0,
  )
  const version = state?.cliVersion ? ' · CLI v' + state.cliVersion : ''
  return (
    <>
      <header className="hosts-hero">
        <div>
          <h1>{MODAL_TITLE}</h1>
          <p className={ready ? 'hosts-ok' : 'hosts-warn'} role="status">
            {checking
              ? '正在核实工作区与任务…'
              : ready
                ? '● 已就绪 · ' +
                  state.account +
                  ' · ' +
                  state.environment +
                  version +
                  (state.shared === true
                    ? ' · 共享工作区'
                    : state.shared === false
                      ? ' · 个人工作区'
                      : '')
                : state?.cliInstalled === false
                  ? '● 未检测到 Modal CLI'
                  : state?.cliInstalled
                    ? '请登录或指定默认计费工作区' + version
                    : '工作区待核实'}
          </p>
        </div>
        <div className="hosts-buttons">
          <button
            className="hosts-btn primary"
            disabled={!ready || disabled || !!state.configWarning}
            onClick={() => create()}
          >
            ＋ 新建任务
          </button>
          <button
            className="hosts-btn"
            disabled={disabled}
            onClick={() => run(() => modal({ action: 'refresh', profile: state?.profile }))}
          >
            重新检测
          </button>
        </div>
      </header>
      {state?.configWarning && (
        <p className="hosts-warn" role="alert">
          {state.configWarning}
        </p>
      )}
      {(unavailable || state?.diagnostic) && (
        <p className="hosts-error" role="alert">
          {unavailable || state?.diagnostic}
        </p>
      )}
      {state && state.cliInstalled !== undefined && (
        <ModalSettings state={state} run={run} busy={disabled} />
      )}
      <ComputeMetrics
        values={{
          '活跃 GPU 任务':
            ready && !jobs.some(needsCheck) ? jobs.filter((j) => !j.released).length : '待核实',
          待取回结果: state?.profile ? jobs.filter(pendingResult).length : '—',
          云端持久化卷: state?.profile ? volumes.length + ' 项' : '—',
          本机估算累计: state?.profile ? '$' + total.toFixed(2) : '—',
        }}
        hints={{
          '活跃 GPU 任务': '跨全部本地项目',
          待取回结果: '重试取回不会重开 GPU',
          云端持久化卷: '未清理卷可能产生存储费',
          本机估算累计: '仅估算 GPU · 余额以平台账单为准',
        }}
      />
      {state && (ready || jobs.length > 0) && (
        <ModalTasks
          {...{
            state,
            projects,
            ready,
            run,
            create,
            selected,
            setSelected,
            filter,
            setFilter,
            volumes,
          }}
          busy={disabled}
        />
      )}
      {draft && state && (
        <ModalTaskDialog
          {...{ draft, state, projects, busy, run }}
          close={(id) => {
            setDraft(undefined)
            if (id) {
              setSelected(id)
              setFilter('')
            }
          }}
        />
      )}
    </>
  )
}

function ModalTasks({
  state,
  projects,
  ready,
  busy,
  run,
  create,
  selected,
  setSelected,
  filter,
  setFilter,
  volumes,
}: ComputeActions & {
  state: ModalSnapshot
  projects: HostProject[]
  ready: boolean
  create: (source: ModalJob, cache?: string) => void
  selected?: string
  setSelected: (id: string) => void
  filter: string
  setFilter: (path: string) => void
  volumes: ModalJob[]
}) {
  const { jobs } = state
  const paths = new Set([
    ...projects.map((p) => p.path),
    ...jobs.map((j) => j.workspaceId).filter((p): p is string => !!p),
  ])
  const open = (path?: string) => projects.some((p) => p.path === path)
  const projectName = (path?: string) => path?.split('/').at(-1) || path || '未知项目'
  const activeFilter = paths.has(filter) ? filter : ''
  const filtered = jobs.filter((j) => !activeFilter || j.workspaceId === activeFilter)
  const job = filtered.find((j) => j.id === selected) ?? filtered[0]
  const now = useTime(ready && filtered.some((j) => j.status === 'running'))
  const blocked = busy || !ready
  const [pending, setPending] = useState<string>()
  async function operate(action: 'stop' | 'fetch' | 'clean', item: ModalJob) {
    const target = useModalTarget.getState()
    if (action === 'clean') {
      const { response } = await window.cclinkStudio.dialog.showMessageBox({
        type: 'warning',
        title: '清理持久化卷',
        message: '删除该任务的云端文件和缓存？',
        detail: [
          state.account,
          item.profile,
          item.workspaceId,
          item.script,
          item.id,
          '清理后无法从此卷恢复，已取回的本地结果会保留。',
        ]
          .filter(Boolean)
          .join('\n'),
        buttons: ['清理', '取消'],
        cancelId: 1,
        defaultId: 1,
      })
      if (response !== 0) return
    }
    const current = useModalView.getState().snapshot
    if (
      useModalView.getState().unavailable ||
      target !== useModalTarget.getState() ||
      !current?.ready ||
      current.profile !== item.profile ||
      current.account !== state.account ||
      current.accountRevision !== state.accountRevision ||
      current.environment !== state.environment
    )
      throw Error('目标已变化，请重新核对')
    const label = {
      stop: '正在请求停止，等待云端释放回执',
      fetch: '正在取回并校验结果',
      clean: '正在清理云端任务卷',
    }
    setPending(item.id + ' · ' + label[action])
    try {
      await modal({
        action,
        profile: item.profile,
        id: item.id,
        accountRevision: state.accountRevision,
      })
    } finally {
      setPending(undefined)
    }
  }
  return (
    <>
      <section className="hosts-card colab-audit modal-jobs">
        <div className="colab-row">
          <h2>
            GPU 短任务列表 <small>点击脚本查看详情和日志</small>
          </h2>
          <select
            aria-label="按所属项目筛选"
            value={activeFilter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="">全部本地项目（{jobs.length} 条）</option>
            {[...paths].map((path) => (
              <option key={path} value={path}>
                {projectName(path)}
                {open(path) ? '' : '（未打开）'} · {path}（
                {jobs.filter((j) => j.workspaceId === path).length}）
              </option>
            ))}
          </select>
        </div>
        {pending && (
          <p role="status" className="hosts-warn">
            {pending}
          </p>
        )}
        <ComputeJobs
          jobs={filtered}
          project={(j) => (
            <span title={j.workspaceId}>
              {projectName(j.workspaceId)}
              <br />
              <small className={open(j.workspaceId) ? 'hosts-ok' : 'hosts-warn'}>
                {open(j.workspaceId) ? '已打开' : '未打开'}
              </small>
            </span>
          )}
          now={ready ? now : undefined}
          column="GPU 与估算"
          value={(j) => (
            <>
              {j.gpu} · ${estimateModalGpu(j.gpu, j.minutes).toFixed(4)}
              <br />
              最长 {j.minutes} 分钟
            </>
          )}
          status={(j) => <JobStatus job={j} ready={ready} />}
          selected={job?.id}
          select={(j) => setSelected(j.id)}
        />
        {job && (
          <div className="modal-detail">
            <div className="colab-row">
              <b>
                任务详情 · <code>{job.id}</code>
              </b>
              <div className="hosts-buttons">
                {!job.released && (
                  <button
                    className="hosts-btn danger"
                    disabled={blocked || job.status === 'submitting'}
                    onClick={() => run(() => operate('stop', job))}
                  >
                    停止并释放 GPU
                  </button>
                )}
                {job.released && pendingResult(job) && (
                  <button
                    className="hosts-btn primary"
                    disabled={blocked || !open(job.workspaceId)}
                    onClick={() => run(() => operate('fetch', job))}
                  >
                    {!open(job.workspaceId)
                      ? '打开原项目后取回'
                      : job.error
                        ? '重试取回'
                        : '取回结果到项目'}
                  </button>
                )}
                {job.released && (
                  <button
                    className="hosts-btn"
                    disabled={blocked || !!state.configWarning || !open(job.workspaceId)}
                    onClick={() => create(job, job.cacheReady && !job.cleaned ? job.id : undefined)}
                  >
                    {job.cacheReady && !job.cleaned ? '复用缓存重跑' : '再次运行'}
                  </button>
                )}
              </div>
            </div>
            {!open(job.workspaceId) && (
              <p className="hosts-warn">请先打开原项目再取回或重跑，取回结果不会重跑 GPU。</p>
            )}
            <dl>
              <div>
                <dt>所属本地项目</dt>
                <dd>{job.workspaceId}</dd>
              </div>
              <div>
                <dt>计费工作区 · 环境</dt>
                <dd>
                  {state.account ?? job.profile} · {state.environment ?? '未知'}
                </dd>
              </div>
              <div>
                <dt>上传清单</dt>
                <dd>{[job.script, ...(job.uploads ?? [])].join('、')}</dd>
              </div>
              <div>
                <dt>结果目录</dt>
                <dd>
                  <code>{job.output}</code>
                </dd>
              </div>
              <div>
                <dt>产物校验</dt>
                <dd>
                  {job.fetched
                    ? '校验通过 · ' + job.files.length + ' 个文件'
                    : pendingResult(job)
                      ? '待取回，重试不会重开 GPU'
                      : '待确认'}
                </dd>
              </div>
            </dl>
            {job.files.length > 0 && <pre>{job.files.join('\n')}</pre>}
            {job.cleaned && <small className="hosts-muted">云端任务卷已清理</small>}
            <pre aria-label="任务日志">{job.logs || '暂无日志'}</pre>
          </div>
        )}
      </section>
      <section className="hosts-card modal-jobs">
        <h2>
          持久化卷 <small>暂存结果与缓存可能产生存储费</small>
        </h2>
        {!volumes.length && <p className="hosts-muted">暂无待处理的任务卷</p>}
        {volumes.map((item) => {
          const lock = !item.released
            ? '释放前不可清理'
            : pendingResult(item)
              ? '取回结果后可清理'
              : jobs.some((j) => !j.released && j.cache === item.id)
                ? '缓存被引用，暂不可清理'
                : null
          return (
            <div className="colab-row colab-instance" key={item.id}>
              <div>
                <b>{item.script}</b> ·{' '}
                <span title={item.workspaceId}>
                  {projectName(item.workspaceId)}
                  {!open(item.workspaceId) && '（未打开）'}
                </span>{' '}
                · {item.cacheReady ? '缓存可用' : statusText[item.status]}
                <br />
                <small className="hosts-muted">
                  {item.id} {lock}
                </small>
              </div>
              {item.cacheReady && item.released && (
                <button
                  className="hosts-btn"
                  disabled={blocked || !!state.configWarning || !open(item.workspaceId)}
                  title={!open(item.workspaceId) ? '请先打开原项目' : undefined}
                  onClick={() => create(item, item.id)}
                >
                  复用至新任务
                </button>
              )}
              <button
                className="hosts-btn danger"
                disabled={blocked || !!lock}
                onClick={() => run(() => operate('clean', item))}
              >
                清理卷
              </button>
            </div>
          )
        })}
      </section>
    </>
  )
}

export function ModalBadge() {
  const state = useModalSnapshot()
  useEffect(watchModal, [])
  if (!state?.jobs.some((job) => !job.released || pendingResult(job))) return null
  return (
    <button
      className="colab-badge"
      onClick={() =>
        void openHostOverview(MODAL_HOST, MODAL_TITLE).catch((e) =>
          useToastStore.getState().show(hostErrorText(e), 'error'),
        )
      }
    >
      Modal · {modalSummary(state)}
    </button>
  )
}
