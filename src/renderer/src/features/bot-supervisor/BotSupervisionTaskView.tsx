import React from 'react'
import { BotManagedInspector } from './BotManagedInspector'
import { BotWorktreeDiffReview } from './BotWorktreeDiffReview'
import { badge, goal, useBotDraft, useSupervisor } from './use-bot-supervisor'
import './bot-supervisor.css'

function Ledger() {
  const { api, task, doc, request, run, busy, refresh } = useSupervisor()
  const [edit, set] = useBotDraft<{ source: string; expectedHash: string } | undefined>(
    'edit',
    undefined,
  )
  if (!doc || !task) return null
  const locked = ['running', 'waiting_review', 'done', 'dropped'].includes(doc.status)
  return (
    <section className="bot-ledger">
      <p>Bot/督导事务/{task.file}</p>
      <textarea
        aria-label="账本原文"
        spellCheck={false}
        readOnly={locked}
        value={edit?.source ?? doc.source}
        onChange={(e) =>
          set({
            source: doc.source.includes('\r\n')
              ? e.target.value.replaceAll('\n', '\r\n')
              : e.target.value,
            expectedHash: edit?.expectedHash ?? task.hash,
          })
        }
      />
      {edit && edit.expectedHash !== task.hash && (
        <p role="alert">磁盘账本已变化，请复制草稿后重新加载。</p>
      )}
      <header>
        <button
          onClick={() => {
            set(undefined)
            void refresh()
          }}
        >
          重新加载
        </button>
        <button
          disabled={locked || !edit || busy || edit.expectedHash !== task.hash}
          onClick={() =>
            edit &&
            void run(
              () => api.save({ ...request, ...edit }),
              '账本已保存',
              () => set(undefined),
            )
          }
        >
          保存账本
        </button>
      </header>
    </section>
  )
}
const stageText = {
  monitoring: '0 Token · 监听子任务事件',
  deciding: '拐点决策中',
  verifying: '核验门禁中',
  merging: '正在合入',
}
function Task() {
  const { api, task, doc, request, command, run, busy, stage, step, select, current, snapshot } =
    useSupervisor()
  const [raw, set] = useBotDraft('raw', false)
  if (!doc || !task) return <p>描述目标和验收条件。创建后可先核对账本，再开始督导。</p>
  const missing = snapshot?.sessions.some((s) => s.id === current?.target && s.treeMissing)
  const terminal = ['done', 'dropped'].includes(doc.status)
  const interrupted = doc.log.at(-1)?.includes('interrupted')
  return (
    <>
      <header>
        <strong>{badge(task)}</strong>
        <button aria-pressed={raw} onClick={() => set(!raw)}>
          {raw ? '督导步骤' : '账本 Markdown'}
        </button>
      </header>
      <div className="bot-scroll" hidden={raw}>
        <h3>{goal(task)}</h3>
        {stage && (
          <p className="bot-status" role="status">
            {stageText[stage]}
          </p>
        )}
        {doc.status === 'blocked' && <p className="bot-warning">{doc.log.at(-1)}</p>}
        {doc.steps.map((s) => (
          <button
            className="bot-step"
            key={s.id}
            aria-pressed={s.id === step?.id}
            onClick={() => select({ file: task.file, step: s.id })}
          >
            <header>
              <strong>
                {s.id} · {s.done ? '完成' : s === current ? '当前步骤' : '待执行'}
              </strong>
              <small>
                {s.kind === 'session' ? '会话' : '交办'} / {s.mode} · {s.attempts}/2
              </small>
            </header>
            {s.description}
          </button>
        ))}
        {task.readOnly ? (
          <section className="bot-card">
            <strong>待确认 · 写入范围与验收命令</strong>
            {doc.steps.map((s) => (
              <p key={s.id}>
                {s.id} · {s.mode} · {s.target || '新建'}
              </p>
            ))}
            <pre>{doc.verify_commands.join('\n') || '无验收命令'}</pre>
            <button
              disabled={busy}
              onClick={() => void run(() => api.confirmTask(request), '已确认，请核对后派发')}
            >
              确认范围与命令
            </button>
          </section>
        ) : (
          !terminal && (
            <>
              {missing && <p role="alert">隔离目录已丢失，未合入的改动无法恢复。</p>}
              {!missing && doc.status === 'waiting_review' && (
                <BotWorktreeDiffReview key={task.hash} />
              )}
              <div className="bot-actions">
                {stage ? (
                  <button
                    disabled={busy || stage === 'merging'}
                    onClick={() => void command('pause')}
                  >
                    暂停督导
                  </button>
                ) : missing ? (
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm('从已确认合入的基线重建隔离目录并恢复督导？'))
                        void command('rebuild')
                    }}
                  >
                    重建隔离目录并恢复
                  </button>
                ) : doc.status === 'draft' ? (
                  <button className="primary" disabled={busy} onClick={() => void command('start')}>
                    开始督导
                  </button>
                ) : (
                  doc.status !== 'waiting_review' && (
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() => void command('resume')}
                    >
                      {interrupted ? '确认中断并恢复' : '恢复督导'}
                    </button>
                  )
                )}
                {!stage && task.canResetBaseline && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          '后续隔离步骤将从当前 HEAD 重新开始，不再叠加此前未提交的合入改动。主工作区和暂存区保持原样。确认继续？',
                        )
                      )
                        void command('reset_baseline')
                    }}
                  >
                    以当前 HEAD 重设基线后继续
                  </button>
                )}
                {!stage && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm('放弃事务并清理未合入的隔离工作树？')) void command('drop')
                    }}
                  >
                    放弃事务
                  </button>
                )}
              </div>
            </>
          )
        )}
      </div>
      <div hidden={!raw}>
        <Ledger key={task.file} />
      </div>
    </>
  )
}
export function BotSupervisionTaskView() {
  const { api, workspace, scope, snapshot, task, step, run, busy, project, notice, refresh } =
    useSupervisor()
  const issues = [
    ...(task?.readOnly ? [task.error] : []),
    ...(snapshot?.diagnostics.issues ?? []).filter((i) => !task?.readOnly || i.file !== task.file),
  ]
  return (
    <main className="bot-ui bot-workspace">
      <section className="bot-center">
        <header>
          <strong>{scope === 'host' ? '主机 Bot' : task ? '督导事务' : '项目 Bot'}</strong>
          {snapshot?.enabled && (
            <button
              disabled={busy}
              onClick={() =>
                void run(() => api.exclude(project), '已在 .git/info/exclude 排除 Bot/')
              }
            >
              排除出 Git 提交
            </button>
          )}
          {project.rootPath && <button onClick={() => void refresh()}>刷新</button>}
        </header>
        {notice && <p role="status">{notice}</p>}
        {issues.map((issue, index) => (
          <p key={index} role="alert" className="bot-warning">
            {issue.file} {issue.line && '第 ' + issue.line + ' 行'} · {issue.code} · {issue.message}
          </p>
        ))}
        {scope === 'host' ? (
          <p>主机级全局 Bot · V2 即将推出</p>
        ) : workspace?.kind !== 'local' ? (
          <p>远程项目暂不支持运行本地督导 Bot</p>
        ) : !snapshot ? (
          <p>{notice ? '项目未加载' : '正在读取项目…'}</p>
        ) : !snapshot.enabled ? (
          <div className="bot-empty">
            <h3>让 Bot 持续督导这个项目</h3>
            <p>拆分步骤、监听进度，在出错时纠偏。写入和合入由你确认。</p>
            <p>开启后在当前项目创建 Bot/，保存工作规则、记忆与 Markdown 账本。</p>
            <button
              className="primary"
              disabled={busy}
              onClick={() => void run(() => api.setEnabled({ ...project, enabled: true }))}
            >
              开启项目 Bot
            </button>
          </div>
        ) : task?.readOnly && !task.preview ? (
          <p>账本只读，请修复源文件后刷新。</p>
        ) : (
          <Task key={task?.file} />
        )}
      </section>
      {snapshot?.enabled && <BotManagedInspector key={task?.file + '-' + step?.id} />}
    </main>
  )
}
