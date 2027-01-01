import { useEffect, useState } from 'react'
import type { KaggleJob, KaggleLog, KaggleSnapshot } from '@shared/kaggle-compute'
import { LOCAL_HOST_ID } from '@shared/hosts'
import { copyTextToClipboard } from '../../utils/clipboard'
import { ComputeJobs, ComputeMetrics, useTime, type ComputeActions } from './ComputeJobs'
import { useHostProjects } from './host-entries'
import { openHostTerminal } from './host-terminals'
import { HostDialog } from './HostDialog'
import { KaggleTaskDialog } from './KaggleTaskDialog'
import {
  canResume,
  external,
  hours,
  kaggle,
  kaggleSummary,
  projectName,
  running,
  useKaggleView,
} from './kaggle-view'
import './kaggle-compute.css'

function Logs({ job }: { job: KaggleJob }) {
  const [follow, setFollow] = useState(true)
  const [log, setLog] = useState<KaggleLog>()
  const [error, setError] = useState('')
  const id = job.id,
    live = running(job)
  useEffect(() => {
    const api = window.cclinkStudio.kaggleCompute
    if (!api) return
    let alive = true,
      sequence = 0
    async function read(mode: 'read' | 'follow' | 'snapshot') {
      const seq = ++sequence
      try {
        const result = await api!.request({ action: 'logs', mode, id })
        if (!alive || sequence !== seq) return
        if (!result.ok) throw Error(result.error)
        setLog(result.log)
        setError('')
      } catch (e) {
        if (alive) setError(String(e))
      }
    }
    const off = api.onChanged(() => void read('read'))
    void read(live && follow ? 'follow' : 'read')
    return () => {
      alive = false
      off()
      if (live && follow) void api.request({ action: 'logs', mode: 'stop', id }).catch(() => {})
    }
  }, [live, follow, id])
  return (
    <>
      <div className="colab-row">
        <strong>
          {live ? '实时 SSE 日志' : '持久化日志'} · 已脱敏 · 不可信输出{' '}
          {log?.truncated && '（已截断）'}
        </strong>
        {live && (
          <label>
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
            流式追踪
          </label>
        )}
      </div>
      <pre>{error || log?.text || '暂无日志'}</pre>
    </>
  )
}
function status(j: KaggleJob) {
  const phase = {
    PACKAGING: '校验文件中',
    UPLOADING: '上传临时集',
    DATASET_WAIT: '等待数据集就绪',
    DATASET_UNKNOWN: '数据集待核实',
    PUSHING: '推送中',
    SUBMIT_UNKNOWN: '提交待核实，请勿重推',
    TRACKING: '已提交，等待状态',
    LOCAL_FAILED: '未提交',
    TERMINAL: '已结束',
  }
  const state = {
    RUNNING: '运行中',
    QUEUED: '排队中',
    COMPLETE: '完成',
    ERROR: '运行失败',
    CANCEL_REQUESTED: '取消请求处理中',
    CANCEL_ACKNOWLEDGED: '已取消 · 平台已确认',
  }
  return j.status ? state[j.status] : phase[j.phase]
}
const pending = (j: KaggleJob) =>
  j.status === 'COMPLETE' && !j.kernelDeleted && !!j.outputs && j.pull !== 'fetched'
function quota(b: NonNullable<KaggleSnapshot['quota']>['gpu'] | undefined) {
  return b?.remainingSec == null
    ? '—'
    : b.remainingSec / 3600 === 0
      ? '0 / ' + hours(b.totalSec)
      : (b.remainingSec / 3600).toFixed(2) + ' / ' + hours(b.totalSec)
}
function Setup({ missing, run }: ComputeActions & { missing: boolean }) {
  const commands = missing ? ['uv tool install kaggle', 'kaggle auth login'] : ['kaggle auth login']
  return (
    <section className="hosts-card">
      <h2>{missing ? '安装本机 Kaggle CLI' : '本机 Kaggle CLI 未登录'}</h2>
      <p>推荐 Kaggle 2.2.6，Python 3.11 或更新版本。请在本机终端自行登录。</p>
      {commands.map((cmd) => (
        <div className="colab-row" key={cmd}>
          <code>{cmd}</code>
          <button className="hosts-btn" onClick={() => run(() => copyTextToClipboard(cmd))}>
            复制命令
          </button>
        </div>
      ))}
      <div className="colab-row">
        <button
          className="hosts-btn"
          onClick={() => run(() => openHostTerminal(LOCAL_HOST_ID, '本机'))}
        >
          打开本机终端
        </button>
        <button
          className="hosts-btn"
          onClick={() => run(() => kaggle({ action: 'open-url', page: 'settings' }))}
        >
          打开 Kaggle API 设置页
        </button>
      </div>
      <small className="hosts-muted">
        也可使用 ~/.kaggle/access_token 或旧版 ~/.kaggle/kaggle.json，建议 chmod 600。官方 CLI
        可能缓存和刷新登录。请勿将凭证放入项目或发给 Agent。
      </small>
    </section>
  )
}
export function KaggleHostOverview({ busy, run }: ComputeActions) {
  const { snapshot: s, unavailable } = useKaggleView()
  const projects = useHostProjects({ local: true }).filter((p) => p.open && p.ref.kind === 'local')
  const [filter, setFilter] = useState(''),
    [selected, select] = useState('')
  const [draft, setDraft] = useState<{ source?: KaggleJob; accountKey: string }>()
  const [clean, setClean] = useState<KaggleJob & { accountKey: string }>()
  const [checking, setChecking] = useState(true)
  useEffect(() => {
    let alive = true
    void kaggle({ action: 'refresh' })
      .catch(() => {})
      .finally(() => {
        if (alive) setChecking(false)
      })
    return () => {
      alive = false
    }
  }, [])
  useEffect(() => {
    setFilter('')
    select('')
    setDraft(undefined)
    setClean(undefined)
  }, [s?.accountKey, s?.health])
  const ready = s?.health === 'ready' && !!s.accountKey && !unavailable
  const blocked = busy || checking || !ready
  const jobs = s?.jobs ?? [],
    q = s?.quota
  const active = jobs.filter(running)
  const now = useTime(active.length > 0)
  const filtered = jobs.filter((j) => !filter || filter === j.projectKey)
  const job = filtered.find((j) => j.id === selected) ?? filtered[0]
  const reserved = 'GPU 预留 ' + hours(q?.gpu?.reservedSec) + ' · TPU ' + hours(q?.tpu?.reservedSec)
  const opened = (j: KaggleJob) =>
    j.open && projects.some((p) => p.path === (j.projectId ?? j.workspaceId))
  function actions(j: KaggleJob) {
    return (
      <>
        {canResume(j) && (!j.projectId || j.projectId === j.workspaceId) && (
          <button
            className="hosts-btn"
            disabled={blocked || !opened(j)}
            title={opened(j) ? '' : '需打开原项目'}
            onClick={() => setDraft({ source: j, accountKey: s!.accountKey! })}
          >
            续训
          </button>
        )}
        <button
          className="hosts-btn danger"
          disabled={blocked || !!j.lock}
          title={j.lock}
          onClick={() => setClean({ ...j, accountKey: s!.accountKey! })}
        >
          清理
        </button>
        {j.lock && <small className="hosts-muted">{j.lock}</small>}
      </>
    )
  }
  return (
    <div className="kg">
      <header className="hosts-hero">
        <div>
          <div className="hosts-hero-title">
            <h1>Kaggle GPU</h1>
            <span className="kg-tag">免费配额 · 离线批处理</span>
          </div>
          <p role="status" className={ready ? 'hosts-ok' : 'hosts-warn'}>
            {checking
              ? '正在检测…'
              : ready
                ? '● 已就绪 · @' + s.maskedUser + ' · ' + s.auth
                : kaggleSummary(s)}{' '}
            {s?.version && ' · kaggle v' + s.version + ' · SDK ' + s.sdk}
          </p>
        </div>
        <div className="hosts-hero-title">
          <button
            className="hosts-btn primary"
            disabled={blocked}
            onClick={() => setDraft({ accountKey: s!.accountKey! })}
          >
            ＋ 新建任务
          </button>
          <button
            className="hosts-btn"
            disabled={busy || checking}
            onClick={() => run(() => kaggle({ action: 'refresh' }))}
          >
            重新检测
          </button>
        </div>
      </header>
      {(unavailable || s?.diagnostic) && (
        <p className="hosts-warn">{unavailable || s?.diagnostic}</p>
      )}
      {(s?.health === 'missing' || s?.health === 'auth') && (
        <Setup {...{ busy, run }} missing={s.health === 'missing'} />
      )}
      {ready && external(s) && (
        <p className="hosts-notice warn">
          外部会话可能占用配额 · {reserved}。请检查其他 Notebook 或会话。{' '}
          <button
            className="hosts-link"
            onClick={() => run(() => kaggle({ action: 'open-url', page: 'events' }))}
          >
            在 Kaggle 核查 ↗
          </button>
        </p>
      )}
      {ready && !projects.length && (
        <p className="hosts-notice">
          未打开本地项目，仍可查看账号、配额、任务和日志。新建或取回时请打开项目。
        </p>
      )}
      <ComputeMetrics
        values={{
          '每周剩余 GPU': quota(q?.gpu),
          '活跃任务 / 配额占用': ready ? active.length + ' 运行中' : '—',
          待取回结果: ready ? jobs.filter(pending).length : '—',
          可复用检查点: ready ? jobs.filter(canResume).length : '—',
        }}
        hints={{
          '每周剩余 GPU':
            'TPU ' +
            quota(q?.tpu) +
            (q?.refreshAt ? ' · ' + new Date(q.refreshAt).toLocaleString() + ' 重置' : ''),
          '活跃任务 / 配额占用': reserved,
          待取回结果: '写入新目录，不覆盖旧文件',
          可复用检查点: '云端私有 Kernel Output',
        }}
      />
      {ready && (
        <>
          <section className="hosts-card colab-audit">
            <div className="colab-row">
              <h2>离线 GPU 任务列表</h2>
              <label>
                项目筛选{' '}
                <select value={filter} onChange={(e) => setFilter(e.target.value)}>
                  <option value="">全部项目（{jobs.length}）</option>
                  {[...new Map(jobs.map((j) => [j.projectKey, j]))].map(([p, item]) => (
                    <option key={p} value={p}>
                      {projectName(item.workspaceId)} · {item.workspaceId}
                      {opened(item) ? '' : '（未打开）'}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="kg-jobs">
              <ComputeJobs
                jobs={filtered}
                selected={job?.id}
                select={(j) => select(j.id)}
                active={running}
                now={now}
                column="隐私与输入"
                scriptHint={(j) => <small>{projectName(j.workspaceId)}</small>}
                gpuCell={(j) => (
                  <>
                    {j.gpu === 'CPU' ? 'CPU' : 'T4 x2'}
                    <small>上限 {j.minutes} 分钟</small>
                  </>
                )}
                value={(j) => (
                  <>
                    <span className="kg-tag">Private</span>
                    <small>{1 + (j.uploads?.length ?? 0)} 文件</small>
                  </>
                )}
                status={(j) => (
                  <span
                    className={
                      running(j) ? 'hosts-warn' : j.status === 'COMPLETE' ? 'hosts-ok' : ''
                    }
                  >
                    {status(j)} {pending(j) ? '· 待取回' : j.pull === 'fetched' ? '· 已取回' : ''}
                  </span>
                )}
              />
            </div>
            {job && (
              <div className="kg-detail">
                <div className="colab-row">
                  <strong>任务详情 · {job.id}</strong>
                  <span className="kg-tag">
                    强制私有 · {job.enableInternet ? '允许联网' : '离线无网'}
                  </span>
                  {job.phase !== 'LOCAL_FAILED' &&
                    job.phase !== 'DATASET_UNKNOWN' &&
                    !job.kernelDeleted && (
                      <button
                        className="hosts-btn"
                        disabled={busy}
                        onClick={() =>
                          run(() => kaggle({ action: 'open-url', page: 'job', id: job.id }))
                        }
                      >
                        {job.phase === 'TERMINAL' ? '查看 Kaggle 页面 ↗' : '在 Kaggle 页面取消 ↗'}
                      </button>
                    )}
                  {pending(job) && (
                    <button
                      className="hosts-btn primary"
                      disabled={blocked || !opened(job) || job.pull === 'downloading'}
                      onClick={() =>
                        run(() =>
                          kaggle({
                            action: 'pull',
                            accountKey: s.accountKey!,
                            id: job.id,
                            jobRevision: job.jobRevision,
                          }),
                        )
                      }
                    >
                      {opened(job)
                        ? job.pull === 'publishing'
                          ? '重新核对结果'
                          : '取回结果'
                        : '需打开原项目才能取回'}
                    </button>
                  )}
                  {actions(job)}
                </div>
                {job.phase !== 'TERMINAL' &&
                  job.phase !== 'LOCAL_FAILED' &&
                  job.phase !== 'DATASET_UNKNOWN' && (
                    <p className="hosts-muted">
                      请在 Kaggle 任务页点 Stop。Studio 会继续轮询，收到 CANCEL_ACKNOWLEDGED
                      后才确认取消。
                    </p>
                  )}
                {pending(job) && !opened(job) && (
                  <p className="hosts-warn">
                    原项目永久丢失时，请在 Kaggle 页面自行删除，再重新检测。
                  </p>
                )}
                {job.error && <p className="hosts-error">{job.error}</p>}
                <dl>
                  <div>
                    <dt>关联本地项目</dt>
                    <dd>
                      {job.workspaceId} · {opened(job) ? '已打开' : '未打开'}
                    </dd>
                  </div>
                  <div>
                    <dt>云端 Kernel（私有）</dt>
                    <dd>
                      {s.maskedUser}/{job.id} {job.kernelDeleted && '已删除'}
                    </dd>
                  </div>
                  <div>
                    <dt>输入与临时 Dataset</dt>
                    <dd>
                      {[job.script, ...(job.uploads ?? [])].join('、')} {job.temporary}{' '}
                      {job.dataset && '只读 ' + job.dataset}
                    </dd>
                  </div>
                  <div>
                    <dt>检查点复用</dt>
                    <dd>
                      {job.resumeFrom ?? '从头训练'} ·{' '}
                      {job.keepCheckpoint === false ? '取回后请清理' : '保留检查点'}
                    </dd>
                  </div>
                  <div>
                    <dt>本地结果目录</dt>
                    <dd>{job.output}</dd>
                  </div>
                  <div>
                    <dt>产物校验与清理</dt>
                    <dd>
                      {job.pull === 'fetched'
                        ? '已取回并校验'
                        : job.outputs === 0
                          ? '无产物'
                          : pending(job)
                            ? '待取回'
                            : '—'}{' '}
                      ·{' '}
                      {
                        {
                          retained: '保留',
                          partial: '部分清理，待核实',
                          cleaned: '已清理',
                          deleting: '清理中',
                        }[job.cleanup]
                      }
                    </dd>
                  </div>
                </dl>
                <Logs key={job.id} job={job} />
              </div>
            )}
          </section>
          <section className="hosts-card">
            <h2>私有检查点与资源</h2>
            {!jobs.some((j) => j.cleanup !== 'cleaned') && (
              <p className="hosts-muted">暂无保留资源</p>
            )}
            {jobs
              .filter((j) => j.cleanup !== 'cleaned')
              .map((j) => (
                <div className="colab-row colab-instance" key={j.id}>
                  <div>
                    {j.script} · {projectName(j.workspaceId)}
                    <small>
                      Private · {j.id} {j.temporary} {canResume(j) && '检查点可用'}
                    </small>
                  </div>
                  {actions(j)}
                </div>
              ))}
          </section>
          {draft && draft.accountKey === s.accountKey && (
            <KaggleTaskDialog
              {...{ projects, jobs, busy, run }}
              accountKey={draft.accountKey}
              source={draft.source}
              close={(id) => {
                setDraft(undefined)
                if (id) {
                  setFilter('')
                  select(id)
                }
              }}
            />
          )}
          {clean && clean.accountKey === s.accountKey && (
            <HostDialog
              title="清理私有资源"
              busy={busy}
              close={() => setClean(undefined)}
              footer={
                <>
                  <button disabled={busy} onClick={() => setClean(undefined)}>
                    取消
                  </button>
                  <button
                    className="danger"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await kaggle({
                          action: 'cleanup',
                          accountKey: clean.accountKey,
                          id: clean.id,
                          jobRevision: clean.jobRevision,
                        })
                        setClean(undefined)
                      })
                    }
                  >
                    确认删除
                  </button>
                </>
              }
            >
              <p>
                将永久删除以下云端资源，之后不能用它们续训。本地结果和已有只读 Dataset 不受影响。
              </p>
              {!clean.kernelDeleted && clean.phase !== 'LOCAL_FAILED' && (
                <code>
                  Kernel · {s.maskedUser}/{clean.id}
                </code>
              )}
              {clean.temporary && !clean.datasetDeleted && (
                <code>
                  Dataset · {s.maskedUser}/{clean.temporary}
                </code>
              )}
            </HostDialog>
          )}
        </>
      )}
    </div>
  )
}
