import { useState } from 'react'
import { relativePosixPath } from '@shared/markdown-paths'
import {
  estimateModalGpu,
  modalGpuRates,
  modalPath,
  modalRequest,
  type ModalGpu,
  type ModalJob,
  type ModalSnapshot,
} from '@shared/modal-compute'
import { HostDialog } from './HostDialog'
import { hostErrorText } from './hosts-store'
import { modal, useModalView } from './modal-view'
import type { ComputeActions } from './ComputeJobs'

export interface ModalDraft {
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
  state,
  busy,
  run,
  close,
}: ComputeActions & {
  draft: ModalDraft
  state: ModalSnapshot
  close: (jobId?: string) => void
}) {
  const { workspaceId, profile, account, environment, source } = draft
  const [script, setScript] = useState(source?.script ?? '')
  const [inputs, setInputs] = useState(source?.uploads?.join('\n') ?? '')
  const [gpu, setGpu] = useState<ModalGpu>(source?.gpu ?? 'T4')
  const [minutes, setMinutes] = useState(String(source?.minutes ?? 5))
  const [budget, setBudget] = useState(source?.budgetUsd?.toString() ?? '')
  const [output, setOutput] = useState(() => 'outputs/modal/' + Date.now())
  const [cache, setCache] = useState(draft.cache ?? '')
  const [keepCache, setKeepCache] = useState(source?.keepCache ?? false)
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const uploads = [
    ...new Set(
      inputs
        .split('\n')
        .map((path) => path.trim())
        .filter((path) => path && path !== script.trim()),
    ),
  ]
  const caches = state.jobs.filter((job) => job.cacheReady && job.released && !job.cleaned)
  const parsed = modalRequest.safeParse({
    action: 'run',
    accountRevision: draft.accountRevision,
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
  const issue = changed
    ? '计费工作区或环境已变化，请返回概览重新核对'
    : !validTime
      ? '最长运行时间须为 1 到 60 的整数'
      : budget && !(Number(budget) > 0 && Number(budget) <= 100)
        ? 'GPU 预算须大于 0 且不超过 100 美元。仅用赠额时请先核对平台预算。'
        : budget && cost !== undefined && cost > Number(budget)
          ? 'GPU 估算超过本次预算，请缩短时长或调整 GPU'
          : cache && !caches.some((job) => job.id === cache)
            ? '缓存已不可用，请重新选择'
            : !parsed.success && script
              ? '请核对 .py 脚本、输入和输出的项目相对路径。不可含隐藏文件、上级目录，最多 64 个附加文件。'
              : ''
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
      close(result.jobs.find((job) => !state.jobs.some((previous) => previous.id === job.id))?.id)
    } catch (e) {
      const latest = useModalView.getState()
      setError(hostErrorText(e))
      if (
        latest.unavailable ||
        latest.snapshot?.jobs.some((job) => !state.jobs.some((previous) => previous.id === job.id))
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
            {submitting ? '提交中…' : '提交任务'}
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
        <div className="full">
          计费工作区 · <b>{account ?? profile}</b> · {profile} · {environment}
          <br />
          本地项目 · <code>{workspaceId}</code>
        </div>
        <div className="full modal-file">
          <label>
            Python 脚本
            <input
              required
              data-autofocus
              value={script}
              placeholder="scripts/run.py"
              disabled={busy}
              onChange={(e) => setScript(e.target.value)}
            />
          </label>
          <button type="button" disabled={busy} onClick={() => run(() => pick(true))}>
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
          <button type="button" disabled={busy} onClick={() => run(() => pick(false))}>
            添加文件
          </button>
        </div>
        <label>
          GPU 型号
          <select disabled={busy} value={gpu} onChange={(e) => setGpu(e.target.value as ModalGpu)}>
            {Object.entries(modalGpuRates).map(([name, rate]) => (
              <option key={name} value={name}>
                {name} · ${rate.toFixed(6)} / 秒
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
          本次 GPU 预算（美元，可选）
          <input
            type="number"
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
          GPU 估算 <strong>{cost === undefined ? '—' : '$' + cost.toFixed(4)}</strong> · {gpu} ×{' '}
          {validTime ? Number(minutes) * 60 : '—'} 秒<br />
          余额未知，CPU、内存、存储和传输另计。仅用赠额请先核对平台自付上限。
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
