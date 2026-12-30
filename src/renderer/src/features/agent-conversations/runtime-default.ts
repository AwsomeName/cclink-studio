import { useOpenCodeStatusStore } from '../../stores/opencode-status-store'
import { AGY_MIN_VERSION, OPEN_CODE_BINDING, versionAtLeast } from '@shared/agent-runtime'
import { handoffBinding, handoffLabels } from '@shared/agent-handoff'
import { isWindowStale, runtimeQuotaStatus, type ComputeSlotBoard } from '@shared/compute-slots'
import { firstAvailable, localOrder, type LocalSlot } from '@shared/runtime-order'
import { useClaudeComponentStatusStore } from '../../stores/claude-component-status-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useRuntimeQuotaStore } from '../runtime-quota/runtime-quota-store'

export function localSlotNames(glm: boolean) {
  return { ...handoffLabels, codex: 'Codex', 'claude-code': glm ? 'GLM' : 'Claude' }
}

export function localSlotProblem(
  slot: LocalSlot,
  board: ComputeSlotBoard | null,
  sdkHealth?: string,
) {
  if (slot === 'opencode') {
    const { status, error } = useOpenCodeStatusStore.getState()
    if (!status) return error ? '读取失败' : '状态未知'
    if (!status.version) return '未安装'
    if (!status.configured) return '未关联密钥'
    if (!status.model) return '未选模型'
    return
  }
  // A grant belongs only to the authorizing conversation, never a future one.
  if (slot === 'claude-code') return '需授权'
  if (slot === 'claude-local' && sdkHealth && sdkHealth !== 'healthy')
    return sdkHealth === 'damaged' ? '组件损坏' : '缺少连接组件'
  const runtime = board?.nodes
    .find((node) => node.source === 'local')
    ?.runtimes.find((item) => item.runtimeId === (slot === 'agy' ? 'antigravity' : slot))
  // No observation (including a pending probe) does not disqualify a local login.
  if (!runtime || runtime.observedAt === null) return
  switch (runtime.status) {
    case 'not-installed':
      return '未安装'
    case 'not-logged-in':
      return '未登录'
    case 'incompatible':
      return '版本不兼容'
    case 'cooldown':
      return '冷却中'
    case 'node-offline':
    case 'unavailable':
      return '暂不可用'
  }
  if (slot === 'agy' && runtime.version && !versionAtLeast(runtime.version, AGY_MIN_VERSION))
    return '需升级'
  const now = Date.now()
  const windows = runtime.accounts.flatMap((account) => account.windows)
  if (
    runtimeQuotaStatus(
      runtime.runtimeId,
      windows.filter((w) => !isWindowStale(w, now)),
      now,
    ) === 'exhausted' ||
    (runtime.status === 'exhausted' && !windows.length)
  )
    return '额度耗尽'
}

export function newLocalRuntime() {
  const { runtimeOrders, provider } = useSettingsStore.getState().settings
  const order = localOrder(runtimeOrders)
  // An unsorted Windows installation keeps its setup draft even before linking a key.
  if (!runtimeOrders?.local && order[0] === 'opencode') return { runtimeBinding: OPEN_CODE_BINDING }
  const names = localSlotNames(provider === 'glm')
  const name = (slot: LocalSlot) => names[slot] + (slot === 'claude-code' ? '（Studio Key）' : '')
  const board = useRuntimeQuotaStore.getState().board
  const sdk = useClaudeComponentStatusStore.getState().claudeSdk
  const { first, selected, reason } = firstAvailable(order, (slot) =>
    slot === 'opencode' && slot !== order[0]
      ? '需手动选择'
      : localSlotProblem(slot, board, sdk?.health),
  )
  const selection = useOpenCodeStatusStore.getState().status?.selection
  return {
    runtimeBinding:
      selected === 'opencode' && selection
        ? { ...OPEN_CODE_BINDING, selection }
        : handoffBinding(selected ?? 'codex'),
    defaultRuntimeNotice: !selected
      ? '暂无可用算力位，已保留 Codex 草稿，请检查登录或手动选择。'
      : reason
        ? '首位 ' + name(first) + ' ' + reason + '，已顺延至 ' + name(selected)
        : undefined,
  }
}
