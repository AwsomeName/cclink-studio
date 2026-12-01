import type { Affair } from './affair'
import { runtimeName, type AffairStep } from './affair-plan'
import { planSources, sourceLabel, workerLabel, workersOf } from './research-model'

/**
 * Read-only shape of an affair as two things: the agreement (what is wanted and allowed, which
 * only the user confirms) and the flow (the steps Owner arranges inside it). Nothing here grants
 * permission or changes state.
 */

/** Every action says whether it takes effect now, is Owner's adjustment, or needs the user. */
export type ActTier = 'now' | 'owner' | 'confirm'
export const ACT_TIER: Record<ActTier, { icon: string; label: string; hint: string }> = {
  now: { icon: '⚡', label: '立即生效', hint: '只控制执行，不改约定' },
  owner: { icon: '↻', label: 'Owner 调整', hint: 'Owner 在约定范围内改流程，会告诉你' },
  confirm: { icon: '✓', label: '需你确认', hint: '涉及约定或授权，只有你能定' },
}

export const STAGES = ['起草约定', '你确认', '执行', '交付', '完成'] as const

/** Where the affair is in its lifecycle, as an index into STAGES. */
export function lifecycleStage(a: Affair): number {
  const r = a.research
  if (!r) return a.result ? 4 : a.confirmed ? 2 : 1
  if (!a.confirmed) return r.plan && r.phase === 'ready' ? 1 : 0
  if (r.phase === 'done') return a.directory?.error || r.proposal ? 3 : 4
  if (r.phase === 'writing') return 3
  return 2
}

/**
 * Agreement versions: v1 is the first confirmed agreement and each confirmed revision adds one.
 * `draft` is the version waiting for the user, if any.
 */
export function agreementVersion(a: Affair): { current: number; draft?: number } {
  const r = a.research
  if (!r?.plan) return { current: 0 }
  if (!a.confirmed) return { current: 0, draft: 1 }
  const current = (r.amendments?.length ?? 0) + 1
  return r.proposal ? { current, draft: current + 1 } : { current }
}

export type Lane = { key: string; label: string; sub: string }

/** One lane per executor, Owner first and Studio last, in the order they appear. */
export function flowLanes(a: Affair, steps: AffairStep[]): Lane[] {
  const r = a.research
  const workers = r ? workersOf(r) : []
  const keys = [...new Set(['owner', ...steps.map((s) => s.lane), 'studio'])]
  const order = (k: string) => (k === 'owner' ? 0 : k === 'studio' ? 2 : 1)
  return keys
    .sort((x, y) => order(x) - order(y))
    .map((key) => {
      if (key === 'owner')
        return {
          key,
          label: 'Owner',
          sub: steps.find((s) => s.lane === 'owner')?.runtime ?? '统筹',
        }
      if (key === 'studio') return { key, label: 'Studio', sub: '读取 · 核验，不用模型' }
      const id = key.slice(2)
      const w = workers.find((x) => x.key === id)
      return {
        key,
        label: id === '?' ? '执行' : '执行 ' + workerLabel(id),
        sub: id === '?' ? '确认后由 Owner 派出' : (runtimeName(w?.agent) ?? w?.purpose ?? '取证'),
      }
    })
}

/**
 * The steps drawn in the flow. Before the agreement is confirmed nothing has been dispatched,
 * so the agreed sources are drawn as one planned step between Owner and delivery.
 */
export function flowSteps(a: Affair, steps: AffairStep[]): (AffairStep & { planned: boolean })[] {
  const r = a.research
  const marked = steps.map((s) => ({ ...s, planned: !a.confirmed && s.state === 'todo' }))
  if (a.confirmed || !r?.plan || steps.some((s) => s.lane.startsWith('w:'))) return marked
  const sources = planSources(r.plan).map((k) => sourceLabel(r.plan, k, r.files))
  const planned: AffairStep & { planned: boolean } = {
    key: 'planned-read',
    title: '按约定取证：' + sources.join('、'),
    who: '执行',
    kind: '检索取证',
    runtime: '确认后选择',
    why: '确认约定后，Owner 按来源拆成具体委托并派出',
    sees: ['事务配置.md', '调度.md · 本步'],
    can: sources.map((s) => '只读 · ' + s),
    done: '交回带出处的结果，由 Owner 核对',
    out: '资料/',
    state: 'todo',
    lane: 'w:?',
    origin: 'agreed',
    planned: true,
  }
  return [...marked.slice(0, 1), planned, ...marked.slice(1)]
}

/**
 * The step that needs attention: a skipped step still waiting for your approval, then any step
 * waiting on you, then the one running.
 */
export function focusStep(steps: AffairStep[], pendingKeys: string[] = []) {
  return (
    steps.find((s) => pendingKeys.includes(s.key)) ??
    steps.find((s) => s.state === 'wait') ??
    steps.find((s) => s.state === 'run')
  )
}

export type LogKind = 'agree' | 'wait' | 'fail' | 'flow'
export const LOG_KIND_LABEL: Record<LogKind, string> = {
  agree: '约定',
  wait: '等你',
  fail: '失败',
  flow: '流程',
}
/** Coarse class of a work-log line, for the record filters. */
export function logKind(line: string): LogKind {
  if (/失败|出错|中断|未找到|无回应|错误/.test(line)) return 'fail'
  if (/约定|授权/.test(line)) return 'agree'
  if (/等你|你允许|你拒绝|你决定|你选择|你让|跳过/.test(line)) return 'wait'
  return 'flow'
}
