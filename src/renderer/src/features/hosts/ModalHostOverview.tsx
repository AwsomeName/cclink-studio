import { useEffect, useState } from 'react'
import {
  MODAL_HOST,
  MODAL_TITLE,
  estimateModalGpu,
  type ModalJob,
  type ModalSnapshot,
} from '@shared/modal-compute'
import { useToastStore } from '../../components/common/Toast'
import { currentTabWorkspace } from '../../stores/tab-store'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { useHostProjects } from './host-entries'
import { hostErrorText } from './hosts-store'
import { ComputeJobs, ComputeMetrics, useTime, type ComputeActions } from './ComputeJobs'
import { ModalTaskDialog, type ModalDraft } from './ModalTaskDialog'
import {
  modal,
  modalSummary,
  needsCheck,
  pendingResult,
  rememberModalTarget,
  selectModalTarget,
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

async function billing() {
  const result = await openDefaultBrowserTab(currentTabWorkspace(), {
    initialUrl: 'https://modal.com/settings/usage',
    title: 'Modal 账单',
  })
  if (!result.tabId) throw Error(result.error ?? '未打开 Modal 账单')
}

export function ModalHostOverview({ busy, run }: ComputeActions) {
  const projects = useHostProjects({ local: true }).filter(
    (project) => project.open && project.ref.kind === 'local',
  )
  const target = useModalTarget()
  const state = useModalSnapshot()
  const unavailable = useModalView((s) => s.unavailable)
  const workspaceId = projects.find((p) => p.path === target.workspaceId)?.path
  const onlyProject = projects.length === 1 ? projects[0].path : undefined
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<ModalDraft>()
  const [selected, setSelected] = useState<string>()
  const profile = target.profile ?? state?.profile
  const ready =
    !!workspaceId && !!profile && !!state?.ready && state.profile === profile && !unavailable
  const disabled = busy || checking
  useEffect(() => {
    if (ready && workspaceId && profile) rememberModalTarget(workspaceId, profile)
  }, [ready, workspaceId, profile])
  useEffect(() => {
    if (!target.workspaceId && onlyProject) selectModalTarget(onlyProject, target.profile)
  }, [onlyProject, target])
  useEffect(() => {
    if (!workspaceId) {
      setDraft(undefined)
      setChecking(false)
      return
    }
    let alive = true
    setChecking(true)
    setError('')
    setSelected(undefined)
    void modal({
      action: 'refresh',
      workspaceId,
      profile: target.profile ?? useModalView.getState().snapshot?.profile,
    })
      .catch((e) => {
        if (alive) setError(hostErrorText(e))
      })
      .finally(() => {
        if (alive) setChecking(false)
      })
    return () => {
      alive = false
    }
  }, [target, workspaceId])

  function change(path: string, nextProfile?: string) {
    setDraft(undefined)
    setError('')
    selectModalTarget(path || undefined, nextProfile)
  }
  function create(source?: ModalJob, cache?: string) {
    if (!ready || !workspaceId || !profile || !state) return
    setDraft({
      workspaceId,
      profile,
      account: state.account,
      accountRevision: state.accountRevision,
      environment: state.environment,
      source,
      cache,
    })
  }
  function refresh() {
    setError('')
    run(async () => {
      try {
        await modal({ action: 'refresh', workspaceId, profile })
      } catch (e) {
        setError(hostErrorText(e))
      }
    })
  }
  const message = unavailable || error || state?.diagnostic
  return (
    <>
      <header className="hosts-hero">
        <div>
          <h1>{MODAL_TITLE}</h1>
          <p className={ready ? 'hosts-ok' : 'hosts-warn'} role="status">
            {!workspaceId
              ? '请选择本地项目'
              : checking
                ? '正在核实工作区与任务…'
                : ready
                  ? '● 已验证'
                  : '工作区待核实'}
            {workspaceId && state?.account && ' · ' + state.account}
            {workspaceId && state?.environment && ' · ' + state.environment}
          </p>
        </div>
        <div className="hosts-buttons">
          <button
            className="hosts-btn primary"
            disabled={!ready || disabled}
            onClick={() => create()}
          >
            ＋ 新建任务
          </button>
          <button className="hosts-btn" disabled={!workspaceId || disabled} onClick={refresh}>
            重新检测
          </button>
        </div>
      </header>
      <section className="hosts-card">
        <div className="hosts-form">
          <label>
            本地项目
            <select
              value={workspaceId ?? ''}
              disabled={busy || !projects.length}
              onChange={(e) => change(e.target.value, profile)}
            >
              <option value="" disabled>
                请选择已打开的本地项目
              </option>
              {projects.map((p) => (
                <option key={p.path} value={p.path}>
                  {p.name} · {p.path}
                </option>
              ))}
            </select>
          </label>
          <label>
            计费工作区（Modal CLI 配置）
            <select
              value={profile ?? ''}
              disabled={!workspaceId || busy || !state?.profiles.length}
              onChange={(e) => change(workspaceId!, e.target.value)}
            >
              {!state?.profiles.includes(profile ?? '') && (
                <option disabled value={profile ?? ''}>
                  {profile || '待验证'}
                </option>
              )}
              {state?.profiles.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {!workspaceId && (
          <p className="hosts-muted">
            {target.workspaceId
              ? '请重新打开原项目或选择其他本地项目。'
              : '先打开并选择本地项目，再核对计费工作区。'}
          </p>
        )}
        {workspaceId && message && (
          <p role="alert" className="hosts-error">
            {message}
          </p>
        )}
        <div className="colab-row">
          <small className="hosts-muted">
            套餐赠额和已确认用量未知，费用以平台账单为准。
            <br />
            个人和共享工作区均使用本机配置。接受邀请并配置后，请重新检测。共享成员可能访问上传的数据。
          </small>
          <button className="hosts-link" disabled={disabled} onClick={() => run(billing)}>
            查看 Modal 账单
          </button>
        </div>
      </section>
      {workspaceId && state && (ready || !!state.jobs.length) && (
        <ModalTasks
          {...{ state, workspaceId, ready, run, create, selected, setSelected }}
          busy={disabled}
        />
      )}
      {draft && draft.workspaceId === workspaceId && state && (
        <ModalTaskDialog
          {...{ draft, state, busy, run }}
          close={(id) => {
            setDraft(undefined)
            if (id) setSelected(id)
          }}
        />
      )}
    </>
  )
}

function ModalTasks({
  state,
  workspaceId,
  ready,
  busy,
  run,
  create,
  selected,
  setSelected,
}: ComputeActions & {
  state: ModalSnapshot
  workspaceId: string
  ready: boolean
  create: (source?: ModalJob, cache?: string) => void
  selected?: string
  setSelected: (id: string) => void
}) {
  const { jobs } = state
  const job = jobs.find((j) => j.id === selected) ?? jobs[0]
  const now = useTime(ready && jobs.some((j) => j.status === 'running'))
  const volumes = jobs.filter((j) => !j.cleaned && !j.unsubmitted)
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
          workspaceId,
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
      await modal({ action, workspaceId, profile: item.profile, id: item.id })
    } finally {
      setPending(undefined)
    }
  }
  return (
    <>
      <ComputeMetrics
        values={{
          活跃任务:
            ready && !jobs.some(needsCheck) ? jobs.filter((j) => !j.released).length : '待核实',
          剩余额度: '未知',
          待取回结果: jobs.filter(pendingResult).length,
          持久化缓存: volumes.filter((j) => j.cacheReady).length + ' 项',
        }}
      />
      <section className="hosts-card colab-audit modal-jobs">
        <h2>
          GPU 短任务列表 <small>点击脚本查看详情和日志</small>
        </h2>
        {pending && (
          <p role="status" className="hosts-warn">
            {pending}
          </p>
        )}
        <ComputeJobs
          jobs={jobs}
          now={ready ? now : undefined}
          column="GPU 估算"
          value={(j) => (
            <>
              ${estimateModalGpu(j.gpu, j.minutes).toFixed(4)}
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
                    disabled={blocked}
                    onClick={() => run(() => operate('fetch', job))}
                  >
                    {job.error ? '重试取回' : '取回结果'}
                  </button>
                )}
                {job.released && !job.fetched && !pendingResult(job) && (
                  <button
                    className="hosts-btn"
                    disabled={blocked}
                    onClick={() => create(job, job.cacheReady && !job.cleaned ? job.id : undefined)}
                  >
                    {job.cacheReady && !job.cleaned ? '复用缓存重跑' : '从头重跑'}
                  </button>
                )}
              </div>
            </div>
            <dl>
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
                <b>{item.script}</b> · {item.cacheReady ? '缓存可用' : statusText[item.status]}
                <br />
                <small className="hosts-muted">
                  {item.id} {lock}
                </small>
              </div>
              {item.cacheReady && item.released && (
                <button
                  className="hosts-btn"
                  disabled={blocked}
                  onClick={() => create(undefined, item.id)}
                >
                  复用至新任务
                </button>
              )}
              <button
                className="hosts-btn danger"
                disabled={blocked || !!lock}
                onClick={() => run(() => operate('clean', item))}
              >
                清理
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
