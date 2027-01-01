import { dialog } from 'electron'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import { failure } from '../colab-compute/service'

type Providers = Pick<CclinkStudioRuntimeState, 'colab' | 'modalCompute' | 'kaggleCompute'>

// Bound queue waits as well as CLI calls. Expired operations must not start a late stop.
async function bounded(ms: number, run: (signal: AbortSignal) => Promise<void>) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      run(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(Error('核实超时'))
        }, ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export class ComputeQuitGuard {
  private decision?: Promise<boolean>
  constructor(private readonly runtime: Providers) {}

  private fence(value: boolean) {
    this.runtime.modalCompute?.setQuitting(value)
    this.runtime.kaggleCompute?.setQuitting(value)
    this.runtime.colab?.setQuitting(value)
  }
  reset() {
    this.decision = undefined
    this.fence(false)
  }
  confirm() {
    if (this.decision) return this.decision
    this.fence(true)
    this.decision = this.decide().then(
      (ok) => {
        if (!ok) this.reset()
        return ok
      },
      (err) => {
        this.reset()
        throw err
      },
    )
    return this.decision
  }

  private async decide() {
    const { colab, modalCompute: modal, kaggleCompute: kaggle } = this.runtime
    if (colab) await bounded(1_500, (signal) => colab.inspectForQuit(signal)).catch(() => {})
    const colabImpact = colab?.quitImpact
    const ids = modal?.unreleasedIds ?? []
    const kernels = kaggle?.outstandingKernels ?? 0
    if (!colabImpact && !ids.length && !kernels) return true

    const detail = []
    if (ids.length)
      detail.push(
        `Modal 本机记录有 ${ids.length} 个任务未确认释放，云端状态未核实，可能继续计费。只停止 Studio 记录的任务。`,
      )
    if (colabImpact)
      detail.push(
        `Colab ${colabImpact.unverified ? '状态未核实，' : ''}实例可能仍在消耗 CU。全部释放会停止当前账号的所有实例（含外部实例），未保存的数据会丢失。保留运行后 Studio 不再执行空闲释放。`,
      )
    if (kernels)
      detail.push(
        `Kaggle 本机记录有 ${kernels} 个任务，云端状态未核实，可能继续运行并占用配额。Studio 不能停止它们，请在 Kaggle 网页手动停止。打开网页会取消退出。`,
      )
    const buttons = []
    if (ids.length || colabImpact) {
      const stop =
        ids.length && colabImpact
          ? '停止 Modal、释放全部 Colab 并退出'
          : colabImpact
            ? '全部释放并退出（推荐）'
            : '停止并退出'
      buttons.push(kernels ? stop + '（保留 Kaggle）' : stop)
    }
    const keep = buttons.push('保留运行并退出') - 1
    const open = kernels ? buttons.push('打开 Kaggle 页面去停止') - 1 : -1
    const cancelId = buttons.push('取消') - 1
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: '退出 Studio',
      message: '云端任务可能仍在运行',
      detail: detail.join('\n\n'),
      buttons,
      defaultId: colabImpact && !ids.length && !kernels ? 0 : cancelId,
      cancelId,
      noLink: true,
    })
    if (response === keep) return true
    if (kernels && response === open) {
      await kaggle?.request({ action: 'open-url', page: 'events' })
      return false
    }
    if (response !== 0) return false

    const [modalResult, colabResult] = await Promise.allSettled([
      modal && ids.length ? bounded(20_000, (signal) => modal.stopForQuit(ids, signal)) : undefined,
      colabImpact ? bounded(20_000, colabImpact.release) : undefined,
    ])
    const problems = []
    const pending = modal?.unreleasedIds ?? []
    if (pending.length || modalResult.status === 'rejected')
      problems.push(
        'Modal 未核实释放，可能仍在计费：' + (pending.length ? pending : ids).join('、'),
      )
    if (colabResult.status === 'rejected')
      problems.push('Colab 未核实释放：' + failure(colabResult.reason).error)
    if (!problems.length) return true
    await dialog.showMessageBox({
      type: 'error',
      message: '未确认全部释放，已取消退出',
      detail: problems.join('\n'),
    })
    return false
  }
}
