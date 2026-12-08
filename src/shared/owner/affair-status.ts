import type { Affair } from './affair'
import { researchStatus } from './research'

export function affairStatus(a: Affair, active = false) {
  if (a.directory?.error) return ['待保存', a.directory.error]
  if (a.research) {
    if (a.research.phase === 'error' && a.issue) return ['需要处理', a.issue]
    const status = researchStatus(a.research, active)
    // The directory writer preserves its versioned draft wording on disk.
    return status[0] === '待交办' ? ['待交办', '在交办页告诉 Bot 想调研什么'] : status
  }
  if (!a.confirmed) return ['等我确认', '确认目标、资料清单与交付标准']
  const missing = a.sources.filter((s) => !s.text.trim())
  if (missing.length) return ['等我提供资料', '缺：' + missing.map((s) => s.name).join('、')]
  if (a.result) return ['已交付', a.sources.length + ' 条引文已核对，可查看简报']
  if (a.issue) return ['需要处理', a.issue]
  if (a.attempt) return ['核对执行状态', '按本次委托核对会话 A 的回执']
  return ['待整理', '材料齐全，可以开始整理']
}
