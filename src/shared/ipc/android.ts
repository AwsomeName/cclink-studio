import { defineIpcCall } from './contract'
import type { PhoneAppPackage, PhoneAppPlatform } from './android-phone-apps'

export interface AndroidDeviceInfo {
  model: string
  androidVersion: string
  sdkVersion: string
  manufacturer: string
}

export interface PhysicalDevice {
  serial: string
  state: string
  isEmulator: boolean
  model?: string
}

/** 框架诊断用的 adb 链路快照：逐步记录失败原因，不把"没装 adb"和"没插手机"混成空列表。 */
export interface AndroidAdbDiagnostics {
  adbPath: string | null
  adbPathError?: string
  searchedPaths: string[]
  serverReachable: boolean
  serverError?: string
  devices: Array<{ serial: string; state: string }>
  boundSerial: string | null
}

export interface AndroidDiagnostics extends AndroidAdbDiagnostics {
  activeSerial: string | null
  activeSource: string | null
}

export interface AndroidPhysicalConnectedPayload {
  serial: string
  deviceInfo: AndroidDeviceInfo
}

export interface AndroidPhysicalConnectResult extends AndroidPhysicalConnectedPayload {
  success: boolean
}

export interface AndroidActionSuccess {
  success: boolean
  error?: string
}

export interface AndroidTypeTextResult extends AndroidActionSuccess {
  channel: 'scrcpy' | 'adb'
}

export interface AndroidScreenshotResult {
  image: string
  mimeType: string
}

export interface AndroidPackageListResult {
  packages: string[]
}

export interface AndroidDumpUiResult {
  xml: string
}

export interface AndroidCommandResult {
  result: string
}

export type StoreInstallStatus = 'already-installed' | 'installed' | 'failed'

export interface StoreInstallResult {
  status: StoreInstallStatus
  storeId: string
  displayName: string
  message?: string
}

/** 手机投递：只认本地工作空间 + 已登记手机投递事务 + 绑定 serial，不接受设备路径。 */
export interface AndroidPhoneDeliveryInput {
  workspacePath: string
  affairId: string
  serial: string
}

/** 设备步骤失败的原因：由主进程按真实 adb 结果判定，界面只负责说明。 */
export type AndroidPhoneStepFailureCode =
  | 'device-offline'
  | 'not-bound'
  | 'app-not-installed'
  | 'screen-off'
  | 'device-locked'
  | 'foreground-mismatch'
  | 'launch-failed'
  | 'transfer-failed'
  | 'size-mismatch'
  | 'record-failed'

export interface AndroidPhoneStepFailure {
  ok: false
  code: AndroidPhoneStepFailureCode
  message: string
}

export type AndroidPhoneDeliveryResult =
  | {
      ok: true
      serial: string
      files: Array<{ name: string; remotePath: string; size: number }>
      /** 媒体库扫描只是请求，失败不影响传送结论。 */
      mediaScan: { requested: number; failed: string[] }
      transferredAt: string
    }
  | AndroidPhoneStepFailure

export type AndroidPhoneOpenAppResult =
  | { ok: true; serial: string; packageName: string; openedAt: string }
  | (AndroidPhoneStepFailure & { foregroundPackage?: string })

/** 真机 App ↔ 全局账号绑定。账号本身归全局账号目录，这里只存引用。 */
export interface PhoneAppBinding {
  serial: string
  packageName: PhoneAppPackage
  platform: PhoneAppPlatform
  accountId: string
  deviceLabel?: string
  boundAt: string
}

export interface PhoneSupportedApp {
  platform: PhoneAppPlatform
  packageName: PhoneAppPackage
  label: string
  manualOnly: boolean
}

export interface AndroidPhoneWorkspaceInput {
  workspacePath: string
}

export interface AndroidListPhoneAppsInput extends AndroidPhoneWorkspaceInput {
  serial: string
}

export interface AndroidBindPhoneAppInput extends AndroidListPhoneAppsInput {
  packageName: string
  accountId: string
}

export interface AndroidUnbindPhoneAppInput extends AndroidListPhoneAppsInput {
  packageName: string
}

/** 旧版 localStorage 里的自由文本绑定，只用于一次性迁移。 */
export interface LegacyPhoneBinding {
  serial: string
  accountId: string
  appName: string
  deviceLabel?: string
}

export interface AndroidMigratePhoneBindingsInput extends AndroidPhoneWorkspaceInput {
  bindings: LegacyPhoneBinding[]
}

export interface PhoneBindingsResult {
  bindings: PhoneAppBinding[]
  /** 绑定文件损坏等需要告知用户的情况。 */
  notice?: string
}

export interface AndroidMigratePhoneBindingsResult extends PhoneBindingsResult {
  migrated: number
  unresolved: Array<LegacyPhoneBinding & { reason: string }>
}

export interface ScrcpyTouchPayload {
  action: number
  x: number
  y: number
  pressure: number
}

export interface ScrcpyVideoFrame {
  type: 'configuration' | 'data'
  data: ArrayBuffer
  keyframe?: boolean
  pts?: string
}

const MAX_ANDROID_EVENT_MESSAGE_LENGTH = 10_000
const MAX_SCRCPY_FRAME_BYTES = 64 * 1024 * 1024

export function parseAndroidEventMessage(value: unknown): string | null {
  return typeof value === 'string' && value.length <= MAX_ANDROID_EVENT_MESSAGE_LENGTH
    ? value
    : null
}

export function parseScrcpyVideoFrame(value: unknown): ScrcpyVideoFrame | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const frame = value as Partial<ScrcpyVideoFrame>
  if (frame.type !== 'configuration' && frame.type !== 'data') return null
  if (!(frame.data instanceof ArrayBuffer) || frame.data.byteLength > MAX_SCRCPY_FRAME_BYTES) {
    return null
  }
  if (frame.keyframe !== undefined && typeof frame.keyframe !== 'boolean') return null
  if (frame.pts !== undefined && !/^-?\d{1,32}$/u.test(frame.pts)) return null
  return value as ScrcpyVideoFrame
}

export interface AndroidApiContract {
  reconnect(): Promise<void>

  listPhysicalDevices(): Promise<PhysicalDevice[]>
  getDiagnostics(): Promise<AndroidDiagnostics>
  connectPhysical(serial: string): Promise<AndroidPhysicalConnectResult>
  disconnectPhysical(): Promise<AndroidActionSuccess>

  onStoreInstallProgress(callback: (msg: string) => void): () => void
  retryStoreInstall(): Promise<StoreInstallResult>

  tap(x: number, y: number): Promise<AndroidActionSuccess>
  swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    duration?: number,
  ): Promise<AndroidActionSuccess>
  pressKey(key: string): Promise<AndroidActionSuccess>
  typeText(text: string): Promise<AndroidTypeTextResult>
  screenshot(): Promise<AndroidScreenshotResult>
  getDeviceInfo(): Promise<AndroidDeviceInfo>
  listPackages(filter?: string): Promise<AndroidPackageListResult>

  getDeviceId(): Promise<string | null>
  dumpUi(): Promise<AndroidDumpUiResult>
  installApk(path: string): Promise<AndroidCommandResult>
  pushPhoneDelivery(input: AndroidPhoneDeliveryInput): Promise<AndroidPhoneDeliveryResult>
  openPhoneDeliveryApp(input: AndroidPhoneDeliveryInput): Promise<AndroidPhoneOpenAppResult>
  listPhoneApps(input: AndroidListPhoneAppsInput): Promise<PhoneSupportedApp[]>
  getPhoneBindings(input: AndroidPhoneWorkspaceInput): Promise<PhoneBindingsResult>
  bindPhoneApp(input: AndroidBindPhoneAppInput): Promise<PhoneBindingsResult>
  unbindPhoneApp(input: AndroidUnbindPhoneAppInput): Promise<PhoneBindingsResult>
  migrateLegacyPhoneBindings(
    input: AndroidMigratePhoneBindingsInput,
  ): Promise<AndroidMigratePhoneBindingsResult>

  connectMirror(deviceId: string): Promise<void>
  disconnectMirror(): Promise<void>
  sendTouch(data: ScrcpyTouchPayload): void
  onVideoFrame(callback: (frame: ScrcpyVideoFrame) => void): () => void
  onMirrorError(callback: (error: string) => void): () => void
  onMirrorDisconnected(callback: () => void): () => void
}

export const androidIpc = {
  reconnect: defineIpcCall<[], void>('android:reconnect'),
  listPhysicalDevices: defineIpcCall<[], PhysicalDevice[]>('android:listPhysicalDevices'),
  getDiagnostics: defineIpcCall<[], AndroidDiagnostics>('android:getDiagnostics'),
  connectPhysical: defineIpcCall<[serial: string], AndroidPhysicalConnectResult>(
    'android:connectPhysical',
  ),
  disconnectPhysical: defineIpcCall<[], AndroidActionSuccess>('android:disconnectPhysical'),
  retryStoreInstall: defineIpcCall<[], StoreInstallResult>('android:retryStoreInstall'),
  tap: defineIpcCall<[x: number, y: number], AndroidActionSuccess>('android:tap'),
  swipe: defineIpcCall<
    [x1: number, y1: number, x2: number, y2: number, duration: number | undefined],
    AndroidActionSuccess
  >('android:swipe'),
  pressKey: defineIpcCall<[key: string], AndroidActionSuccess>('android:pressKey'),
  typeText: defineIpcCall<[text: string], AndroidTypeTextResult>('android:typeText'),
  screenshot: defineIpcCall<[], AndroidScreenshotResult>('android:screenshot'),
  getDeviceInfo: defineIpcCall<[], AndroidDeviceInfo>('android:getDeviceInfo'),
  listPackages: defineIpcCall<[filter: string | undefined], AndroidPackageListResult>(
    'android:listPackages',
  ),
  getDeviceId: defineIpcCall<[], string | null>('android:getDeviceId'),
  dumpUi: defineIpcCall<[], AndroidDumpUiResult>('android:dumpUi'),
  installApk: defineIpcCall<[path: string], AndroidCommandResult>('android:installApk'),
  pushPhoneDelivery: defineIpcCall<[input: AndroidPhoneDeliveryInput], AndroidPhoneDeliveryResult>(
    'android:pushPhoneDelivery',
  ),
  openPhoneDeliveryApp: defineIpcCall<
    [input: AndroidPhoneDeliveryInput],
    AndroidPhoneOpenAppResult
  >('android:openPhoneDeliveryApp'),
  listPhoneApps: defineIpcCall<[input: AndroidListPhoneAppsInput], PhoneSupportedApp[]>(
    'android:listPhoneApps',
  ),
  getPhoneBindings: defineIpcCall<[input: AndroidPhoneWorkspaceInput], PhoneBindingsResult>(
    'android:getPhoneBindings',
  ),
  bindPhoneApp: defineIpcCall<[input: AndroidBindPhoneAppInput], PhoneBindingsResult>(
    'android:bindPhoneApp',
  ),
  unbindPhoneApp: defineIpcCall<[input: AndroidUnbindPhoneAppInput], PhoneBindingsResult>(
    'android:unbindPhoneApp',
  ),
  migrateLegacyPhoneBindings: defineIpcCall<
    [input: AndroidMigratePhoneBindingsInput],
    AndroidMigratePhoneBindingsResult
  >('android:migrateLegacyPhoneBindings'),
  connectMirror: defineIpcCall<[deviceId: string], void>('scrcpy:connect'),
  disconnectMirror: defineIpcCall<[], void>('scrcpy:disconnect'),
} as const

export const androidIpcEvents = {
  storeInstallProgress: 'android:storeInstallProgress',
  touch: 'scrcpy:touch',
  videoFrame: 'scrcpy:videoFrame',
  mirrorError: 'scrcpy:error',
  mirrorDisconnected: 'scrcpy:disconnected',
} as const
