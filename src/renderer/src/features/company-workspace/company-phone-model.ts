import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import type { LegacyPhoneBinding, PhoneAppBinding } from '@shared/ipc/android'
import { phoneAppByPackage } from '@shared/ipc/android-phone-apps'

export const PHONE_DELIVERY_TITLE_PREFIX = '手机投递 · '

/**
 * 新手机投递的四个步骤。前两步由主进程根据真实设备结果更新；
 * 第三步目前由本人在 App 内填写并提交（下一切片在这一步接入 Agent 填写，提交仍由本人）。
 */
export const PHONE_DELIVERY_NODE_TITLES = [
  '传送素材到手机',
  '打开 App 并核对前台',
  '在 App 内填写并由本人提交',
  '登记凭据',
] as const

// ─── 旧版 localStorage 绑定：只读出来交给主进程迁移，不再作为绑定来源 ───

const LEGACY_STORAGE_PREFIX = 'cclink.companyPhone.bindings:'
const MAX_LEGACY_BINDINGS = 200

function legacyStorageKey(ref: LocalWorkspaceRef): string {
  return `${LEGACY_STORAGE_PREFIX}${ref.path}`
}

export function parseLegacyBindings(raw: string | null): LegacyPhoneBinding[] {
  if (!raw) return []
  try {
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) return []
    return value
      .filter(
        (item): item is LegacyPhoneBinding =>
          !!item &&
          typeof item === 'object' &&
          typeof (item as LegacyPhoneBinding).serial === 'string' &&
          typeof (item as LegacyPhoneBinding).accountId === 'string' &&
          typeof (item as LegacyPhoneBinding).appName === 'string',
      )
      .slice(0, MAX_LEGACY_BINDINGS)
      .map((item) => ({
        serial: item.serial,
        accountId: item.accountId,
        appName: item.appName.slice(0, 64),
        ...(typeof item.deviceLabel === 'string' && {
          deviceLabel: item.deviceLabel.slice(0, 256),
        }),
      }))
  } catch {
    return []
  }
}

export function readLegacyBindings(
  ref: LocalWorkspaceRef,
  storage: Storage = localStorage,
): LegacyPhoneBinding[] {
  return parseLegacyBindings(storage.getItem(legacyStorageKey(ref)))
}

/** 迁移后只保留没能迁移、需要用户重选的旧绑定；全部处理完即删除旧键。 */
export function writeLegacyLeftovers(
  ref: LocalWorkspaceRef,
  leftovers: LegacyPhoneBinding[],
  storage: Storage = localStorage,
): void {
  const key = legacyStorageKey(ref)
  if (leftovers.length === 0) storage.removeItem(key)
  else storage.setItem(key, JSON.stringify(leftovers.slice(0, MAX_LEGACY_BINDINGS)))
}

export function withoutLegacy<T extends LegacyPhoneBinding>(list: T[], target: LegacyPhoneBinding) {
  return list.filter(
    (item) =>
      !(
        item.serial === target.serial &&
        item.accountId === target.accountId &&
        item.appName === target.appName
      ),
  )
}

// ─── 绑定（主进程是唯一所有者，这里只做展示与筛选） ───

export function phoneAppLabel(packageName: string): string {
  return phoneAppByPackage(packageName)?.label ?? packageName
}

export function bindingsForAccount(list: PhoneAppBinding[], accountId: string): PhoneAppBinding[] {
  return list.filter((item) => item.accountId === accountId)
}

/** 多设备不默认；只有唯一绑定时才预选。 */
export function defaultSerial(options: Array<{ serial: string }>): string {
  return options.length === 1 ? options[0]!.serial : ''
}

/** 从 articlePublishing.inspectSource 结果提取定稿与本地配图。 */
export function phoneMaterialsFromInspect(data: {
  source: { markdownPath: string }
  phoneImagePaths?: string[]
  assets: Array<{ kind: string; sourcePath?: string }>
  blockers?: Array<string | { message?: string }>
}): { markdownPath: string; imagePaths: string[]; blockers: string[] } {
  return {
    markdownPath: data.source.markdownPath,
    imagePaths:
      data.phoneImagePaths ??
      data.assets
        .filter((asset) => asset.kind === 'local' && typeof asset.sourcePath === 'string')
        .map((asset) => asset.sourcePath as string),
    blockers: (data.blockers ?? []).map((item) =>
      typeof item === 'string' ? item : (item.message ?? '定稿存在阻塞问题'),
    ),
  }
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
  binding: PhoneAppBinding
  materialsHash?: string
}) {
  const appName = phoneAppLabel(input.binding.packageName)
  return {
    title: phoneDeliveryTitle(input.accountLabel, input.markdownPath),
    objective: `将定稿与配图传送到「${input.binding.deviceLabel ?? input.binding.serial}」，打开${appName}并核对前台，由本人在${appName}中填写、提交并登记凭据；未经平台核验不视为已发布。`,
    principalId: input.principalId,
    accountIds: [input.accountId],
    materialPaths: [input.markdownPath, ...input.imagePaths],
    nodeTitles: [...PHONE_DELIVERY_NODE_TITLES],
    workspaceRef: input.workspaceRef,
    phoneDelivery: {
      ...(input.materialsHash && { materialsHash: input.materialsHash }),
      serial: input.binding.serial,
      packageName: input.binding.packageName,
      platform: input.binding.platform,
    },
  }
}

export interface PhoneDeliveryAffairLike {
  id: string
  title: string
  status: string
  accountIds: string[]
  materials: Array<{ path: string }>
  phoneDelivery?: { serial: string; packageName?: string; platform?: string }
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

export type PhoneDeliveryStep = 'transfer' | 'open-app' | 'manual' | 'credential'
export type PhoneDeliveryStage = PhoneDeliveryStep | 'awaiting-verification' | 'closed'

/** 每个节点对应的步骤：带 App 的新事务四步，旧事务三步（没有打开 App）。 */
export function phoneDeliverySteps(affair: PhoneDeliveryAffairLike): PhoneDeliveryStep[] {
  return affair.phoneDelivery?.packageName
    ? ['transfer', 'open-app', 'manual', 'credential']
    : ['transfer', 'manual', 'credential']
}

export function phoneDeliveryStage(affair: PhoneDeliveryAffairLike): PhoneDeliveryStage {
  if (['failed', 'cancelled'].includes(affair.status)) return 'closed'
  const steps = phoneDeliverySteps(affair)
  for (const [index, step] of steps.entries()) {
    if (affair.flow.nodes[index]?.status !== 'completed') return step
  }
  return 'awaiting-verification'
}

/** 某一步对应的流程节点；步骤与节点不匹配时返回 null。 */
export function phoneStepNode<T extends PhoneDeliveryAffairLike>(
  affair: T,
  step: PhoneDeliveryStep,
): T['flow']['nodes'][number] | null {
  const index = phoneDeliverySteps(affair).indexOf(step)
  return index < 0 ? null : (affair.flow.nodes[index] ?? null)
}

export const PHONE_STAGE_LABEL: Record<PhoneDeliveryStage, string> = {
  transfer: '待传送到手机',
  'open-app': '已传送，待打开 App 并核对前台',
  manual: '待本人在 App 内填写并提交',
  credential: '待登记人工凭据',
  'awaiting-verification': '已登记凭据 · 未核验',
  closed: '已结束',
}
