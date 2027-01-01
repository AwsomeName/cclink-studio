import type { KaggleRequest, KaggleSnapshot } from '@shared/kaggle-compute'
import { createComputeView } from './compute-view'
const view = createComputeView<KaggleRequest, KaggleSnapshot>(
  'Kaggle',
  () => window.cclinkStudio.kaggleCompute,
)
export const useKaggleView = view.useView
export const kaggle = view.run
export function watchKaggle() {
  const api = window.cclinkStudio?.kaggleCompute
  if (!api) return
  const load = () => void kaggle({ action: 'snapshot' }).catch(() => {})
  const unsubscribe = api.onChanged(load)
  load()
  return unsubscribe
}
export function hours(sec?: number | null) {
  return sec == null ? '—' : (sec / 3600).toFixed(2) + ' h'
}
export const running = (j: KaggleSnapshot['jobs'][number]) =>
  j.status === 'RUNNING' || j.status === 'CANCEL_REQUESTED'
export function external(s?: KaggleSnapshot) {
  return (
    !!s &&
    !!((s.quota?.gpu?.reservedSec ?? 0) + (s.quota?.tpu?.reservedSec ?? 0)) &&
    !s.jobs.some((j) => running(j) && j.gpu !== 'CPU')
  )
}
export function kaggleSummary(s?: KaggleSnapshot) {
  if (!s) return '待检测'
  if (s.health !== 'ready')
    return {
      idle: '待检测',
      auth: '未认证 · 请配置本机凭证',
      missing: '未安装 Kaggle CLI',
      failed: '检测失败',
    }[s.health]
  return hours(s.quota?.gpu?.remainingSec) + ' 剩余 · ' + s.jobs.filter(running).length + ' 运行中'
}
export const projectName = (path: string) => path.split('/').at(-1) || path
export const canResume = (j: KaggleSnapshot['jobs'][number]) =>
  j.status === 'COMPLETE' && j.checkpoint && !j.kernelDeleted && j.cleanup === 'retained'
