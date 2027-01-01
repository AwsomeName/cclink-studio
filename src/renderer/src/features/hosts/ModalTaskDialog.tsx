import { useEffect, useState } from 'react'
import { relativePosixPath } from '@shared/markdown-paths'
import {
  estimateModalGpu,
  exceedsModalGuardrail,
  type ModalGuardrail,
  modalGpuRates,
  modalPath,
  modalRequest,
  type ModalGpu,
  type ModalJob,
  type ModalSnapshot,
} from '@shared/modal-compute'
import { HostDialog } from './HostDialog'
import { hostErrorText } from './hosts-store'
import type { HostProject } from './host-entries'
import { modal, useModalView, rememberModalTarget } from './modal-view'
import type { ComputeActions } from './ComputeJobs'

export interface ModalDraft {
  guardrail: ModalGuardrail
  workspaceId: string
  profile: string
  account?: string
  accountRevision?: string
  environment?: string
  source?: ModalJob
  cache?: string
}

export function ModalTaskDialog({
  draft,
  projects,
  state,
  busy,
  run,
  close,
}: ComputeActions & {
  projects: HostProject[]
  draft: ModalDraft
  state: ModalSnapshot
  close: (jobId?: string) => void
}) {
  const { guardrail, profile, account, environment, source } = draft
  const [workspaceId, setWorkspaceId] = useState(draft.workspaceId)
  const open = projects.some((p) => p.path === workspaceId)
  const [script, setScript] = useState(source?.script ?? '')
  const [inputs, setInputs] = useState(source?.uploads?.join('\n') ?? '')
  const [gpu, setGpu] = useState<ModalGpu>(source?.gpu ?? 'T4')
  const [minutes, setMinutes] = useState(
    String(Math.min(source?.minutes ?? guardrail.maxMinutes, guardrail.maxMinutes)),
  )
  const [budget, setBudget] = useState(String(guardrail.defaultBudgetUsd))
  const [output, setOutput] = useState(() => 'outputs/modal/' + Date.now())
  const [cache, setCache] = useState(draft.cache ?? '')
  const [keepCache, setKeepCache] = useState(source?.keepCache ?? false)
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [closed, setClosed] = useState(false)
  useEffect(() => {
    if (workspaceId && !open) setClosed(true)
  }, [workspaceId, open])
  const uploads = [
    ...new Set(
      inputs
        .split('\n')
        .map((path) => path.trim())
        .filter((path) => path && path !== script.trim()),
    ),
  ]
  const caches = state.jobs.filter(
    (job) =>
      job.profile === profile &&
      job.workspaceId === workspaceId &&
      job.cacheReady &&
      job.released &&
      !job.cleaned,
  )
  const parsed = modalRequest.safeParse({
    action: 'run',
    accountRevision: draft.accountRevision,
    expectedGuardrail: guardrail,
    sourceId: source?.id,
    workspaceId,
    profile,
    script,
    uploads,
    output,
    gpu,
    minutes: Number(minutes),
    ...(cache ? { cache } : {}),
    keepCache,
    ...(budget ? { budgetUsd: Number(budget) } : {}),
  })
  const validTime = /^\d+$/.test(minutes) && Number(minutes) >= 1 && Number(minutes) <= 60
  const cost = validTime ? estimateModalGpu(gpu, Number(minutes)) : undefined
  const changed =
    !state.ready ||
    state.profile !== profile ||
    account !== state.account ||
    draft.accountRevision !== state.accountRevision ||
    environment !== state.environment
  const exceeded = validTime && exceedsModalGuardrail(Number(minutes), Number(budget), guardrail)
  const issue =
    state.configWarning ||
    (closed
      ? '原项目已关闭，请重新打开任务弹窗并核对文件'
      : JSON.stringify(guardrail) !== JSON.stringify(state.config.guardrail)
        ? '默认护栏已变化，请重新打开任务弹窗'
        : changed
          ? '计费工作区或环境已变化，请返回概览重新核对'
          : !open
            ? '请先打开并选择目标本地项目'
            : !validTime
              ? '最长运行时间须为 1 到 60 的整数'
              : !(Number(budget) > 0 && Number(budget) <= 100)
                ? 'GPU 预算须大于 0 且不超过 100 美元。仅用赠额时请先核对平台预算。'
                : budget && cost !== undefined && cost > Number(budget)
                  ? 'GPU 估算超过本次预算，请缩短时长或调整 GPU'
                  : cache && !caches.some((job) => job.id === cache)
                    ? '缓存已不可用，请重新选择'
                    : !parsed.success && script
                      ? '请核对 .py 脚本、输入和输出的项目相对路径。不可含隐藏文件、上级目录，最多 64 个附加文件。'
                      : '')
  async function pick(python: boolean) {
    setError('')
    try {
      const choice = await window.cclinkStudio.dialog.showOpenDialog({
        defaultPath: workspaceId,
        multiSelections: !python,
        ...(python ? { filters: [{ name: 'Python', extensions: ['py'] }] } : {}),
      })
      if (choice.canceled || !choice.filePaths.length) return
      const paths = choice.filePaths.map((path) => relativePosixPath(workspaceId, path))
      if (!paths.every((path) => path && modalPath.safeParse(path).success))
        throw Error('请仅选择当前项目中的非隐藏文件')
      if (python) setScript(paths[0]!)
      else setInputs((prev) => [prev, ...paths].filter(Boolean).join('\n'))
    } catch (e) {
      setError(hostErrorText(e))
    }
  }
  async function submit() {
    if (!parsed.success || issue || uncertain || busy) return
    setSubmitting(true)
    setError('')
    try {
      const result = await modal(parsed.data)
      rememberModalTarget(workspaceId)
      close(
        result.jobs.find(
          (job) =>
            job.workspaceId === workspaceId &&
            job.profile === profile &&
            job.output === output.trim() &&
            !state.jobs.some((previous) => previous.id === job.id),
        )?.id,
      )
    } catch (e) {
      const latest = useModalView.getState()
      setError(hostErrorText(e))
      if (
        latest.unavailable ||
        latest.snapshot?.jobs.some(
          (job) =>
            job.workspaceId === workspaceId &&
            job.profile === profile &&
            job.output === output.trim() &&
            !state.jobs.some((previous) => previous.id === job.id),
        )
      )
        setUncertain(true)
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <HostDialog
      title="新建 Modal GPU 短任务"
      busy={busy}
      close={() => close()}
      footer={
        <>
          <button disabled={busy} onClick={() => close()}>
            取消
          </button>
          <button
            className="primary"
            type="submit"
            form="modal-task"
            disabled={busy || !!issue || uncertain || !parsed.success}
          >
            {submitting ? '提交中…' : exceeded ? '确认超出默认护栏并提交' : '确认并提交任务'}
          </button>
        </>
      }
    >
      <form
        id="modal-task"
        className="hosts-form modal-task"
        onSubmit={(e) => {
          e.preventDefault()
          run(submit)
        }}
      >
        <label className="full">
          目标本地项目
          <select
            data-autofocus
            disabled={busy || !!source}
            value={open ? workspaceId : ''}
            onChange={(e) => {
              setClosed(false)
              setWorkspaceId(e.target.value)
              setOutput('outputs/modal/' + Date.now())
              setKeepCache(false)
              setCache('')
              setInputs('')
              setScript('')
              setError('')
            }}
          >
            <option value="" disabled>
              {projects.length ? '请选择已打开的本地项目' : '请先打开本地项目'}
            </option>
            {projects.map((p) => (
              <option key={p.path} value={p.path}>
                {p.name} · {p.path}
              </option>
            ))}
          </select>
        </label>
        <div className="full">
          计费工作区 · <b>{account ?? profile}</b> · {profile} · {environment}
          {state.shared !== false && (
            <span className="hosts-warn">
              {' '}
              · {state.shared ? '共享工作区' : '共享状态待核实'}，请确认上传文件可共享
            </span>
          )}
        </div>
        <div className="full modal-file">
          <label>
            Python 脚本
            <input
              required
              value={script}
              placeholder="scripts/run.py"
              disabled={busy}
              onChange={(e) => setScript(e.target.value)}
            />
          </label>
          <button type="button" disabled={busy || !open} onClick={() => run(() => pick(true))}>
            选择脚本
          </button>
        </div>
        <div className="full modal-file">
          <label>
            附加输入（每行一个项目相对路径）
            <textarea
              rows={2}
              value={inputs}
              disabled={busy}
              onChange={(e) => setInputs(e.target.value)}
            />
          </label>
          <button type="button" disabled={busy || !open} onClick={() => run(() => pick(false))}>
            添加文件
          </button>
        </div>
        <label>
          GPU 型号
          <select disabled={busy} value={gpu} onChange={(e) => setGpu(e.target.value as ModalGpu)}>
            {Object.keys(modalGpuRates).map((name) => (
              <option key={name} value={name}>
                {name} · ${estimateModalGpu(name as ModalGpu, 60)}/小时
              </option>
            ))}
          </select>
        </label>
        <label>
          最长运行分钟（1–60）
          <input
            required
            inputMode="numeric"
            disabled={busy}
            value={minutes}
            onChange={(e) => setMinutes(e.target.value)}
          />
        </label>
        <label>
          本次 GPU 预算上限（美元）
          <input
            type="number"
            required
            min="0"
            max="100"
            step="any"
            disabled={busy}
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
          />
        </label>
        <label>
          结果目录（项目内新目录）
          <input
            required
            value={output}
            disabled={busy}
            onChange={(e) => setOutput(e.target.value)}
          />
        </label>
        <label>
          挂载持久化卷
          <select disabled={busy} value={cache} onChange={(e) => setCache(e.target.value)}>
            <option value="">不复用缓存</option>
            {caches.map((job) => (
              <option key={job.id} value={job.id}>
                {job.script} · {job.id}
              </option>
            ))}
          </select>
        </label>
        <label>
          任务结束后
          <select
            value={keepCache ? 'keep' : 'discard'}
            disabled={busy}
            onChange={(e) => setKeepCache(e.target.value === 'keep')}
          >
            <option value="discard">不保留缓存</option>
            <option value="keep">保留缓存（可能产生存储费）</option>
          </select>
        </label>
        <small className="full hosts-muted">
          脚本请将结果写入 STUDIO_OUTPUT，缓存或检查点写入 STUDIO_CACHE。复用时需由脚本读取检查点。
        </small>
        <div className="hosts-notice full">
          预计 GPU 上限费用 <strong>{cost === undefined ? '—' : '$' + cost.toFixed(4)}</strong> ·{' '}
          {gpu} × {validTime ? minutes : '—'} 分钟
          <br />
          {exceeded && (
            <div className="hosts-warn">
              超出默认护栏（{guardrail.maxMinutes} 分钟、${guardrail.defaultBudgetUsd}），仅本次生效
            </div>
          )}
          {guardrail.spendLimitConfirmed ? '已核对平台 Spend Limit' : '尚未核对平台 Spend Limit'} ·
          余额以平台账单为准，CPU、内存、存储和传输另计。
        </div>
        <div className="full">
          上传清单 · 仅以下文件，请确认可在目标工作区共享
          <pre>{[script.trim(), ...uploads].filter(Boolean).join('\n') || '请选择脚本'}</pre>
        </div>
        {(issue || error || uncertain) && (
          <div className="full fixed-space-error" role="alert">
            {error} {issue} {uncertain && '提交状态待核实，请返回概览刷新，勿重复提交。'}
          </div>
        )}
      </form>
    </HostDialog>
  )
}
