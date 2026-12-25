import { absolutePathSchema } from './input-schema'
import path from 'node:path'
import { z } from 'zod'
import {
  bindIpcParser,
  ipcArgs,
  type IpcInvokeContract,
  type IpcInvokeDefinition,
} from './contract'
import { androidIpc } from './android'
import { PHONE_APP_PACKAGES } from './android-phone-apps'

function bindLegacyNoArgs<Result>(
  definition: IpcInvokeDefinition<[], Result>,
): IpcInvokeContract<[], Result> {
  return bindIpcParser(definition, () => ipcArgs())
}

function bindAsyncParser<Args extends unknown[], Result>(
  definition: IpcInvokeDefinition<Args, Result>,
  parseArgs: (args: unknown[]) => Args,
): IpcInvokeContract<Args, Result> {
  return bindIpcParser(definition, parseArgs, async (error): Promise<Result> => {
    throw error
  })
}

export const androidCoordinateSchema = z.number().finite().min(0).max(1_000_000)
export const androidSwipeDurationSchema = z.number().int().min(0).max(60_000).optional()
export const androidKeySchema = z.string().trim().min(1).max(64)
export const androidTextSchema = z.string().max(10_000)
export const androidPackageFilterSchema = z
  .string()
  .max(256)
  .regex(/^[A-Za-z0-9._-]*$/)
  .optional()
export const androidDeviceIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine((value) => !/[\0\r\n]/.test(value), '设备 ID 包含非法控制字符')
export const androidApkPathSchema = z
  .string()
  .min(1)
  .max(32_768)
  .refine((value) => !value.includes('\0'), 'APK 路径包含非法控制字符')
  .refine((value) => path.isAbsolute(value), 'APK 路径必须是绝对路径')
  .refine((value) => value.toLowerCase().endsWith('.apk'), '只能安装 APK 文件')

export const androidPhoneDeliverySchema = z
  .object({
    workspacePath: absolutePathSchema,
    affairId: z.uuid(),
    serial: androidDeviceIdSchema,
  })
  .strict()

const phoneWorkspaceShape = { workspacePath: absolutePathSchema }
const phoneAccountIdSchema = z.uuid()
/** 只接受目录内的包名：它会进入设备 shell，不允许任意字符串。 */
export const androidPhoneAppPackageSchema = z.enum(PHONE_APP_PACKAGES)

export const androidPhoneWorkspaceSchema = z.object(phoneWorkspaceShape).strict()
export const androidListPhoneAppsSchema = z
  .object({ ...phoneWorkspaceShape, serial: androidDeviceIdSchema })
  .strict()
export const androidBindPhoneAppSchema = z
  .object({
    ...phoneWorkspaceShape,
    serial: androidDeviceIdSchema,
    packageName: androidPhoneAppPackageSchema,
    accountId: phoneAccountIdSchema,
  })
  .strict()
export const androidUnbindPhoneAppSchema = z
  .object({
    ...phoneWorkspaceShape,
    serial: androidDeviceIdSchema,
    packageName: androidPhoneAppPackageSchema,
  })
  .strict()
export const androidLegacyPhoneBindingSchema = z
  .object({
    serial: androidDeviceIdSchema,
    accountId: z.string().trim().min(1).max(128),
    appName: z.string().max(64),
    deviceLabel: z.string().max(256).optional(),
  })
  .strict()
export const androidMigratePhoneBindingsSchema = z
  .object({
    ...phoneWorkspaceShape,
    bindings: z.array(androidLegacyPhoneBindingSchema).max(200),
  })
  .strict()

export const scrcpyTouchSchema = z
  .object({
    action: z.number().int().min(0).max(2),
    x: androidCoordinateSchema,
    y: androidCoordinateSchema,
    pressure: z.number().finite().min(0).max(1),
  })
  .strict()

export const androidIpcContracts = {
  reconnect: bindLegacyNoArgs(androidIpc.reconnect),
  listPhysicalDevices: bindLegacyNoArgs(androidIpc.listPhysicalDevices),
  getDiagnostics: bindLegacyNoArgs(androidIpc.getDiagnostics),
  connectPhysical: bindAsyncParser(androidIpc.connectPhysical, (args) =>
    ipcArgs(androidDeviceIdSchema.parse(args[0])),
  ),
  disconnectPhysical: bindLegacyNoArgs(androidIpc.disconnectPhysical),
  retryStoreInstall: bindLegacyNoArgs(androidIpc.retryStoreInstall),
  tap: bindAsyncParser(androidIpc.tap, (args) =>
    ipcArgs(androidCoordinateSchema.parse(args[0]), androidCoordinateSchema.parse(args[1])),
  ),
  swipe: bindAsyncParser(androidIpc.swipe, (args) =>
    ipcArgs(
      androidCoordinateSchema.parse(args[0]),
      androidCoordinateSchema.parse(args[1]),
      androidCoordinateSchema.parse(args[2]),
      androidCoordinateSchema.parse(args[3]),
      androidSwipeDurationSchema.parse(args[4]),
    ),
  ),
  pressKey: bindAsyncParser(androidIpc.pressKey, (args) =>
    ipcArgs(androidKeySchema.parse(args[0])),
  ),
  typeText: bindAsyncParser(androidIpc.typeText, (args) =>
    ipcArgs(androidTextSchema.parse(args[0])),
  ),
  screenshot: bindLegacyNoArgs(androidIpc.screenshot),
  getDeviceInfo: bindLegacyNoArgs(androidIpc.getDeviceInfo),
  listPackages: bindAsyncParser(androidIpc.listPackages, (args) =>
    ipcArgs(androidPackageFilterSchema.parse(args[0])),
  ),
  getDeviceId: bindLegacyNoArgs(androidIpc.getDeviceId),
  dumpUi: bindLegacyNoArgs(androidIpc.dumpUi),
  installApk: bindAsyncParser(androidIpc.installApk, (args) =>
    ipcArgs(androidApkPathSchema.parse(args[0])),
  ),
  pushPhoneDelivery: bindAsyncParser(androidIpc.pushPhoneDelivery, (args) =>
    ipcArgs(androidPhoneDeliverySchema.parse(args[0])),
  ),
  openPhoneDeliveryApp: bindAsyncParser(androidIpc.openPhoneDeliveryApp, (args) =>
    ipcArgs(androidPhoneDeliverySchema.parse(args[0])),
  ),
  listPhoneApps: bindAsyncParser(androidIpc.listPhoneApps, (args) =>
    ipcArgs(androidListPhoneAppsSchema.parse(args[0])),
  ),
  getPhoneBindings: bindAsyncParser(androidIpc.getPhoneBindings, (args) =>
    ipcArgs(androidPhoneWorkspaceSchema.parse(args[0])),
  ),
  bindPhoneApp: bindAsyncParser(androidIpc.bindPhoneApp, (args) =>
    ipcArgs(androidBindPhoneAppSchema.parse(args[0])),
  ),
  unbindPhoneApp: bindAsyncParser(androidIpc.unbindPhoneApp, (args) =>
    ipcArgs(androidUnbindPhoneAppSchema.parse(args[0])),
  ),
  migrateLegacyPhoneBindings: bindAsyncParser(androidIpc.migrateLegacyPhoneBindings, (args) =>
    ipcArgs(androidMigratePhoneBindingsSchema.parse(args[0])),
  ),
  connectMirror: bindAsyncParser(androidIpc.connectMirror, (args) =>
    ipcArgs(androidDeviceIdSchema.parse(args[0])),
  ),
  disconnectMirror: bindLegacyNoArgs(androidIpc.disconnectMirror),
} as const
