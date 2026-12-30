import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ProjectTaskId,
  ProjectTaskList,
  ProjectTaskRun,
  WorkspaceTaskDefinition,
} from '@shared/ipc/personal-app'
import { IconList } from '../../components/common/Icons'
import { isWorkspaceTargetCurrent } from '../../stores/workspace-store'

const tasks = {
  report: { name: '报表生成任务', purpose: '统计项目文件数、目录数与总大小。' },
  index: {
    name: '索引更新任务',
    purpose: '按路径、大小和修改时间对比上次成功的索引，统计新增、变更和移除。',
  },
}
const reasons = {
  checks: '部分检查未通过',
  denied: '申请被拒绝或已过期，请重新运行',
  no_batch: '暂无测试批次，请在原版管理端新建批次后重试',
  timeout: '两分钟内未获批准，本次申请已撤销',
  service: '管理端或任务已变化，未生成报告。请重新检查并启动管理端。',
  switch: '切换项目，已自动取消',
  close: '项目关闭，已自动取消',
  manual: '手动取消',
  exit: '工作台关闭，已自动取消',
  interrupted: '上次运行意外中断，请重新运行',
  scan: '目录或项目身份变化，或部分文件不可读，请检查后重试',
  limit: '超过 5 万个目录项或 2 分钟，请缩小项目范围后重试',
  storage: '结果未能保存，请检查本机存储空间和写入权限',
}
const phases = { running: '运行中', completed: '已完成', cancelled: '已取消', failed: '失败' }
const format = (bytes: number) =>
  bytes < 1024
    ? bytes + ' B'
    : bytes < 1048576
      ? (bytes / 1024).toFixed(1) + ' KiB'
      : (bytes / 1048576).toFixed(1) + ' MiB'

function describe(rule: WorkspaceTaskDefinition['checks'][number]) {
  return [
    rule.directory ? rule.directory + '/' : '整个项目',
    rule.suffixes?.join('、') ?? '所有文件',
    rule.minFiles !== undefined && '至少 ' + rule.minFiles + ' 个文件',
    rule.maxFiles !== undefined && '至多 ' + rule.maxFiles + ' 个文件',
    rule.maxBytes !== undefined && '合计不超过 ' + rule.maxBytes + ' B',
  ]
    .filter(Boolean)
    .join(' · ')
}
function Result({ run, showVersion = true }: { run: ProjectTaskRun; showVersion?: boolean }) {
  const { phase, diff, report } = run
  return (
    <div className="hosting-task-result">
      <span
        className={phase === 'failed' ? 'hosting-task-failed' : phase === 'running' ? 'online' : ''}
      >
        {phases[phase]}
      </span>
      <time>
        {new Date(run.started).toLocaleString()}{' '}
        {run.ended !== undefined && ' · ' + Math.max(0, run.ended - run.started) + ' ms'}
      </time>
      {run.reason && <p>{reasons[run.reason]}</p>}
      {showVersion && run.definition && (
        <p>
          {run.definition.name} · 版本 {run.definition.revision.slice(0, 8)}
        </p>
      )}
      {run.results && diff && (
        <p>
          新增 {diff.added} · 变更 {diff.changed} · 移除 {diff.removed}
        </p>
      )}
      {run.definition?.operation ? (
        report ? (
          <div>
            <p>
              <strong>通过率 {report.passRate}%</strong>　通过 {report.passed} / {report.total}
              　·　P0 未通过 {report.p0Open}
            </p>
            <p>
              未判定 {report.pending} · 不通过 {report.failed} · 阻塞 {report.blocked} · 跳过{' '}
              {report.skipped} · 不适用 {report.na}
            </p>
            <p>
              {report.passed === report.total
                ? '全部通过'
                : '未达到发版条件，仍有 ' + (report.total - report.passed) + ' 项未通过'}{' '}
              · 生成时的最新批次
            </p>
          </div>
        ) : phase === 'running' ? (
          <p>
            请在「原版管理端 → 前端授权」刷新申请，核对下方摘要并批准本次报告。两分钟后失效。
            <br />
            {run.definition.revision}
          </p>
        ) : null
      ) : run.results ? (
        run.results.map((row, i) => {
          const rule = run.definition?.checks[i]
          return (
            rule && (
              <p key={rule.name}>
                <span className={row.passed ? 'online' : 'hosting-task-failed'}>
                  {row.passed ? '通过' : '未通过'}
                </span>
                {'　'}
                {rule.name} · {row.files} 个文件 · {format(row.bytes)}
                <br />
                {describe(rule)}
              </p>
            )
          )
        })
      ) : phase === 'completed' ? (
        <p>
          {run.files} 个文件 · {run.folders} 个目录 · {format(run.bytes)}
          {diff && (
            <>
              　新增 {diff.added} · 变更 {diff.changed} · 移除 {diff.removed}
            </>
          )}
        </p>
      ) : (
        <p>
          已扫描 {run.files} 个文件{phase !== 'running' && ' · 未生成新结果'}
        </p>
      )}
    </div>
  )
}
type Request =
  | { action: 'listTasks' }
  | { action: 'runTask' | 'addTask'; taskId: keyof typeof tasks; generation: number }
  | { action: 'runTask'; taskId: `workspace:${string}`; revision: string; generation: number }
  | { action: 'cancelTask'; taskId: ProjectTaskId; runId: string; generation: number }

export function ProjectTasksPanel({
  root,
  generation,
  refresh,
}: {
  root: string
  generation: number
  refresh: number
}) {
  const [list, setList] = useState<ProjectTaskList>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [adding, toggle] = useState(false)
  const seq = useRef(0)
  const send = useCallback(
    async (command: Request) => {
      const version = ++seq.current
      const valid = () =>
        version === seq.current &&
        isWorkspaceTargetCurrent({ ref: { kind: 'local', path: root }, generation })
      if (!valid()) return
      if (command.action !== 'listTasks') setBusy(true)
      try {
        const result = await window.cclinkStudio.personalApp.frontend({
          ...command,
          workspacePath: root,
          instance: crypto.randomUUID(),
        })
        if (!valid()) return
        if (!result.tasks || result.error) {
          setError(result.error || '无法读取任务状态，请重试')
          return
        }
        setError('')
        setList(result.tasks)
        if (command.action === 'addTask') toggle(false)
      } catch {
        if (valid()) setError('无法读取任务状态，请重试')
      } finally {
        if (valid()) setBusy(false)
      }
    },
    [root, generation],
  )
  const reload = useCallback(() => void send({ action: 'listTasks' }), [send])
  useEffect(() => {
    reload()
    return () => {
      seq.current++
    }
  }, [reload, refresh])
  useEffect(() => {
    if (busy || error || !list?.items.some((item) => item.runs[0]?.phase === 'running')) return
    const timer = setTimeout(reload, 500)
    return () => clearTimeout(timer)
  }, [busy, error, list, reload])
  const available = (Object.keys(tasks) as (keyof typeof tasks)[]).filter(
    (id) => !list?.items.some((t) => t.taskId === id),
  )
  return (
    <section className="hosting-tasks" aria-label="一次性后台任务">
      <div className="hosting-task-heading">
        <h2>一次性后台任务</h2>
        {list && !!available.length && (
          <button disabled={busy} onClick={() => toggle(!adding)}>
            {adding ? '取消添加' : '添加托管'}
          </button>
        )}
      </div>
      {list?.issue && <p role="alert">{list.issue}</p>}
      {error && (
        <p role="alert">
          {error}{' '}
          <button disabled={busy} onClick={reload}>
            重新检查任务
          </button>
        </p>
      )}
      {list && (
        <details>
          <summary>说明</summary>
          <p>项目任务来自 studio.tasks.json。切换项目会自动取消，最近 5 次记录只保存在本机。</p>
        </details>
      )}
      {list &&
        adding &&
        available.map((taskId) => (
          <article key={taskId}>
            <div>
              <strong>{tasks[taskId].name}</strong>
              <p>{tasks[taskId].purpose}添加后需手动启动。</p>
            </div>
            <button
              disabled={busy}
              onClick={() => void send({ action: 'addTask', generation: list.generation, taskId })}
            >
              添加{tasks[taskId].name}
            </button>
          </article>
        ))}
      {list?.items.map(({ taskId, runs, definition }) => {
        const latest = runs[0]
        const running = latest?.phase === 'running'
        const builtin = taskId === 'report' || taskId === 'index' ? tasks[taskId] : undefined
        const name = builtin?.name ?? definition?.name ?? latest?.definition?.name ?? taskId
        const changed = latest && definition && latest.definition?.revision !== definition.revision
        const start = () => {
          const purpose = definition?.operation
            ? '向本项目管理端申请读取最新批次的测试汇总和 P0 未通过数。管理员单次批准后保存本机最近 5 份汇总，不含明细。'
            : (builtin?.purpose ??
              definition?.checks.map((rule) => rule.name + ' · ' + describe(rule)).join('\n'))
          if (
            !window.confirm(
              '启动「' +
                name +
                '」？\n' +
                purpose +
                (definition?.trackChanges ? '\n对比上次成功的文件索引。' : '') +
                '\n结果仅保存在本机，切换项目时自动取消。',
            )
          )
            return
          if (taskId === 'report' || taskId === 'index')
            void send({ action: 'runTask', taskId, generation: list.generation })
          else if (definition)
            void send({
              action: 'runTask',
              taskId,
              revision: definition.revision,
              generation: list.generation,
            })
        }
        return (
          <article key={taskId} aria-label={name}>
            <IconList size={19} />
            <div>
              <strong>{name}</strong>
              <em>{builtin ? 'Studio 内置' : definition ? '项目定义' : '仅历史记录'}</em>
              {builtin && <p>{builtin.purpose}</p>}
              {definition?.operation ? (
                <p>管理后台 API · 最新批次的通过率、P0 风险和发版条件。需在原版管理端单次批准。</p>
              ) : (
                definition && (
                  <details>
                    <summary>
                      {definition.checks.length} 项检查{definition.trackChanges && ' · 追踪变化'} ·{' '}
                      {definition.id} · 版本 {definition.revision.slice(0, 8)}
                    </summary>
                    {definition.checks.map((rule) => (
                      <p key={rule.name}>
                        {rule.name} · {describe(rule)}
                      </p>
                    ))}
                  </details>
                )
              )}
              {changed && <p>任务定义已更新，以下为旧版本记录。</p>}
              {latest ? (
                <Result run={latest} showVersion={!definition || changed} />
              ) : (
                <p>未运行</p>
              )}
              {runs.length > 1 && (
                <details>
                  <summary>历史记录（{runs.length - 1}）</summary>
                  {runs.slice(1).map((run) => (
                    <Result key={run.runId} run={run} />
                  ))}
                </details>
              )}
            </div>
            {running ? (
              <button
                disabled={busy}
                onClick={() =>
                  void send({
                    action: 'cancelTask',
                    taskId,
                    generation: list.generation,
                    runId: latest.runId,
                  })
                }
              >
                取消任务
              </button>
            ) : (
              (builtin || definition) && (
                <button className="primary" disabled={busy} onClick={start}>
                  {latest && !changed ? '重新运行' : '启动'}
                </button>
              )
            )}
          </article>
        )
      })}
    </section>
  )
}
