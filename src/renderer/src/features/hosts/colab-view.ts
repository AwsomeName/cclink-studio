import { createComputeView } from './compute-view'
import type { ColabSnapshot } from '@shared/colab-compute'
import type { ColabRequest } from '@shared/ipc/colab-compute'
import { useToastStore } from '../../components/common/Toast'

const {
  useView: useColabView,
  request: requestColab,
  run: colab,
} = createComputeView<ColabRequest, ColabSnapshot>('Colab', () => window.cclinkStudio.colab)
export { useColabView, colab }
export function watchColab() {
  const api = window.cclinkStudio?.colab
  if (!api) return
  const load = () => void colab({ action: 'snapshot' }).catch(() => {})
  const dispose = api.onChanged(load)
  load()
  return dispose
}

export async function confirmColabClose(endpoint: string, current: () => boolean) {
  try {
    // A queued CLI probe may be offline. Never force the user to wait for its full timeout.
    let timeout: ReturnType<typeof setTimeout> | undefined
    const result = await Promise.race([
      requestColab({ action: 'refresh' }).catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timeout = setTimeout(() => resolve(undefined), 5000)
      }),
    ]).finally(() => clearTimeout(timeout))
    const state = result?.snapshot
    const verified = result?.ok && state?.probe === 'ready'
    if (!current()) return false
    const instance = state?.instances.find((i) => i.endpoint === endpoint)
    if (!instance && verified) return true
    const { response } = await window.cclinkStudio.dialog.showMessageBox({
      type: 'warning',
      title: '关闭 Colab SSH 终端',
      message: (instance?.name ?? endpoint) + ' · 关闭终端不会停止云端计费',
      detail: verified
        ? '释放实例会丢失未保存的云端文件。'
        : '当前无法核实实例状态，可能仍在计费。' + (state?.diagnostic ?? ''),
      buttons: ['关闭并释放 GPU 实例（推荐）', '仅关闭终端（继续计费）', '取消'],
      defaultId: 0,
      cancelId: 2,
    })
    if (!current()) return false
    if (response !== 0 && response !== 1) return false
    if (response === 0) await colab({ action: 'stop', endpoint })
    return current()
  } catch (e) {
    useToastStore.getState().show(e instanceof Error ? e.message : String(e), 'error')
    return false
  }
}
