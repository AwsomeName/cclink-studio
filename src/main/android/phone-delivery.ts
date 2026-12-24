import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { WebAffair } from '../../shared/web-affairs/web-affair-types'

/** 设备端固定落盘目录：不接受渲染进程传入的任何设备路径。 */
export const PHONE_DELIVERY_REMOTE_ROOT = '/sdcard/Download/CCLink'
export const PHONE_DELIVERY_MAX_FILES = 20
export const PHONE_DELIVERY_MAX_BYTES = 50 * 1024 * 1024

const MARKDOWN_EXT = new Set(['.md', '.markdown'])
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.bmp'])

export interface PhoneDeliveryFile {
  localPath: string
  remotePath: string
  name: string
}

export class PhoneDeliveryError extends Error {}

function within(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

export function remoteNameFor(index: number, localPath: string): string {
  const base = path
    .basename(localPath)
    .replace(/[^\p{L}\p{N}._-]/gu, '_')
    .slice(0, 120)
  return `${String(index).padStart(2, '0')}-${base || 'file'}`
}

/**
 * 主进程核对：事务必须是本工作空间的手机投递事务、绑定同一 serial，
 * 素材只取事务登记的 materials（定稿 + 配图），且自登记以来未变更。
 */
export async function planPhoneDelivery(input: {
  affair: WebAffair
  serial: string
  workspacePath: string
}): Promise<PhoneDeliveryFile[]> {
  const { affair, serial } = input
  if (affair.phoneDelivery?.serial !== serial || affair.flow.nodes[0]?.status !== 'ready')
    throw new PhoneDeliveryError('该事务不是绑定此设备的手机投递')
  if (['completed', 'failed', 'cancelled'].includes(affair.status))
    throw new PhoneDeliveryError('该手机投递已结束，不能再次传送')
  const materials = affair.materials
  if (materials.length === 0 || materials.length > PHONE_DELIVERY_MAX_FILES)
    throw new PhoneDeliveryError('手机投递素材数量无效')
  const root = await realpath(input.workspacePath)
  const files: PhoneDeliveryFile[] = []
  let total = 0
  for (const [index, material] of materials.entries()) {
    const ext = path.extname(material.path).toLowerCase()
    const allowed = index === 0 ? MARKDOWN_EXT.has(ext) : IMAGE_EXT.has(ext)
    if (!allowed) throw new PhoneDeliveryError(`素材类型不允许传送：${material.name}`)
    let real: string
    try {
      real = await realpath(material.path)
    } catch {
      throw new PhoneDeliveryError(`素材已缺失：${material.name}`)
    }
    if (!within(root, real)) throw new PhoneDeliveryError(`素材不在当前工作空间：${material.name}`)
    const info = await stat(real)
    if (!info.isFile()) throw new PhoneDeliveryError(`素材不是文件：${material.name}`)
    if (material.state !== 'available' || !material.modifiedAt || material.size === undefined)
      throw new PhoneDeliveryError(`素材状态为${material.state}，请重新定稿后新建投递`)
    if (material.size !== undefined && material.size !== info.size)
      throw new PhoneDeliveryError(`素材自登记后已变更：${material.name}`)
    if (material.modifiedAt !== undefined && material.modifiedAt !== info.mtime.toISOString())
      throw new PhoneDeliveryError(`素材自登记后已变更：${material.name}`)
    total += info.size
    if (total > PHONE_DELIVERY_MAX_BYTES) throw new PhoneDeliveryError('素材总大小超过 50MB')
    const name = remoteNameFor(index, real)
    files.push({
      localPath: real,
      name,
      remotePath: `${PHONE_DELIVERY_REMOTE_ROOT}/${affair.id.replace(/[^A-Za-z0-9-]/gu, '')}/${name}`,
    })
  }
  return files
}
