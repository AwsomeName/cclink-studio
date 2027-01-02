import type { TextSlot } from '../../shared/runtime-order'
import type { RollupRun } from '../../shared/project-rollup'
import { handoffLabels } from '../../shared/agent-handoff'

export interface TextRequest {
  purpose: string
  prompt: string
  images?: import('../../shared/image-attachment').TransientImageAttachment[]
  order: readonly TextSlot[]
  signal: AbortSignal
  timeoutMs?: number
  validate: (text: string) => boolean
}
export interface TextResult {
  text: string
  engine: NonNullable<RollupRun['engine']>
  attempts: RollupRun['attempts']
}
export class TextRuntimeFailure extends Error {
  constructor(readonly attempts: RollupRun['attempts']) {
    super(
      attempts.map((a) => handoffLabels[a.slot] + ' ' + a.reason).join('，') ||
        '没有可用的整理引擎',
    )
  }
}
export async function runText(
  input: TextRequest,
  probe: (slot: TextSlot) => Promise<void>,
  invoke: (slot: TextSlot) => Promise<{ text: string; model?: string }>,
): Promise<TextResult> {
  const attempts: RollupRun['attempts'] = []
  const { signal } = input
  let calls = 0
  for (const slot of new Set(input.order)) {
    signal.throwIfAborted()
    try {
      await probe(slot)
    } catch (e) {
      signal.throwIfAborted()
      if (e instanceof Error && e.name === 'AbortError') throw e
      const diagnostic = e instanceof Error ? e.message : ''
      const reason = /超时|timeout/i.test(diagnostic)
        ? '检测超时'
        : /未安装|未找到|not found|missing/i.test(diagnostic)
          ? '未安装'
          : /登录|auth/i.test(diagnostic)
            ? '需要登录'
            : /未配置|配置切换/.test(diagnostic)
              ? '请检查配置'
              : '未就绪'
      attempts.push({ slot, outcome: 'skipped', reason })
      continue
    }
    signal.throwIfAborted()
    const start = Date.now()
    calls++
    let validating = false
    try {
      const { text, model } = await invoke(slot)
      signal.throwIfAborted()
      validating = true
      if (!input.validate(text)) throw Error()
      attempts.push({ slot, outcome: 'used' })
      return { text, engine: { slot, model, ms: Date.now() - start }, attempts }
    } catch (e) {
      signal.throwIfAborted()
      if (e instanceof Error && e.name === 'AbortError') throw e
      const message = e instanceof Error ? e.message : ''
      // Never persist raw provider errors, which can echo input or credentials.
      const reason = validating
        ? '返回内容未通过校验'
        : /超时|timeout/i.test(message)
          ? '生成超时'
          : /登录|auth/i.test(message)
            ? '需要登录'
            : '执行失败'
      attempts.push({ slot, outcome: 'failed', reason })
      if (calls >= 2) break
    }
  }
  throw new TextRuntimeFailure(attempts)
}
export function reportedModel(data: unknown) {
  if (!data || typeof data !== 'object') return
  const { model, modelUsage } = data as { model?: unknown; modelUsage?: unknown }
  const keys = modelUsage && typeof modelUsage === 'object' ? Object.keys(modelUsage) : []
  const name = model ?? (keys.length === 1 ? keys[0] : undefined)
  return typeof name === 'string' && /^[\p{L}\d ._:/()+-]{1,128}$/u.test(name) ? name : undefined
}
