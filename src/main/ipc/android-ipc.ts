import type { BrowserWindow } from 'electron'
import { androidIpcContracts, scrcpyTouchSchema } from '../../shared/ipc/android-contract'
import { androidIpcEvents } from '../../shared/ipc/android'
import type { AdbBridge } from '../android/adb-bridge'
import type { ScrcpyBridge } from '../android/scrcpy-bridge'
import type { ActiveDeviceManager } from '../android/active-device-manager'
import type { PhysicalDeviceManager } from '../android/physical-device-manager'
import { executeAndroidAction } from '../android/android-actions'
import { ensureStoreInstalled } from '../android/store-installer'
import type { FileService } from '../fs/file-service'
import type { WebAffair } from '../../shared/web-affairs/web-affair-types'
import type {
  AndroidPhoneDeliveryInput,
  AndroidPhoneDeliveryResult,
  AndroidPhoneOpenAppResult,
  AndroidPhoneStepFailure,
  AndroidMigratePhoneBindingsResult,
  PhysicalDevice,
} from '../../shared/ipc/android'
import {
  isPhoneAppManualOnly,
  phoneAppByPackage,
  phoneAppForLegacyName,
  type PhoneAppPlatform,
} from '../../shared/ipc/android-phone-apps'
import {
  openAndVerifyPhoneApp,
  planPhoneDelivery,
  transferPhoneDelivery,
} from '../android/phone-delivery'
import type { PhoneBindingDraft, PhoneBindingStore } from '../android/phone-binding-store'
import type { KnownAndroidStore } from '../android/known-android-store'
import {
  isPhoneAppInstalled,
  listInstalledPhoneApps,
  readScreenState,
} from '../android/phone-shell'
import type { PhoneDeviceStepReport } from '../web-affairs/web-affair-service'
import {
  registerTrustedIpcContract,
  registerTrustedIpcListener,
  type TrustedRendererGuard,
} from './trusted-renderer-guard'

/**
 * 手机投递需要的宿主能力。绑定归 PhoneBindingStore，发布进度归 WebAffair；
 * IPC 只负责核对并把真实设备结果交给它们。
 */
export interface PhoneDeliveryHost {
  bindings: PhoneBindingStore
  resolveWorkspaceId(workspacePath: string): Promise<string | null>
  /** 账号可用时返回其网站平台（识别不了为 null）。 */
  accountPlatform(
    accountId: string,
  ): { ok: true; platform: PhoneAppPlatform | null } | { ok: false; message: string }
  /** 核对事务、工作空间、账号；传送步骤还核对定稿与配图未变。 */
  prepareAffair(input: {
    workspacePath: string
    workspaceId: string
    affairId: string
    checkMaterials: boolean
  }): Promise<WebAffair>
  record(
    affair: WebAffair,
    workspaceId: string,
    report: PhoneDeviceStepReport,
  ): Promise<{ ok: true } | { ok: false; message: string }>
}

/**
 * 注册 Android 相关的 IPC 处理器。
 *
 * Android 只保留用户自有真机连接与操控。
 * 对标 ipc/browser-ipc.ts
 */
export function registerAndroidIpc(
  adbBridge: AdbBridge,
  mainWindow: BrowserWindow,
  scrcpyBridge: ScrcpyBridge,
  activeDeviceManager: ActiveDeviceManager,
  physicalDeviceManager: PhysicalDeviceManager,
  trustedRendererGuard: TrustedRendererGuard,
  fileService?: FileService | null,
  phoneDelivery?: PhoneDeliveryHost,
  knownAndroidStore?: KnownAndroidStore,
): void {
  const workspaceIdFor = async (rendererId: number, workspacePath: string): Promise<string> => {
    if (!fileService?.canActivateWorkspace(rendererId, workspacePath))
      throw new Error('当前窗口无权访问该工作空间')
    if (!phoneDelivery) throw new Error('手机投递服务不可用')
    const workspaceId = await phoneDelivery.resolveWorkspaceId(workspacePath)
    if (!workspaceId) throw new Error('工作空间不可用')
    return workspaceId
  }
  const onlineDevice = async (serial: string): Promise<PhysicalDevice | null> => {
    const devices = await physicalDeviceManager.listPhysicalDevices()
    const device = devices.find((item) => item.serial === serial)
    return device && !device.isEmulator && device.state === 'device' ? device : null
  }
  const requireOnlineDevice = async (serial: string): Promise<PhysicalDevice> => {
    const device = await onlineDevice(serial)
    if (!device) throw new Error('手机未在线或未授权，请先连接并在手机上允许调试')
    return device
  }
  const checkAccount = (accountId: string, platform: PhoneAppPlatform, label: string) => {
    const account = phoneDelivery?.accountPlatform(accountId)
    if (!account) return '账号目录不可用'
    if (!account.ok) return account.message
    if (account.platform !== platform) return `该账号不是${label}账号，不能绑定到${label} App`
    return null
  }
  // 同一事务同一时刻只允许一个设备步骤，防重复点击。
  const deliveriesInFlight = new Set<string>()

  /**
   * 设备步骤公共流程：权限 → 事务 → serial/包名与绑定一致 → 设备在线 → 执行 → 记录到 WebAffair。
   * 设备层面的失败写进对应步骤的说明，步骤保持可重试；权限和参数问题直接拒绝。
   */
  const runDeviceStep = async <Result extends { ok: boolean }>(
    rendererId: number,
    input: AndroidPhoneDeliveryInput,
    step: 'transfer' | 'open-app',
    execute: (affair: WebAffair) => Promise<{ result: Result; report?: PhoneDeviceStepReport }>,
  ): Promise<Result | AndroidPhoneStepFailure> => {
    const workspaceId = await workspaceIdFor(rendererId, input.workspacePath)
    const host = phoneDelivery!
    if (deliveriesInFlight.has(input.affairId)) throw new Error('该手机投递正在处理上一步')
    deliveriesInFlight.add(input.affairId)
    try {
      const affair = await host.prepareAffair({
        workspacePath: input.workspacePath,
        workspaceId,
        affairId: input.affairId,
        checkMaterials: step === 'transfer',
      })
      const phone = affair.phoneDelivery!
      if (phone.serial !== input.serial) throw new Error('只能在任务登记的原手机上继续')
      const index = step === 'transfer' ? 0 : 1
      if (step === 'open-app' && !phone.packageName)
        throw new Error('该手机投递创建于旧版本，没有绑定 App')
      if (affair.flow.nodes[index]?.status !== 'ready') throw new Error('这一步当前不能执行')
      const fail = async (failure: AndroidPhoneStepFailure) => {
        await host.record(affair, workspaceId, { step, outcome: 'failed', note: failure.message })
        return failure
      }
      const accountId = affair.accountIds[0]
      const { bindings } = await host.bindings.list(workspaceId)
      const bound = bindings.some(
        (item) =>
          item.serial === phone.serial &&
          item.accountId === accountId &&
          (!phone.packageName || item.packageName === phone.packageName),
      )
      if (!bound)
        return await fail({
          ok: false,
          code: 'not-bound',
          message: '该手机与账号的 App 绑定已变化，请在手机管理中恢复原绑定后重试',
        })
      if (!(await onlineDevice(phone.serial)))
        return await fail({
          ok: false,
          code: 'device-offline',
          message: '手机未在线或未授权，请重新连接后重试',
        })
      const { result, report } = await execute(affair)
      if (!result.ok) return await fail(result as unknown as AndroidPhoneStepFailure)
      const saved = await host.record(affair, workspaceId, report!)
      if (!saved.ok)
        return {
          ok: false,
          code: 'record-failed',
          message: `手机上已完成，但任务记录未更新：${saved.message}`,
        }
      return result
    } finally {
      deliveriesInFlight.delete(input.affairId)
    }
  }

  registerTrustedIpcContract(
    androidIpcContracts.pushPhoneDelivery,
    trustedRendererGuard,
    (event, input) =>
      runDeviceStep<AndroidPhoneDeliveryResult>(
        event.sender.id,
        input,
        'transfer',
        async (affair) => {
          const files = await planPhoneDelivery({
            affair,
            serial: input.serial,
            workspacePath: input.workspacePath,
          })
          const result = await transferPhoneDelivery(adbBridge, input.serial, affair.id, files)
          if (!result.ok) return { result }
          const images = result.mediaScan.requested + result.mediaScan.failed.length
          const scan = !images
            ? ''
            : result.mediaScan.failed.length
              ? `；${result.mediaScan.failed.length} 张图片未能请求媒体库扫描，App 相册里可能暂时看不到，可在手机文件管理的 Download/CCLink 中找到`
              : `；已请求媒体库收录 ${images} 张图片`
          return {
            result,
            report: {
              step: 'transfer',
              outcome: 'completed',
              count: files.length,
              note: `已传送 ${files.length} 个文件到 Download/CCLink/${affair.id}，大小已核对${scan}`,
            },
          }
        },
      ),
  )

  registerTrustedIpcContract(
    androidIpcContracts.openPhoneDeliveryApp,
    trustedRendererGuard,
    (event, input) =>
      runDeviceStep<AndroidPhoneOpenAppResult>(
        event.sender.id,
        input,
        'open-app',
        async (affair) => {
          const packageName = affair.phoneDelivery!.packageName!
          const result = await openAndVerifyPhoneApp(adbBridge, input.serial, packageName)
          if (!result.ok) return { result }
          const label = phoneAppByPackage(packageName)?.label ?? packageName
          return {
            result,
            report: {
              step: 'open-app',
              outcome: 'completed',
              packageName,
              note: `已在手机打开${label}，并确认前台是${label}`,
            },
          }
        },
      ),
  )

  registerTrustedIpcContract(
    androidIpcContracts.listPhoneApps,
    trustedRendererGuard,
    async (event, input) => {
      await workspaceIdFor(event.sender.id, input.workspacePath)
      await requireOnlineDevice(input.serial)
      const apps = await listInstalledPhoneApps(adbBridge, input.serial)
      return apps.map((app) => ({
        platform: app.platform,
        packageName: app.packageName,
        label: app.label,
        manualOnly: isPhoneAppManualOnly(app),
      }))
    },
  )

  registerTrustedIpcContract(
    androidIpcContracts.getPhoneBindings,
    trustedRendererGuard,
    async (event, input) =>
      phoneDelivery!.bindings.list(await workspaceIdFor(event.sender.id, input.workspacePath)),
  )

  /** 绑定前核对：真机在线、App 确实已安装、账号可用且与 App 同平台。 */
  registerTrustedIpcContract(
    androidIpcContracts.bindPhoneApp,
    trustedRendererGuard,
    async (event, input) => {
      const workspaceId = await workspaceIdFor(event.sender.id, input.workspacePath)
      const app = phoneAppByPackage(input.packageName)
      if (!app) throw new Error('不支持该 App')
      const mismatch = checkAccount(input.accountId, app.platform, app.label)
      if (mismatch) throw new Error(mismatch)
      const device = await requireOnlineDevice(input.serial)
      if (!(await isPhoneAppInstalled(adbBridge, input.serial, app.packageName)))
        throw new Error(`这台手机没有安装${app.label}，不能绑定`)
      return phoneDelivery!.bindings.upsert(workspaceId, {
        serial: input.serial,
        packageName: app.packageName,
        platform: app.platform,
        accountId: input.accountId,
        ...(device.model && { deviceLabel: device.model.slice(0, 256) }),
      })
    },
  )

  registerTrustedIpcContract(
    androidIpcContracts.unbindPhoneApp,
    trustedRendererGuard,
    async (event, input) =>
      phoneDelivery!.bindings.remove(
        await workspaceIdFor(event.sender.id, input.workspacePath),
        input.serial,
        input.packageName,
      ),
  )

  /**
   * 一次性迁移旧 localStorage 绑定：名称精确对应到目录 App 且账号同平台才迁移，
   * 其余原样退回并说明原因，由用户重选。
   */
  registerTrustedIpcContract(
    androidIpcContracts.migrateLegacyPhoneBindings,
    trustedRendererGuard,
    async (event, input): Promise<AndroidMigratePhoneBindingsResult> => {
      const workspaceId = await workspaceIdFor(event.sender.id, input.workspacePath)
      const unresolved: AndroidMigratePhoneBindingsResult['unresolved'] = []
      const candidates: Array<{
        legacy: (typeof input.bindings)[number]
        draft: PhoneBindingDraft
      }> = []
      for (const legacy of input.bindings) {
        const app = phoneAppForLegacyName(legacy.appName)
        if (!app) {
          unresolved.push({ ...legacy, reason: `无法识别 App「${legacy.appName}」，请重新选择` })
          continue
        }
        const mismatch = checkAccount(legacy.accountId, app.platform, app.label)
        if (mismatch) {
          unresolved.push({ ...legacy, reason: mismatch })
          continue
        }
        candidates.push({
          legacy,
          draft: {
            serial: legacy.serial,
            packageName: app.packageName,
            platform: app.platform,
            accountId: legacy.accountId,
            ...(legacy.deviceLabel && { deviceLabel: legacy.deviceLabel }),
          },
        })
      }
      const saved = await phoneDelivery!.bindings.importMigratedBindings(
        workspaceId,
        candidates.map((item) => item.draft),
      )
      for (const { legacy, draft } of candidates) {
        if (!saved.imported.includes(draft))
          unresolved.push({ ...legacy, reason: '这台手机的该 App 已绑定其他账号，请确认后重选' })
      }
      return {
        bindings: saved.bindings,
        ...(saved.notice && { notice: saved.notice }),
        migrated: saved.imported.length,
        unresolved,
      }
    },
  )

  // ─── ADB 操控（通过共享 Action Executor） ───

  /** 获取 deviceId（scrcpy 连接需要） */
  registerTrustedIpcContract(androidIpcContracts.getDeviceId, trustedRendererGuard, () => {
    return adbBridge.getDeviceId()
  })

  /** 点击 */
  registerTrustedIpcContract(
    androidIpcContracts.tap,
    trustedRendererGuard,
    async (_event, x, y) => {
      return executeAndroidAction(adbBridge, {
        type: 'tap',
        x,
        y,
      })
    },
  )

  /** 滑动 */
  registerTrustedIpcContract(
    androidIpcContracts.swipe,
    trustedRendererGuard,
    async (_event, x1, y1, x2, y2, duration) => {
      return executeAndroidAction(adbBridge, {
        type: 'swipe',
        x1,
        y1,
        x2,
        y2,
        duration,
      })
    },
  )

  /** 按键 */
  registerTrustedIpcContract(
    androidIpcContracts.pressKey,
    trustedRendererGuard,
    async (_event, key) => executeAndroidAction(adbBridge, { type: 'pressKey', key }),
  )

  /** 输入文本（优先 scrcpy 通道，支持中文） */
  registerTrustedIpcContract(
    androidIpcContracts.typeText,
    trustedRendererGuard,
    async (_event, text) => {
      return executeAndroidAction(adbBridge, { type: 'typeText', text }, scrcpyBridge)
    },
  )

  /** 截图 */
  registerTrustedIpcContract(androidIpcContracts.screenshot, trustedRendererGuard, async () => {
    return executeAndroidAction(adbBridge, { type: 'screenshot' })
  })

  /** 获取设备信息 */
  registerTrustedIpcContract(androidIpcContracts.getDeviceInfo, trustedRendererGuard, async () => {
    return executeAndroidAction(adbBridge, { type: 'deviceInfo' })
  })

  /** 列出已安装应用 */
  registerTrustedIpcContract(
    androidIpcContracts.listPackages,
    trustedRendererGuard,
    async (_event, filter) => {
      return executeAndroidAction(adbBridge, {
        type: 'listPackages',
        filter,
      })
    },
  )

  // ─── 新增：缺失的 IPC Handler ───

  /** 导出 UI 层级 XML */
  registerTrustedIpcContract(androidIpcContracts.dumpUi, trustedRendererGuard, async () => {
    return executeAndroidAction(adbBridge, { type: 'dumpUi' })
  })

  /** 安装 APK */
  registerTrustedIpcContract(
    androidIpcContracts.installApk,
    trustedRendererGuard,
    async (event, path) => {
      if (fileService) {
        await fileService.withAccess({ rendererId: event.sender.id }, () =>
          fileService.assertReadableFile(path),
        )
      }
      return executeAndroidAction(adbBridge, {
        type: 'installApk',
        path,
      })
    },
  )

  /**
   * 手动重试应用商店引导安装
   *
   * 开机自检失败后，用户在 UI 点「重试」时调用；
   * 复用 ensureStoreInstalled，进度通过 android:storeInstallProgress 推送，
   * 返回最终结果（渲染进程据此更新提示）。
   */
  registerTrustedIpcContract(
    androidIpcContracts.retryStoreInstall,
    trustedRendererGuard,
    async () => {
      return ensureStoreInstalled(adbBridge, (msg) => {
        if (!mainWindow.isDestroyed()) {
          mainWindow.webContents.send(androidIpcEvents.storeInstallProgress, msg)
        }
      })
    },
  )

  // ─── 物理真机 ───

  /** 发现物理真机（非 emulator-*，含 unauthorized 便于 UI 引导授权） */
  registerTrustedIpcContract(
    androidIpcContracts.listPhysicalDevices,
    trustedRendererGuard,
    async () => {
      return await physicalDeviceManager.listPhysicalDevices()
    },
  )

  /** 主机管理工作台只读快照：adb 可用性 + 实时设备 + 已记忆 Wi-Fi 备注记录 + 当前活跃设备 */
  registerTrustedIpcContract(
    androidIpcContracts.getHostsSnapshot,
    trustedRendererGuard,
    async () => {
      const known = knownAndroidStore ? await knownAndroidStore.list() : { devices: [] }
      const adbAvailable = await physicalDeviceManager.isAdbAvailable()
      if (!adbAvailable) {
        return {
          adbAvailable: false,
          devices: [],
          knownDevices: known.devices,
          activeSerial: activeDeviceManager.getSerial(),
          ...(known.notice ? { knownDevicesNotice: known.notice } : {}),
        }
      }
      const devices = await physicalDeviceManager.listPhysicalDevices()
      if (knownAndroidStore) {
        const knownAddresses = new Set(known.devices.map((item) => item.address))
        await Promise.all(
          devices
            .filter((item) => item.state === 'device' && knownAddresses.has(item.serial))
            .map((item) =>
              knownAndroidStore
                .touchByAddress(item.serial, {
                  model: item.model,
                  androidVersion: item.androidVersion,
                })
                .catch(() => undefined),
            ),
        )
      }
      const latestKnown = knownAndroidStore ? await knownAndroidStore.list() : known
      return {
        adbAvailable: true,
        devices,
        knownDevices: latestKnown.devices,
        activeSerial: activeDeviceManager.getSerial(),
        ...(latestKnown.notice ? { knownDevicesNotice: latestKnown.notice } : {}),
      }
    },
  )

  /** Android 11+ 无线调试配对（配对码用完即焚、不落盘、不写日志） */
  registerTrustedIpcContract(
    androidIpcContracts.pairWifi,
    trustedRendererGuard,
    async (_event, input) => {
      const result = await physicalDeviceManager.pairWifi(input.address, input.pairingCode)
      return { success: result.ok, address: input.address, message: result.message }
    },
  )

  /** 连接 Wi-Fi ADB 设备；成功时按需写入或更新已记忆 Wi-Fi 设备的备注名与地址 */
  registerTrustedIpcContract(
    androidIpcContracts.connectWifi,
    trustedRendererGuard,
    async (_event, input) => {
      const result = await physicalDeviceManager.connectWifi(input.address)
      if (!result.ok) {
        return { success: false, address: input.address, message: result.message }
      }
      let knownDevice = undefined
      if (knownAndroidStore) {
        const liveDevices = await physicalDeviceManager.listPhysicalDevices().catch(() => [])
        const matched = liveDevices.find((item) => item.serial === input.address)
        const existingList = (await knownAndroidStore.list()).devices
        const existing =
          (input.knownId ? existingList.find((item) => item.id === input.knownId) : undefined) ??
          existingList.find((item) => item.address === input.address)
        const name =
          input.name?.trim() ||
          existing?.name ||
          matched?.model?.trim() ||
          `Android (${input.address})`
        const saved = await knownAndroidStore.upsert({
          ...(existing?.id ? { id: existing.id } : {}),
          name,
          address: input.address,
          ...(input.note !== undefined ? { note: input.note } : {}),
          ...(matched?.model ? { model: matched.model } : {}),
          ...(matched?.androidVersion ? { androidVersion: matched.androidVersion } : {}),
        })
        await knownAndroidStore
          .touchByAddress(input.address, {
            model: matched?.model,
            androidVersion: matched?.androidVersion,
          })
          .catch(() => undefined)
        knownDevice = saved.device
      }
      return {
        success: true,
        address: input.address,
        message: result.message,
        ...(knownDevice ? { knownDevice } : {}),
      }
    },
  )

  /** 断开 Wi-Fi ADB 设备连接（保留已记忆备注记录，便于后续重连） */
  registerTrustedIpcContract(
    androidIpcContracts.disconnectWifi,
    trustedRendererGuard,
    async (_event, address) => {
      const result = await physicalDeviceManager.disconnectWifi(address)
      return { success: result.ok, address, message: result.message }
    },
  )

  /** 将已连 USB 设备切换至 adb tcpip 固定端口 */
  registerTrustedIpcContract(
    androidIpcContracts.enableTcpip,
    trustedRendererGuard,
    async (_event, input) => {
      const result = await physicalDeviceManager.enableTcpip(input.serial, input.port)
      return {
        success: result.ok,
        port: result.port,
        ...(result.ip ? { ip: result.ip } : {}),
        ...(result.address ? { address: result.address } : {}),
        message: result.message,
      }
    },
  )

  /** 新增或更新已知 Wi-Fi 设备备注与地址 */
  registerTrustedIpcContract(
    androidIpcContracts.upsertKnownDevice,
    trustedRendererGuard,
    async (_event, input) => {
      if (!knownAndroidStore) throw new Error('已知设备存储服务未就绪')
      return await knownAndroidStore.upsert(input)
    },
  )

  /** 删除已知 Wi-Fi 设备记录 */
  registerTrustedIpcContract(
    androidIpcContracts.removeKnownDevice,
    trustedRendererGuard,
    async (_event, id) => {
      if (!knownAndroidStore) throw new Error('已知设备存储服务未就绪')
      return await knownAndroidStore.remove(id)
    },
  )

  /** 读取指定在线设备的亮屏/锁屏状态（只读，不切换全局活跃设备） */
  registerTrustedIpcContract(
    androidIpcContracts.getDeviceScreenState,
    trustedRendererGuard,
    async (_event, serial) => {
      const device = await onlineDevice(serial)
      if (!device) return { serial, state: 'unknown' as const }
      const state = await readScreenState(adbBridge, serial)
      return { serial, state }
    },
  )

  /** 框架诊断：adb 链路 + 当前活跃设备，不执行任何设备操作 */
  registerTrustedIpcContract(
    androidIpcContracts.getDiagnostics,
    trustedRendererGuard,
    async () => ({
      ...(await adbBridge.getDiagnostics()),
      activeSerial: activeDeviceManager.getSerial(),
      activeSource: activeDeviceManager.getSource(),
    }),
  )

  /**
   * 连接物理真机。
   * 连接后 activeDeviceManager 切到 physical，AgentDeviceManager / scrcpy 联动。
   */
  registerTrustedIpcContract(
    androidIpcContracts.connectPhysical,
    trustedRendererGuard,
    async (_event, serial) => {
      const { deviceInfo } = await physicalDeviceManager.connect(serial)
      return { success: true, serial, deviceInfo }
    },
  )

  /** 断开物理真机 */
  registerTrustedIpcContract(
    androidIpcContracts.disconnectPhysical,
    trustedRendererGuard,
    async () => {
      await physicalDeviceManager.disconnect()
      return { success: true }
    },
  )

  // ─── Scrcpy 投屏 ───

  const subscribe = async (serial: string | null, leaseId: string) => {
    if (!serial || serial !== activeDeviceManager.getSerial() || serial !== adbBridge.getDeviceId())
      throw Error('真机未连接或已切换')
    await scrcpyBridge.leases.acquire(serial, 'view:' + leaseId)
  }
  registerTrustedIpcContract(
    androidIpcContracts.reconnect,
    trustedRendererGuard,
    (_event, leaseId) => subscribe(activeDeviceManager.getSerial(), leaseId),
  )
  registerTrustedIpcContract(
    androidIpcContracts.connectMirror,
    trustedRendererGuard,
    (_event, serial, leaseId) => subscribe(serial, leaseId),
  )

  /** 断开 scrcpy 投屏 */
  registerTrustedIpcContract(
    androidIpcContracts.disconnectMirror,
    trustedRendererGuard,
    async (_event, leaseId) => {
      await scrcpyBridge.leases.release('view:' + leaseId)
    },
  )

  /** 触摸事件（渲染进程 → 主进程，用于注入到设备） */
  registerTrustedIpcListener(androidIpcEvents.touch, trustedRendererGuard, (_event, data) => {
    const parsed = scrcpyTouchSchema.safeParse(data)
    if (!parsed.success) {
      console.warn('[AndroidIpc] 已丢弃非法触摸事件')
      return
    }
    scrcpyBridge
      .injectTouch(parsed.data.action, parsed.data.x, parsed.data.y, parsed.data.pressure)
      .catch((err: Error) => {
        console.warn('[AndroidIpc] injectTouch 失败:', err.message)
      })
  })
}
