import { checkedManuscriptFile, phoneMaterialsHash } from '../article-publishing/manuscript'
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type {
  AndroidPhoneDeliveryResult,
  AndroidPhoneOpenAppResult,
} from '../../shared/ipc/android'
import {
  isPhoneDeliveryImage,
  phoneAppByPackage,
  PHONE_DELIVERY_MAX_BYTES,
  PHONE_DELIVERY_MAX_FILES,
} from '../../shared/ipc/android-phone-apps'
import type { WebAffair } from '../../shared/web-affairs/web-affair-types'
import {
  isDeviceGoneError,
  isPhoneAppInstalled,
  launchPhoneApp,
  readDeviceSdk,
  readForegroundPackage,
  readRemoteFileSize,
  readScreenState,
  requestMediaScan,
  shellDeliveryPathArg,
  type ScreenState,
  type SerialAdb,
} from './phone-shell'

/** 设备端固定落盘目录：不接受渲染进程传入的任何设备路径。 */
export const PHONE_DELIVERY_REMOTE_ROOT = '/sdcard/Download/CCLink'
export { PHONE_DELIVERY_MAX_BYTES, PHONE_DELIVERY_MAX_FILES }

const MARKDOWN_EXT = new Set(['.md', '.markdown'])

export interface PhoneDeliveryFile {
  localPath: string
  remotePath: string
  name: string
  size: number
  isImage: boolean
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
    const allowed = index === 0 ? MARKDOWN_EXT.has(ext) : isPhoneDeliveryImage(material.path)
    if (!allowed) throw new PhoneDeliveryError(`素材类型不允许传送：${material.name}`)
    let real: string
    try {
      real = await realpath(material.path)
    } catch {
      throw new PhoneDeliveryError(`素材已缺失：${material.name}`)
    }
    if (!within(root, real)) throw new PhoneDeliveryError(`素材不在当前工作空间：${material.name}`)
    try {
      await checkedManuscriptFile(input.workspacePath, material.path)
    } catch {
      throw new PhoneDeliveryError('投递素材路径已变化或包含符号链接，请重新核对')
    }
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
      size: info.size,
      isImage: index > 0,
      remotePath: `${phoneDeliveryRemoteDir(affair.id)}/${name}`,
    })
  }
  if (
    affair.phoneDelivery.materialsHash &&
    affair.phoneDelivery.materialsHash !==
      (await phoneMaterialsHash(
        root,
        files.map((file) => file.localPath),
      ))
  ) {
    throw new PhoneDeliveryError('投递原稿或图片已变化，请重新核对')
  }
  return files
}

export function phoneDeliveryRemoteDir(affairId: string): string {
  return `${PHONE_DELIVERY_REMOTE_ROOT}/${affairId.replace(/[^A-Za-z0-9-]/gu, '')}`
}

const DEVICE_OFFLINE = {
  ok: false,
  code: 'device-offline',
  message: '手机已断开连接，请重新连接后重试',
} as const

/**
 * 传送并核对：push 后用设备端文件大小核对，再请求媒体库扫描每张图片。
 * 任一文件传送或大小不符即失败；扫描失败只记录，不算传送失败。
 */
export async function transferPhoneDelivery(
  adb: SerialAdb,
  serial: string,
  affairId: string,
  files: PhoneDeliveryFile[],
): Promise<AndroidPhoneDeliveryResult> {
  const fail = (reason: unknown, fallback: string): AndroidPhoneDeliveryResult =>
    isDeviceGoneError(reason)
      ? DEVICE_OFFLINE
      : { ok: false, code: 'transfer-failed', message: fallback }
  const dir = phoneDeliveryRemoteDir(affairId)
  try {
    await adb.execAdbWithSerial(serial, ['shell', 'mkdir', '-p', shellDeliveryPathArg(dir)])
  } catch (reason) {
    return fail(reason, '无法在手机上创建 Download/CCLink 目录')
  }
  for (const file of files) {
    // adb push 走同步协议，不经设备 shell；路径仍先核对在投递目录内。
    shellDeliveryPathArg(file.remotePath)
    try {
      await adb.execAdbWithSerial(serial, ['push', file.localPath, file.remotePath], {
        timeout: 120_000,
      })
    } catch (reason) {
      return fail(reason, `传送 ${file.name} 失败`)
    }
    const remoteSize = await readRemoteFileSize(adb, serial, file.remotePath)
    if (remoteSize !== file.size)
      return {
        ok: false,
        code: 'size-mismatch',
        message:
          remoteSize === null
            ? `无法核对手机上 ${file.name} 的大小`
            : `手机上 ${file.name} 只有 ${remoteSize} 字节，应为 ${file.size} 字节`,
      }
  }
  const images = files.filter((file) => file.isImage)
  const sdk = images.length ? await readDeviceSdk(adb, serial) : null
  const failed: string[] = []
  for (const file of images) {
    if (!(await requestMediaScan(adb, serial, file.remotePath, sdk))) failed.push(file.name)
  }
  return {
    ok: true,
    serial,
    files: files.map(({ name, remotePath, size }) => ({ name, remotePath, size })),
    mediaScan: { requested: images.length - failed.length, failed },
    transferredAt: new Date().toISOString(),
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * 打开目标 App 并核对前台确实是它。只启动 App，不做任何填写或提交。
 * 未安装、熄屏、锁屏、启动失败、前台不符和断线都给出各自的原因。
 */
export async function openAndVerifyPhoneApp(
  adb: SerialAdb,
  serial: string,
  packageName: string,
  options: { attempts?: number; settleMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<AndroidPhoneOpenAppResult> {
  const app = phoneAppByPackage(packageName)
  if (!app) return { ok: false, code: 'not-bound', message: '该 App 不在可投递列表中' }
  const sleep = options.sleep ?? wait
  const lockFailure = (state: ScreenState): AndroidPhoneOpenAppResult | null =>
    state === 'screen-off'
      ? { ok: false, code: 'screen-off', message: '手机屏幕已熄灭，请点亮并解锁后重试' }
      : state === 'locked'
        ? { ok: false, code: 'device-locked', message: '手机处于锁屏状态，请解锁后重试' }
        : null
  try {
    if (!(await isPhoneAppInstalled(adb, serial, packageName)))
      return {
        ok: false,
        code: 'app-not-installed',
        message: `手机上没有安装${app.label}，请安装并登录后重试`,
      }
    const locked = lockFailure(await readScreenState(adb, serial))
    if (locked) return locked
    if (!(await launchPhoneApp(adb, serial, packageName)))
      return {
        ok: false,
        code: 'launch-failed',
        message: `无法启动${app.label}，请在手机上手动打开后重试`,
      }
    let foreground: string | null = null
    for (let attempt = 0; attempt < (options.attempts ?? 3); attempt += 1) {
      await sleep(options.settleMs ?? 1_500)
      foreground = await readForegroundPackage(adb, serial)
      if (foreground === packageName)
        return { ok: true, serial, packageName, openedAt: new Date().toISOString() }
    }
    const lockedAfter = lockFailure(await readScreenState(adb, serial))
    if (lockedAfter) return lockedAfter
    const current = foreground
      ? (phoneAppByPackage(foreground)?.label ?? foreground)
      : '无法识别的界面'
    return {
      ok: false,
      code: 'foreground-mismatch',
      message: `已尝试打开${app.label}，但手机前台是「${current}」。请关闭弹窗或权限提示后重试`,
      ...(foreground && { foregroundPackage: foreground }),
    }
  } catch (reason) {
    if (isDeviceGoneError(reason)) return DEVICE_OFFLINE
    throw reason
  }
}
