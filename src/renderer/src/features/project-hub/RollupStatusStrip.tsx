import { useState } from 'react'
import { handoffLabels } from '@shared/agent-handoff'
import type { RollupRun, RollupView } from '@shared/project-rollup'
import type { Rollup } from './use-project-rollup'

/** The one action of this page: fetch new reports, file them and write them down. */
export function RollupUpdateButton({ rollup: r }: { rollup: Rollup }) {
  const late = r.view?.state.late.length ?? 0
  return (
    <button
      type="button"
      className="toolbar-context-command ru-update"
      disabled={r.busy || !r.view || !!r.view.candidate}
      title={r.view?.candidate ? '请先处理下方待核对的内容' : '拉取最新汇报，按生成规则写进正文'}
      onClick={() => r.start('incremental')}
    >
      {r.running ? '正在更新' : late ? '更新汇总 · ' + late + ' 份新汇报' : '更新汇总'}
    </button>
  )
}
function clock(at: number, today: string) {
  const date = new Date(at)
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-')
  return day === today ? time : day.slice(5) + ' ' + time
}
// A project can have several days of reports and parallel workers can finish
// out of order. Only pair a fallback with the result of that same request.
function engines(run: RollupRun) {
  const results = run.branches
    .flatMap((b) => b.executions ?? [])
    .filter((e) => e.engine)
    .sort((a, b) => a.number - b.number)
  const switched = results.filter((e) =>
    e.attempts.some((a) => a.slot !== e.engine!.slot && a.outcome !== 'used'),
  )
  const notes = switched.map(
    (e) => '第 ' + e.number + ' 份汇报回退到' + handoffLabels[e.engine!.slot],
  )
  const normal = results.filter((e) => !switched.includes(e))
  const slots = new Set(normal.map((e) => e.engine!.slot))
  for (const slot of slots) {
    const count = normal.filter((e) => e.engine!.slot === slot).length
    notes.push(
      (switched.length && slots.size === 1 ? '其余 ' : '') +
        count +
        ' 份使用' +
        handoffLabels[slot],
    )
  }
  if ((!results.length || run.trigger === 'rewrite') && run.engine && run.state !== 'failed')
    notes.push('全文重写使用' + handoffLabels[run.engine.slot])
  return notes.join('，')
}
/** One sentence about where today's summary stands. */
function status(v: RollupView, name: (id: string) => string) {
  const { run, late: fresh } = v.state
  const { last } = v
  const late = fresh.length
  const waiting = late ? late + ' 份新汇报待写入' : '暂无新汇报'
  if (run && !run.endedAt) {
    const collecting = run.step ?? (run.state === 'archiving' ? '正在归档汇报' : '正在拉取最新汇报')
    return { tone: 'running', text: collecting }
  }
  const total = run?.branches.flatMap((b) => b.executions ?? []).filter((e) => e.engine).length ?? 0
  if (v.candidate?.input) return { tone: 'warning', text: '已综合编写全文，请核对差异后写入' }
  if (v.candidate)
    return {
      tone: 'warning',
      text:
        v.candidate.mode === 'replay'
          ? total + ' 份今日汇报已重新整理，请核对后写入'
          : v.candidate.mode === 'rewrite'
            ? '重排结果已备好，核对后再替换正文'
            : '有内容和你的修改重叠，核对后再写入',
    }
  const undone = last?.undone && last.date === v.date
  // A later run, or a later write, replaces the message about an earlier undo.
  if (undone && (!run?.endedAt || run.id === last.runId || run.endedAt <= last.at))
    return {
      tone: 'idle',
      text:
        '已撤销本次写入 · ' +
        waiting +
        (last.kept?.length ? '。你改过的「' + last.kept.join('」「') + '」没有动' : ''),
    }
  if (run?.endedAt && run.state === 'succeeded' && last?.runId === run.id && last.diff)
    return {
      tone: 'done',
      text:
        clock(last.at, v.date) + (run.trigger === 'replay' ? ' 已重新汇总今日汇报' : ' 已更新全文'),
    }
  if (run?.endedAt && (run.trigger === 'replay' || run.trigger === 'rewrite')) {
    const label = run.trigger === 'replay' ? '重新汇总' : '按规则重写'
    if (run.state === 'failed')
      return { tone: 'failed', text: run.reason?.message ?? label + '失败，正文未改' }
    if (run.step === '已放弃待核对的内容')
      return { tone: 'idle', text: '已取消' + label + '，正文未改' }
    if (last?.runId === run.id)
      return {
        tone: 'done',
        text:
          clock(last.at, v.date) +
          ' 已' +
          label +
          (run.trigger === 'replay' ? ' · ' + total + ' 份汇报' : ''),
      }
  }
  const written =
    last?.date === v.date && !undone ? new Set(last.entries.map((e) => e.projectId)).size : 0
  const failed = run?.branches.filter((b) => b.synthesisFailed) ?? []
  const skipped = run?.branches.filter((b) => b.skipped).length ?? 0
  if (run && run.state === 'failed' && !failed.length)
    return { tone: 'failed', text: (run.reason?.message ?? '更新失败') + '，正文未改' }
  if (run && failed.length)
    return {
      tone: 'failed',
      text:
        (written ? written + ' 个项目已写入，' : '') +
        failed.map((b) => name(b.projectId)).join('、') +
        ' 整理失败' +
        (failed.length === 1 && failed[0].reason ? '（' + failed[0].reason + '）' : ''),
      failed: failed.map((b) => b.projectId),
    }
  if (run?.endedAt && run.trigger !== 'rewrite' && run.trigger !== 'archive') {
    const time = clock(run.endedAt, v.date)
    if (last?.runId === run.id || (written && last!.at >= run.startedAt))
      return {
        tone: 'done',
        text:
          time +
          ' 已更新 · ' +
          written +
          ' 个项目写入' +
          (skipped ? '，' + skipped + ' 个无实质进展' : '') +
          (late ? ' · 又收到 ' + late + ' 份新汇报' : ''),
      }
    if (!late)
      return {
        tone: 'done',
        text:
          time +
          (v.undecided.length
            ? ' 已整理 · 有内容需要你选分组'
            : skipped && run.state !== 'skipped'
              ? ' 已更新 · ' + skipped + ' 个项目无实质进展，正文未改'
              : ' 已检查 · 没有新汇报，正文未改'),
      }
  }
  return {
    tone: late ? 'new' : 'idle',
    text: (last ? '上次更新 ' + clock(last.at, v.date) : '还没有更新过') + ' · ' + waiting,
  }
}
export function RollupStatusStrip({
  rollup: r,
  openSettings,
  openChanges,
  changesOpen,
}: {
  rollup: Rollup
  openSettings: () => void
  openChanges: () => void
  changesOpen: boolean
}) {
  const v = r.view
  const line = v && status(v, r.name)
  const run = v?.state.run
  const writable =
    v?.last?.date === v?.date && !v?.last?.undone && (!!v?.last?.entries.length || !!v?.last?.mode)
  const retry = v?.candidate ? undefined : line?.failed
  const stopped = !!run?.endedAt && run.state === 'failed' && !retry && !v?.candidate
  // The sentence covers failed projects and a failed run. Anything else is worth one more note.
  const notes = [
    run?.endedAt && run.step !== '已放弃待核对的内容' && !v?.last?.undone
      ? engines(run)
      : undefined,
    run?.endedAt && run.state === 'partial' && !retry ? run.reason?.message : undefined,
    v?.recoveryWarning,
    v?.state.checkWarning,
  ].filter((text) => text && !line?.text.includes(text))
  return (
    <>
      <div className="ru-strip" role="status">
        {line && <span className={'ru-status ' + line.tone}>{line.text}</span>}
        {!v && !r.error && <span>正在读取汇总状态…</span>}
        {r.running && <button onClick={r.cancel}>取消</button>}
        {!r.running && retry && (
          <button
            className="ru-primary"
            disabled={r.busy}
            onClick={() => r.start('incremental', retry)}
          >
            重试{retry.length === 1 ? ' ' + r.name(retry[0]) : ' ' + retry.length + ' 个项目'}
          </button>
        )}
        {!r.running && stopped && (
          <button
            disabled={r.busy}
            onClick={() =>
              r.start(
                run.trigger === 'rewrite' || run.trigger === 'replay' ? run.trigger : 'incremental',
              )
            }
          >
            重试
          </button>
        )}
        {!r.running && (run?.reason?.next === 'open-settings' || v?.state.checkWarning) && (
          <button onClick={openSettings}>数据来源</button>
        )}
        {!r.running && !v?.candidate && writable && (
          <>
            <button aria-pressed={changesOpen} onClick={openChanges}>
              查看改动
            </button>
            <button disabled={r.busy} onClick={r.undo}>
              撤销
            </button>
          </>
        )}
        {notes.map((text) => (
          <span className="ru-note" key={text}>
            {text}
          </span>
        ))}
        {r.error && <span role="alert">{r.error}</span>}
        {r.readError && <button onClick={r.reload}>重新读取</button>}
        {v && (
          <label className="ru-auto" title="建议只在一台主力 Mac 上开启。错过时会在开机后补跑。">
            <input
              type="checkbox"
              role="switch"
              checked={v.settings.autoEnabled}
              disabled={r.sending}
              onChange={(e) => r.save({ autoEnabled: e.target.checked })}
            />
            每天 01:00 自动更新
          </label>
        )}
      </div>
      {!r.running &&
        !v?.candidate &&
        v?.undecided.map((item) => (
          <Undecided key={item.id} rollup={r} item={item} groups={v.groups} />
        ))}
    </>
  )
}
function Undecided({
  rollup: r,
  item,
  groups,
}: {
  rollup: Rollup
  item: RollupView['undecided'][number]
  groups: string[]
}) {
  const known = item.suggested && groups.includes(item.suggested) ? item.suggested : ''
  const [picked, pick] = useState<string>()
  const [remember, setRemember] = useState(true)
  const group = picked ?? known
  return (
    <div className="ru-undecided" role="group" aria-label={'选择分组 ' + item.title}>
      <span title={item.text}>
        拿不准归到哪个分组：<b>{item.title}</b>（{r.name(item.projectId)}）
        <small>{item.text}</small>
      </span>
      <select
        aria-label="分组"
        value={group}
        disabled={r.busy}
        onChange={(e) => pick(e.target.value)}
      >
        <option value="" disabled>
          选择分组
        </option>
        {groups.map((g) => (
          <option key={g}>{g}</option>
        ))}
      </select>
      <label>
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        下次默认推荐这个分组
      </label>
      <button
        className="ru-primary"
        disabled={r.busy || !group}
        onClick={() => r.place(item.id, group, remember)}
      >
        写入
      </button>
      <button disabled={r.busy} onClick={() => r.place(item.id)}>
        不写入
      </button>
    </div>
  )
}
