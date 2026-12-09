import { create } from 'zustand'
import type { OwnerPreferencesView } from '@shared/ipc/owner-preferences'
import {
  deriveAffairPresentation,
  type AffairPresentation,
} from '@shared/owner/affair-presentation'
import { next, type Affair } from './affair'
import { decisionWorker, workerLabel, workersOf } from './research-model'

export const GROUPS = [
  { key: 'wait', label: '等你处理', waits: true },
  { key: 'active', label: '进行中', waits: false },
  { key: 'paused', label: '已暂停', waits: false },
  { key: 'done', label: '已交付', waits: false },
] as const
export type GroupKey = AffairPresentation['group']
export const rowMeta = (p: AffairPresentation) => [p.label, p.ownerName, p.timeHint].join(' · ')

const workerRuns = (a: Affair) => a.research?.decisions?.filter((d) => d.workerRunId) ?? []
/** The execution session of the latest dispatch; 'a' for legacy single-session records. */
export const currentWorker = (a: Affair) => {
  const d = a.research?.decisions?.filter((x) => x.kind !== 'deliver').at(-1)
  return d ? decisionWorker(d) : 'a'
}

type Research = NonNullable<Affair['research']>
export type SessionTone = 'run' | 'warn' | 'q' | 'ok'
/**
 * One execution session's row in the sessions card. "核对" is Owner checking the session's
 * hand-back; it never means the user still has to accept something. A returned run without a
 * recorded check is resolved by Owner's later decision: delivering on it, or moving on.
 */
export function sessionStatus(
  r: Research,
  key: string,
  running: boolean,
): { text: string; tone: SessionTone } {
  const decisions = r.decisions ?? []
  const mine = decisions.filter((d) => d.kind !== 'deliver' && decisionWorker(d) === key)
  const runs = mine.filter((d) => d.workerRunId).length
  const last = mine.filter((d) => d.workerRunId).at(-1)
  const newest = mine.at(-1)
  if (running) return { text: '第 ' + Math.max(runs, 1) + ' 次运行 · 运行中', tone: 'run' }
  if (newest && !newest.workerRunId && newest.collectionClosed)
    return { text: '最近一轮未派出（检索失败）', tone: 'warn' }
  if (!last) return { text: '尚未运行', tone: 'q' }
  if (last.verdict)
    return last.verdict.met
      ? { text: 'Bot 已核对 · ' + runs + ' 次运行', tone: 'ok' }
      : { text: 'Bot 核对未通过 · 待补查', tone: 'warn' }
  if (!last.workerReturned) return { text: runs + ' 次运行 · 未交回', tone: 'q' }
  const later = decisions.slice(decisions.indexOf(last) + 1)
  if (later.some((d) => d.kind === 'deliver'))
    return { text: '已交回 · Bot 已据此交付', tone: 'ok' }
  if (later.length) return { text: '已交回 · 未记录核对结论', tone: 'q' }
  return { text: '已交回 · 待 Bot 核对', tone: 'run' }
}

/** The three separate states: the affair, Owner's current action, and the worker's real run. */
export function statusChips(a: Affair, active: boolean, workerLoading: boolean) {
  const r = a.research!
  const [state] = next(a, active)
  const group = deriveAffairPresentation(a, {
    runtimeBusy: active,
    workerLoading,
    now: a.updated,
  }).group
  const tone = group === 'done' ? 'green' : group === 'active' ? 'blue' : 'amber'
  const last = r.decisions?.at(-1)
  const owner = a.directory?.error
    ? '等待重试保存'
    : !active && ['planning', 'reading', 'writing', 'checking'].includes(r.phase)
      ? '已停下，等你继续'
      : (
          {
            draft: active ? '整理约定' : '尚无约定草稿',
            planning: '整理约定',
            ready: '等你确认约定',
            reading: last?.holdUntil
              ? '追加一步，派出前可撤回'
              : last?.workerRunId && !last.workerReturned
                ? '等 ' + workerLabel(decisionWorker(last)) + ' 交回'
                : '派工',
            checking: last ? '核对证据' : '准备派工',
            writing: '写入交付物',
            decide: r.proposal
              ? '等你确认约定修订'
              : r.block
                ? {
                    sources: '来源不够，等你决定',
                    rounds: '轮次用完，等你决定',
                    request: '你的要求要改约定，等你决定',
                  }[r.block.kind]
                : '等你决定跳过的步骤',
            done: r.proposal ? '等你确认约定修订' : '无后续派工',
            error: '已停下',
          } as const
        )[r.phase]
  const key = currentWorker(a)
  const runs = workerRuns(a).filter((d) => decisionWorker(d) === key)
  const lastRun = runs.at(-1)
  const sessions = workersOf(r).length
  const prefix = sessions ? workerLabel(key) + ' · ' : ''
  const worker = workerLoading
    ? prefix + '第 ' + Math.max(runs.length, 1) + ' 次运行 · 运行中'
    : !runs.length
      ? sessions
        ? prefix + '尚未运行'
        : '尚未派工'
      : prefix +
        '第 ' +
        runs.length +
        ' 次运行 · ' +
        (lastRun?.workerReturned ? '已完成' : lastRun?.collectionClosed ? '已结束' : '未交回')
  return { state, tone, owner, worker }
}

type PrefsState = {
  prefs: OwnerPreferencesView | null
  error: string
  load: () => Promise<void>
  set: (p: OwnerPreferencesView) => void
}
export const useOwnerPrefs = create<PrefsState>((set) => ({
  prefs: null,
  error: '',
  set: (prefs) => set({ prefs, error: '' }),
  load: async () => {
    try {
      set({ prefs: await window.cclinkStudio.ownerPreferences.get(), error: '' })
    } catch (e) {
      set({ error: String(e) })
    }
  },
}))
