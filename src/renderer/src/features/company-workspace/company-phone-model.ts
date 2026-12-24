import type { LocalWorkspaceRef } from '@shared/workspace-ref'

export const PHONE_DELIVERY_TITLE_PREFIX = '手机投递 · '
export const PHONE_DELIVERY_NODE_TITLES = [
  '传送定稿与配图到手机',
  '在手机 App 人工发布',
  '登记人工凭据',
] as const

/** 真机 App ↔ 全局账号绑定：只存引用（serial + accountId），账号本身归全局目录。 */
export interface PhoneAccountBinding {
  serial: string
  accountId: string
  appName: string
  deviceLabel?: string
}

const STORAGE_PREFIX = 'cclink.companyPhone.bindings:'
const MAX_BINDINGS = 200

function storageKey(ref: LocalWorkspaceRef): string {
  return `${STORAGE_PREFIX}${ref.path}`
}

export function parseBindings(raw: string | null): PhoneAccountBinding[] {
  if (!raw) return []
  try {
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) return []
    return value
      .filter(
        (item): item is PhoneAccountBinding =>
          !!item &&
          typeof item === 'object' &&
          typeof (item as PhoneAccountBinding).serial === 'string' &&
          typeof (item as PhoneAccountBinding).accountId === 'string' &&
          typeof (item as PhoneAccountBinding).appName === 'string',
      )
      .slice(0, MAX_BINDINGS)
  } catch {
    return []
  }
}

export function loadBindings(
  ref: LocalWorkspaceRef,
  storage: Storage = localStorage,
): PhoneAccountBinding[] {
  return parseBindings(storage.getItem(storageKey(ref)))
}

export function saveBindings(
  ref: LocalWorkspaceRef,
  bindings: PhoneAccountBinding[],
  storage: Storage = localStorage,
): void {
  storage.setItem(storageKey(ref), JSON.stringify(bindings.slice(0, MAX_BINDINGS)))
}

export function upsertBinding(
  list: PhoneAccountBinding[],
  next: PhoneAccountBinding,
): PhoneAccountBinding[] {
  const rest = list.filter(
    (item) => !(item.serial === next.serial && item.accountId === next.accountId),
  )
  return [...rest, { ...next, appName: next.appName.trim().slice(0, 64) }]
}

export function removeBinding(
  list: PhoneAccountBinding[],
  serial: string,
  accountId: string,
): PhoneAccountBinding[] {
  return list.filter((item) => !(item.serial === serial && item.accountId === accountId))
}

/** 多设备不默认；只有唯一绑定时才预选。 */
export function defaultSerial(options: PhoneAccountBinding[]): string {
  return options.length === 1 ? options[0]!.serial : ''
}

/** 从 articlePublishing.inspectSource 结果提取定稿与本地配图。 */
export function phoneMaterialsFromInspect(data: {
  source: { markdownPath: string }
  assets: Array<{ kind: string; sourcePath?: string }>
  blockers?: Array<string | { message?: string }>
}): { markdownPath: string; imagePaths: string[]; blockers: string[] } {
  return {
    markdownPath: data.source.markdownPath,
    imagePaths: data.assets
      .filter((asset) => asset.kind === 'local' && typeof asset.sourcePath === 'string')
      .map((asset) => asset.sourcePath as string),
    blockers: (data.blockers ?? []).map((item) =>
      typeof item === 'string' ? item : (item.message ?? '定稿存在阻塞问题'),
    ),
  }
}

export function bindingsForAccount(
  list: PhoneAccountBinding[],
  accountId: string,
): PhoneAccountBinding[] {
  return list.filter((item) => item.accountId === accountId)
}

function basename(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path
}

export function phoneDeliveryTitle(accountLabel: string, markdownPath: string): string {
  return `${PHONE_DELIVERY_TITLE_PREFIX}${accountLabel} · ${basename(markdownPath)}`.slice(0, 160)
}

/** createAffair 输入：materialPaths[0] 为定稿绝对路径，其余为配图；phoneDelivery 由服务持久化。 */
export function buildPhoneDeliveryAffairInput(input: {
  workspaceRef: LocalWorkspaceRef
  accountId: string
  accountLabel: string
  principalId: string
  markdownPath: string
  imagePaths: string[]
  binding: PhoneAccountBinding
}) {
  return {
    title: phoneDeliveryTitle(input.accountLabel, input.markdownPath),
    objective: `将定稿传送到「${input.binding.deviceLabel ?? input.binding.serial}」，由本人在 ${input.binding.appName} 中人工发布并登记凭据；未经平台核验不视为已发布。`,
    principalId: input.principalId,
    accountIds: [input.accountId],
    materialPaths: [input.markdownPath, ...input.imagePaths],
    nodeTitles: [...PHONE_DELIVERY_NODE_TITLES],
    workspaceRef: input.workspaceRef,
    phoneDelivery: { serial: input.binding.serial },
  }
}

export interface PhoneDeliveryAffairLike {
  id: string
  title: string
  status: string
  accountIds: string[]
  materials: Array<{ path: string }>
  phoneDelivery?: { serial: string }
  flow: { nodes: Array<{ id: string; title: string; status: string; lastResultNote?: string }> }
  updatedAt: string
}

/** 找到同账号同定稿的现有手机投递事务（进度只读 WebAffair）。 */
export function findPhoneDelivery<T extends PhoneDeliveryAffairLike>(
  affairs: T[],
  accountId: string,
  markdownPath: string,
): T | null {
  return (
    affairs
      .filter(
        (affair) =>
          !!affair.phoneDelivery &&
          affair.accountIds.includes(accountId) &&
          affair.materials[0]?.path === markdownPath,
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null
  )
}

export type PhoneDeliveryStage =
  | 'transfer'
  | 'manual'
  | 'credential'
  | 'awaiting-verification'
  | 'closed'

export function phoneDeliveryStage(affair: PhoneDeliveryAffairLike): PhoneDeliveryStage {
  if (['failed', 'cancelled'].includes(affair.status)) return 'closed'
  const [transfer, manual, credential] = affair.flow.nodes
  if (!transfer || transfer.status !== 'completed') return 'transfer'
  if (!manual || manual.status !== 'completed') return 'manual'
  if (!credential || credential.status !== 'completed') return 'credential'
  return 'awaiting-verification'
}

export const PHONE_STAGE_LABEL: Record<PhoneDeliveryStage, string> = {
  transfer: '待传送到手机',
  manual: '已传送，待本人在 App 发布',
  credential: '待登记人工凭据',
  'awaiting-verification': '已登记凭据 · 未核验',
  closed: '已结束',
}
