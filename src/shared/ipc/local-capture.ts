import { z } from 'zod'
import { defineNoArgsIpc, defineIpcInvoke, type IpcInvokeContract } from './contract'
function one(schema: z.ZodType<string>) {
  return (args: unknown[]): [string] => {
    if (args.length !== 1) throw new Error('需要一个参数')
    return [schema.parse(args[0])]
  }
}

const sourceId = z
  .string()
  .max(64)
  .regex(/^(?:screen|window):\d{1,20}:\d{1,10}$/)
export const windowSourceId = z
  .string()
  .max(64)
  .regex(/^window:\d{1,10}:\d{1,10}$/)

export type CaptureAccess = 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown'

export interface CaptureSource {
  id: string
  kind: 'display' | 'window'
  title: string // ≤200
  appName: string // ≤200；显示器为「本机屏幕」
  width: number | null // 逻辑尺寸；查不到为 null，界面省略
  height: number | null
  thumbnail: string | null // JPEG data URL
  icon: string | null // PNG data URL
  containsStudio: boolean // 仅显示器可能为 true
  primary: boolean
}

export type CaptureListResult =
  | { ok: true; sources: CaptureSource[]; canFocus: boolean }
  | { ok: false; reason: 'permission' | 'failed'; access: CaptureAccess }
export type CapturePrepareResult =
  | { ok: true; ticket: string; containsStudio: boolean }
  | { ok: false; reason: 'permission' | 'source-gone' | 'busy' | 'failed' }
export type CaptureFocusResult =
  | { ok: true; windowVisible: boolean }
  | { ok: false; reason: 'unsupported' | 'source-gone' | 'failed' }

export const localCaptureIpc = {
  access: defineNoArgsIpc<CaptureAccess>('localCapture:access'),
  openSettings: defineNoArgsIpc<boolean>('localCapture:openSettings'),
  listSources: defineNoArgsIpc<CaptureListResult>('localCapture:listSources'),
  prepare: defineIpcInvoke<[string], CapturePrepareResult>('localCapture:prepare', one(sourceId)),
  cancel: defineIpcInvoke<[string], void>('localCapture:cancel', one(z.uuid())),
  sourceVisible: defineIpcInvoke<[string], boolean | null>(
    'localCapture:sourceVisible',
    one(sourceId),
  ),
  focusWindow: defineIpcInvoke<[string], CaptureFocusResult>(
    'localCapture:focusWindow',
    one(windowSourceId),
  ),
}

export type LocalCaptureApi = {
  [K in keyof typeof localCaptureIpc]: (typeof localCaptureIpc)[K] extends IpcInvokeContract<
    infer Args,
    infer Result
  >
    ? (...args: Args) => Promise<Result>
    : never
}
