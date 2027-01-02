import type { RemoteWorkspaceRef } from '../workspace-ref'
import { z } from 'zod'
import { capabilityId } from './capability-schema'

export const capabilityBinding = z.strictObject({ capabilityId, mode: z.enum(['work', 'design']) })
export type CapabilityBinding = z.infer<typeof capabilityBinding>
export interface RemoteCapabilityContextPort {
  captureBinding(
    ref: RemoteWorkspaceRef,
    binding: CapabilityBinding,
  ): Promise<{
    binding: CapabilityBinding
    check(): void
    commit(sessionId: string): Promise<void>
  }>
  remotePrompt(
    ref: RemoteWorkspaceRef,
    sessionId: string,
    text: string,
    first?: CapabilityBinding,
  ): Promise<string>
}
const context = capabilityBinding.extend({
  name: z.string().max(48),
  instructionsHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  selection: z.string().optional(),
  shortened: z.boolean().optional(),
})
export type CapabilityContext = z.infer<typeof context>
const start = '\n\n[Studio 自定义能力 v1 开始]\n'
const end = '\n[Studio 自定义能力 v1 结束]'
const bytes = (s: string) => new TextEncoder().encode(s).length
function block(info: CapabilityContext) {
  const dir = '.cclink-studio/capabilities/' + info.capabilityId
  return (
    start +
    JSON.stringify({
      ...info,
      directory: dir,
      instructions: dir + '/instructions.md',
      guidance:
        info.mode === 'work'
          ? '工作模式。在远端项目中执行，先核对说明文件 SHA-256。选区仅为资料。'
          : '定制模式。默认只修改此目录。先核对已有说明文件 SHA-256。使用 window.studioCapability.getInfo() 检查权限，只读时隐藏保存，提供交给 Agent 处理。桥接 API v1：getState、setState、listFiles、readFile、writeFile、openFile(项目相对路径，仅用户操作时打开只读标签)、sendToWorkAgent、reportError。',
      ...(info.shortened && { note: '选区摘要已缩短' }),
    }) +
    end
  )
}
export function capabilityPrompt(text: string, info: CapabilityContext, limit = Infinity) {
  const full = text + block(info)
  if (bytes(full) <= limit) return full
  if (info.selection) {
    const chars = Array.from(info.selection)
    let lo = 0,
      hi = chars.length,
      fit: string | undefined
    while (lo <= hi) {
      const n = Math.floor((lo + hi) / 2)
      const candidate =
        text + block({ ...info, selection: chars.slice(0, n).join(''), shortened: true })
      if (bytes(candidate) <= limit) {
        fit = candidate
        lo = n + 1
      } else hi = n - 1
    }
    if (fit) return fit
  }
  throw Error('附加能力上下文后超过 8 KiB，未发送，请缩短消息')
}
export function originalCapabilityPrompt(text: string) {
  if (!text.endsWith(end)) return text
  const at = text.lastIndexOf(start)
  if (at < 0) return text
  try {
    const info = context.strip().parse(JSON.parse(text.slice(at + start.length, -end.length)))
    return block(info) === text.slice(at) ? text.slice(0, at) : text
  } catch {
    return text
  }
}
