import { useRef, useState } from 'react'
import { kaggleRequest, type KaggleJob } from '@shared/kaggle-compute'
import { HostDialog } from './HostDialog'
import type { HostProject } from './host-entries'
import type { ComputeActions } from './ComputeJobs'
import { canResume, kaggle, useKaggleView } from './kaggle-view'

export function KaggleTaskDialog({
  projects,
  accountKey,
  jobs,
  source,
  close,
  busy,
  run,
}: ComputeActions & {
  accountKey: string
  projects: HostProject[]
  jobs: KaggleJob[]
  source?: KaggleJob
  close: (id?: string) => void
}) {
  const [workspaceId, setRoot] = useState(source?.workspaceId ?? projects[0]?.path ?? '')
  const [script, setScript] = useState(source?.script ?? 'train.py')
  const [inputs, setInputs] = useState(source?.uploads?.join('\n') ?? '')
  const [output, setOutput] = useState(() => 'outputs/kaggle/run-' + Date.now())
  const [dataset, setDataset] = useState('')
  const [gpu, setGpu] = useState<string>(source?.gpu ?? 'NvidiaTeslaT4')
  const [minutes, setMinutes] = useState('60')
  const [resume, setResume] = useState(source?.id ?? '')
  const [keep, setKeep] = useState(true)
  const [internet, setInternet] = useState(false)
  const submitting = useRef(false)
  const uploads = inputs
    .split('\n')
    .map((p) => p.trim())
    .filter(Boolean)
  const parsed = kaggleRequest.safeParse({
    action: 'create',
    accountKey,
    workspaceId,
    script,
    uploads,
    gpu,
    minutes: Number(minutes),
    output,
    dataset: dataset || undefined,
    resumeFrom: resume || undefined,
    keepCheckpoint: keep,
    enableInternet: internet,
  })
  const parents = jobs.filter((j) => j.open && canResume(j) && j.workspaceId === workspaceId)
  const issue = !projects.some((p) => p.path === workspaceId)
    ? '提交前请先打开并选择本地项目'
    : resume && !parents.some((j) => j.id === resume)
      ? '检查点已不可用'
      : !parsed.success
        ? parsed.error.issues[0]?.message
        : ''
  async function submit() {
    if (submitting.current || busy || issue || !parsed.success) return
    submitting.current = true
    try {
      const next = await kaggle(parsed.data)
      close(
        next.jobs.find(
          (j) =>
            !jobs.some((old) => old.id === j.id) &&
            j.workspaceId === workspaceId &&
            j.output === output,
        )?.id,
      )
    } catch (e) {
      const latest = useKaggleView.getState()
      const created = latest.snapshot?.jobs.find(
        (j) =>
          !jobs.some((old) => old.id === j.id) &&
          j.output === output &&
          j.workspaceId === workspaceId,
      )
      if (latest.unavailable || created) close(created?.id)
      throw e
    } finally {
      submitting.current = false
    }
  }
  return (
    <HostDialog
      title="新建 Kaggle 离线 GPU 任务"
      busy={busy}
      close={() => close()}
      footer={
        <>
          <button disabled={busy} onClick={() => close()}>
            取消
          </button>
          <button form="kg-task" className="primary" type="submit" disabled={busy || !!issue}>
            {busy ? '提交中…' : '确认隐私清单并提交'}
          </button>
        </>
      }
    >
      <form
        className="hosts-form kg-task"
        id="kg-task"
        onSubmit={(e) => {
          e.preventDefault()
          run(submit)
        }}
      >
        <div className="full hosts-notice ok">
          Kernel 和临时 Dataset
          强制私有。仅限离线训练与推理，禁止常驻服务、代理和挖矿。请确认源码中没有密钥。
        </div>
        <label className="full">
          目标本地项目
          <select
            data-autofocus
            value={workspaceId}
            onChange={(e) => {
              setRoot(e.target.value)
              setResume('')
              setInputs('')
              setScript('')
            }}
          >
            {projects.map((p) => (
              <option key={p.path} value={p.path}>
                {p.name} · {p.path}
              </option>
            ))}
          </select>
        </label>
        <label className="full">
          Python 入口脚本（项目内相对路径）
          <input required value={script} onChange={(e) => setScript(e.target.value)} />
        </label>
        <label className="full">
          附加项目文件（每行一个相对路径，多文件将打包为临时私有 Dataset）
          <textarea rows={3} value={inputs} onChange={(e) => setInputs(e.target.value)} />
        </label>
        <label>
          加速器
          <select value={gpu} onChange={(e) => setGpu(e.target.value)}>
            <option value="NvidiaTeslaT4">NvidiaTeslaT4（T4 x2）</option>
            <option>CPU</option>
          </select>
        </label>
        <label>
          最长运行分钟（1–720）
          <input
            type="number"
            min={1}
            max={720}
            required
            value={minutes}
            onChange={(e) => setMinutes(e.target.value)}
          />
        </label>
        <label>
          本地取回目录（项目内新目录）
          <input required value={output} onChange={(e) => setOutput(e.target.value)} />
        </label>
        <label>
          已有只读 Kaggle Dataset（可选）
          <input
            placeholder="owner/slug，仅挂载，不删除"
            value={dataset}
            onChange={(e) => setDataset(e.target.value)}
          />
        </label>
        <label>
          断点续训
          <select value={resume} onChange={(e) => setResume(e.target.value)}>
            <option value="">从头训练</option>
            {parents.map((j) => (
              <option key={j.id} value={j.id}>
                {j.script} · {j.id}
              </option>
            ))}
          </select>
        </label>
        <label>
          任务结束后检查点策略
          <select
            value={keep ? 'keep' : 'remind'}
            onChange={(e) => setKeep(e.target.value === 'keep')}
          >
            <option value="keep">保留检查点</option>
            <option value="remind">取回后提醒清理</option>
          </select>
        </label>
        <label className="full kg-check">
          <input
            type="checkbox"
            checked={internet}
            onChange={(e) => setInternet(e.target.checked)}
          />
          允许云端联网（安装依赖或下载公开模型时使用）
        </label>
        <small className="full hosts-muted">
          STUDIO_OUTPUT 存放待取回结果，STUDIO_CHECKPOINT 保存云端检查点，STUDIO_RESUME_DIR
          是只读续训目录。
        </small>
        {issue && (
          <div role="alert" className="full hosts-error">
            {issue}
          </div>
        )}
      </form>
    </HostDialog>
  )
}
