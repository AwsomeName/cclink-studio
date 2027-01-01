import { z } from 'zod'
import { enabledSearchProviders, planSearch } from '../web-search/search-plan'
import {
  SEARCH_IDS,
  SEARCH_NAMES,
  SEARCH_STRATEGIES,
  type WebSearchStatus,
} from '../web-search/web-search-types'
import { isDailyDiaryDraft, isLongtermInstruction } from './task-instruction-file'
import type { ScheduledTaskDefinition } from './scheduled-task-types'

export function supportsScheduledSearch(
  task: Pick<ScheduledTaskDefinition, 'instruction' | 'schedule' | 'outputPolicy'>,
) {
  return !isDailyDiaryDraft(task) && !isLongtermInstruction(task.instruction)
}

const providers = z.array(z.enum(SEARCH_IDS)).max(SEARCH_IDS.length)
export const scheduledSearchReport = z
  .object({
    visible: providers,
    used: providers,
    failed: providers,
    empty: providers,
    succeeded: providers,
    reason: z
      .enum([
        'cooldown',
        'off',
        'changed',
        'unavailable',
        'disabled',
        'unauthorized',
        'limit',
        'single',
        'revoked',
        'blocked',
      ])
      .optional(),
  })
  .strict()
export type ScheduledSearchReport = z.infer<typeof scheduledSearchReport>
export const searchReasons = {
  cooldown: '所选搜索服务冷却中',
  off: '未允许联网搜索',
  changed: '任务内容已变化，请核对后重新授权',
  unavailable: '联网搜索暂不可用',
  disabled: '没有已启用的搜索服务',
  unauthorized: '联网搜索设置未允许 Codex 调用',
  limit: '本月搜索额度已用尽',
  single: '指定的搜索服务未启用',
  revoked: '本次联网授权已失效',
  blocked: '搜索请求未能执行',
} satisfies Record<NonNullable<ScheduledSearchReport['reason']>, string>

export function scheduledSearchSummary(status?: WebSearchStatus): {
  visible: ScheduledSearchReport['visible']
  reason?: ScheduledSearchReport['reason']
  summary?: string
} {
  if (!status) return { visible: [], reason: 'unavailable' }
  if (!status.backends.codex) return { visible: [], reason: 'unauthorized' }
  if (!status.enabled || status.state === 'disabled' || status.state === 'missing-key')
    return { visible: [], reason: 'disabled' }
  const { policy, providers: rows } = status
  if (status.state === 'limit-reached') return { visible: [], reason: 'limit' }
  const visible = enabledSearchProviders(policy, rows)
  const plan = planSearch(policy, rows)
  if (!plan.providers.length)
    return {
      visible: [],
      reason: plan.cooling.length
        ? 'cooldown'
        : policy.strategy === 'single'
          ? 'single'
          : 'disabled',
    }
  const separator = policy.strategy === 'priority' ? ' → ' : '、'
  return {
    visible,
    summary:
      SEARCH_STRATEGIES[policy.strategy] +
      ' · ' +
      plan.providers.map((id) => SEARCH_NAMES[id]).join(separator) +
      (plan.cooling.length
        ? ' · 冷却跳过 ' + plan.cooling.map((r) => SEARCH_NAMES[r.id]).join('、')
        : ''),
  }
}
