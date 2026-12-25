import { phoneAppByPackage, PHONE_APP_CATALOG } from '../../shared/ipc/android-phone-apps'
import type { AdbBridge } from './adb-bridge'

/**
 * 手机投递用到的设备命令。
 *
 * 所有命令都通过 execAdbWithSerial 带明确 serial 执行，不依赖「当前活动设备」。
 * `adb shell a b c` 会在设备端把参数用空格拼成一条命令再交给 sh 解析，
 * 所以凡进入 shell 的可变参数都先过白名单，再用单引号安全引用。
 */
export type SerialAdb = Pick<AdbBridge, 'execAdbWithSerial'>

const PACKAGE_NAME = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/u
/** 设备端投递路径只允许固定根目录 + 事务 id + 编号文件名。 */
const DELIVERY_REMOTE_PATH =
  /^\/sdcard\/Download\/CCLink(?:\/[0-9A-Fa-f-]{1,64}(?:\/\d{2}-[\p{L}\p{N}._-]{1,120})?)?$/u

export class PhoneShellArgumentError extends Error {}

const DEVICE_GONE = /device .*not found|device offline|no devices|device unauthorized/iu

/** adb 报错是否表示设备已断开或未授权。 */
export function isDeviceGoneError(reason: unknown): boolean {
  return DEVICE_GONE.test(reason instanceof Error ? reason.message : String(reason))
}

/** POSIX 单引号引用；拒绝 NUL 和换行，避免在设备端拆成多条命令。 */
export function quoteShellArg(value: string): string {
  if (!value || /[\0\r\n]/u.test(value)) throw new PhoneShellArgumentError('设备命令参数无效')
  return `'${value.replace(/'/gu, `'\\''`)}'`
}

/** 包名只认目录内的受支持 App，并再做一次字符白名单。 */
export function shellPackageArg(packageName: string): string {
  if (!PACKAGE_NAME.test(packageName) || !phoneAppByPackage(packageName))
    throw new PhoneShellArgumentError('不支持的 App 包名')
  return quoteShellArg(packageName)
}

export function shellDeliveryPathArg(remotePath: string): string {
  if (!DELIVERY_REMOTE_PATH.test(remotePath))
    throw new PhoneShellArgumentError('设备端路径不在投递目录内')
  return quoteShellArg(remotePath)
}

async function shell(adb: SerialAdb, serial: string, args: string[], timeout?: number) {
  const { stdout } = await adb.execAdbWithSerial(serial, ['shell', ...args], { timeout })
  return stdout
}

/** `pm list packages` 输出 → 包名集合。 */
export function parsePackageList(output: string): Set<string> {
  return new Set(
    output
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('package:'))
      .map((line) => line.slice('package:'.length).trim()),
  )
}

/** 列出本机已安装且在目录里的 App。 */
export async function listInstalledPhoneApps(adb: SerialAdb, serial: string) {
  const installed = parsePackageList(await shell(adb, serial, ['pm', 'list', 'packages'], 30_000))
  return PHONE_APP_CATALOG.filter((item) => installed.has(item.packageName))
}

/** `pm path <pkg>`：未安装时输出为空或命令失败。 */
export async function isPhoneAppInstalled(
  adb: SerialAdb,
  serial: string,
  packageName: string,
): Promise<boolean> {
  const arg = shellPackageArg(packageName)
  try {
    const output = await shell(adb, serial, ['pm', 'path', arg])
    return /^package:/mu.test(output)
  } catch (reason) {
    if (isDeviceGoneError(reason)) throw reason
    return false
  }
}

export async function readDeviceSdk(adb: SerialAdb, serial: string): Promise<number | null> {
  try {
    const value = Number.parseInt(
      (await shell(adb, serial, ['getprop', 'ro.build.version.sdk'])).trim(),
      10,
    )
    return Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

/** 读取设备端文件大小；新系统用 stat，老系统退回 wc -c。读不到返回 null。 */
export async function readRemoteFileSize(
  adb: SerialAdb,
  serial: string,
  remotePath: string,
): Promise<number | null> {
  const arg = shellDeliveryPathArg(remotePath)
  for (const args of [
    ['stat', '-c', '%s', arg],
    ['wc', '-c', arg],
  ]) {
    try {
      const match = /^\s*(\d+)/u.exec(await shell(adb, serial, args))
      if (match) return Number(match[1])
    } catch {
      // 换下一种方式读取
    }
  }
  return null
}

function scanFailed(output: string): boolean {
  return /exception|error|denied|unknown/iu.test(output)
}

/**
 * 让系统媒体库收录刚传送的图片，使其出现在 App 的相册选择器里。
 * Android 10 及以上调用 MediaProvider 的 scan_file，失败或老系统再发扫描广播。
 * 返回 false 只表示扫描请求失败，不影响传送结论。
 */
export async function requestMediaScan(
  adb: SerialAdb,
  serial: string,
  remotePath: string,
  sdk: number | null,
): Promise<boolean> {
  shellDeliveryPathArg(remotePath)
  if (sdk === null || sdk >= 29) {
    const storagePath = remotePath.replace(/^\/sdcard\//u, '/storage/emulated/0/')
    try {
      const output = await shell(adb, serial, [
        'content',
        'call',
        '--uri',
        'content://media',
        '--method',
        'scan_file',
        '--arg',
        quoteShellArg(storagePath),
      ])
      if (!scanFailed(output)) return true
    } catch {
      // 退回广播
    }
  }
  const uri = 'file://' + encodeURI(remotePath)
  try {
    const output = await shell(adb, serial, [
      'am',
      'broadcast',
      '-a',
      'android.intent.action.MEDIA_SCANNER_SCAN_FILE',
      '-d',
      quoteShellArg(uri),
    ])
    return /Broadcast completed/iu.test(output) && !scanFailed(output)
  } catch {
    return false
  }
}

export type ScreenState = 'unlocked' | 'screen-off' | 'locked' | 'unknown'

/** 从 dumpsys power / dumpsys window policy 判断屏幕与锁屏；判断不了返回 unknown。 */
export function parseScreenState(power: string, windowPolicy: string): ScreenState {
  const wake = /mWakefulness=(\w+)/u.exec(power)?.[1]
  if (wake && wake !== 'Awake') return 'screen-off'
  const delegate = /KeyguardServiceDelegate[\s\S]*?showing=(true|false)/u.exec(windowPolicy)?.[1]
  if (
    delegate === 'true' ||
    /(?:mShowingLockscreen|mDreamingLockscreen|isStatusBarKeyguard|mKeyguardShowing)=true/u.test(
      windowPolicy,
    )
  )
    return 'locked'
  if (wake === 'Awake' && (delegate === 'false' || /mShowingLockscreen=false/u.test(windowPolicy)))
    return 'unlocked'
  return 'unknown'
}

export async function readScreenState(adb: SerialAdb, serial: string): Promise<ScreenState> {
  const [power, policy] = await Promise.all([
    shell(adb, serial, ['dumpsys', 'power']).catch(() => ''),
    shell(adb, serial, ['dumpsys', 'window', 'policy']).catch(() => ''),
  ])
  return parseScreenState(power, policy)
}

const RESUMED_ACTIVITY =
  /(?:mResumedActivity|topResumedActivity|ResumedActivity)\s*[:=]\s*ActivityRecord\{[^}]*?\s([A-Za-z][A-Za-z0-9_.]*)\/[^\s}]+/u
const FOCUSED_WINDOW = /mCurrentFocus=Window\{[^}]*?\s([A-Za-z][A-Za-z0-9_.]*)\/[^\s}]+/u

/** 从 dumpsys activity activities 取前台（resumed）App 包名；没有则看 window 焦点。 */
export function parseForegroundPackage(activities: string, windows = ''): string | null {
  return RESUMED_ACTIVITY.exec(activities)?.[1] ?? FOCUSED_WINDOW.exec(windows)?.[1] ?? null
}

export async function readForegroundPackage(
  adb: SerialAdb,
  serial: string,
): Promise<string | null> {
  const activities = await shell(adb, serial, ['dumpsys', 'activity', 'activities']).catch(() => '')
  const direct = parseForegroundPackage(activities)
  if (direct) return direct
  const windows = await shell(adb, serial, ['dumpsys', 'window', 'windows']).catch(() => '')
  return parseForegroundPackage('', windows)
}

/** 通过 LAUNCHER 入口启动 App；monkey 输出里没有注入成功即视为启动失败。 */
export async function launchPhoneApp(
  adb: SerialAdb,
  serial: string,
  packageName: string,
): Promise<boolean> {
  const arg = shellPackageArg(packageName)
  try {
    const output = await shell(adb, serial, [
      'monkey',
      '-p',
      arg,
      '-c',
      'android.intent.category.LAUNCHER',
      '1',
    ])
    return /Events injected:\s*1/u.test(output) && !/No activities found/iu.test(output)
  } catch {
    return false
  }
}
