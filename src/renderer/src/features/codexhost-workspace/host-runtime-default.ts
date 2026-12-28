import { CODEXHOST_HARNESS_LABEL, type CodexHostHarnessOption } from '@shared/codexhost-session'
import { firstAvailable, hostOrder, type HostSlot, type RuntimeOrders } from '@shared/runtime-order'

export type HostProbe = 'idle' | 'loading' | 'done' | 'failed'

export function hostRuntimeDefault(
  saved: RuntimeOrders,
  machineId: string,
  options: CodexHostHarnessOption[],
  connected: boolean,
  probe: HostProbe,
) {
  const order = hostOrder(saved, machineId)
  const pending = !connected || probe === 'idle' || probe === 'loading'
  const problem = (id: HostSlot) => {
    if (!connected) return '离线'
    if (pending) return '检查中'
    if (probe === 'failed' && id !== 'codex') return '状态未知'
    const option = options.find((o) => o.id === id)
    if (!option?.ready) return '未就绪'
    if (!option.verified) return '未验证'
  }
  const { first, selected, reason } = firstAvailable(order, problem)
  const name = CODEXHOST_HARNESS_LABEL[first]
  return {
    order,
    pending,
    reason,
    // The native option is available without probing. Never send it in place of a pending preference.
    harness: selected ?? first,
    notice: pending
      ? connected && first !== 'codex'
        ? '正在检查首位 ' + name + '…'
        : undefined
      : !selected
        ? '远端暂无可用算力位，请刷新或手动选择。'
        : reason
          ? '首位 ' + name + ' ' + reason + '，已顺延至 ' + CODEXHOST_HARNESS_LABEL[selected]
          : undefined,
  }
}
