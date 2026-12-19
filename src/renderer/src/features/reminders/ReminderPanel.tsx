import { useEffect, useRef, useState } from 'react'
import {
  patchReminder,
  type ReminderRow,
  type ReminderCommand,
  type ReminderView,
  type ReminderReply,
} from '@shared/scheduled-task/reminder'
import { useSettingsStore } from '../../stores/settings-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { askAi } from '../workspace-open/diary-ai'
import { ReminderForm, label, when } from './ReminderForm'
import { request, useReminderFocus, visit } from './reminder-navigation'

const categories = {
  notifySchedule: '时刻提醒',
  notifyCondition: '条件提醒',
  notifyApproval: '等待审批',
  notifySuccess: 'Agent 已回复',
  notifyFailure: '运行失败',
  notifyMessage: 'Agent / Bot 主动消息',
  notifyPreview: '显示通知正文',
} as const
function Preferences() {
  const settings = useSettingsStore((s) => s.settings)
  const update = useSettingsStore((s) => s.updateSettings)
  const [notice, setNotice] = useState('')
  return (
    <section className="rem-card">
      <div className="rem-line">
        <strong className="rem-grow">通知偏好</strong>
        <button
          type="button"
          onClick={() =>
            void request({ action: 'test' })
              .then((r) => setNotice(r.issues.join(' ')))
              .catch((e) => setNotice(String(e)))
          }
        >
          发送测试通知
        </button>
      </div>
      <div className="rem-options">
        {(Object.keys(categories) as Array<keyof typeof categories>).map((k) => (
          <label key={k}>
            <input
              type="checkbox"
              checked={settings[k] !== false}
              onChange={(e) =>
                void update({ [k]: e.target.checked }).then((ok) => {
                  if (!ok) setNotice('保存通知偏好失败')
                })
              }
            />
            {categories[k]}
          </label>
        ))}
      </div>
      <small>
        {notice && notice + ' · '}关闭横幅后保留提醒计划。未看到通知时请检查 Mac 系统设置 → 通知 →
        CCLink Studio 和专注模式。
      </small>
    </section>
  )
}

type List = Extract<ReminderReply, { ok: true }>
export function ReminderPanel({ project }: { project?: string }) {
  const [data, setData] = useState<List>()
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const [filter, setFilter] = useState('*')
  const { target, version } = useReminderFocus()
  useEffect(() => {
    if (!project && target) setFilter(target.scope ?? '')
  }, [target, project])
  useEffect(() => {
    let live = true
    void request(project ? { action: 'list', scope: project } : { action: 'list' })
      .then((r) => {
        if (live) {
          setData(r)
          setError('')
        }
      })
      .catch((e) => {
        if (live) setError(String(e))
      })
    return () => {
      live = false
    }
  }, [project, version])
  const items =
    data?.items.filter((i) => project || filter === '*' || (i.scope ?? '') === filter) ?? []
  return (
    <div className="reminders">
      <div className="rem-line">
        <strong className="rem-grow">提醒计划</strong>
        {!project && (
          <select
            aria-label="按归属筛选"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="*">全部归属</option>
            <option value="">Studio 个人</option>
            {data?.projects.map((p) => (
              <option key={p} value={p} title={p}>
                {label(p)}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="rem-primary" onClick={() => setCreating(true)}>
          新建提醒
        </button>
      </div>
      <small>
        {project ? '保存到此项目的「提醒/本机」目录。' : '汇总 Studio 个人和本机已登记项目。'}Studio
        运行期间生效，错过的时刻不补发。
      </small>
      {error && <p role="alert">{error}</p>}
      {data?.issues.map((issue) => (
        <p role="alert" key={issue}>
          {issue}
        </p>
      ))}
      {creating && (
        <ReminderForm
          project={project}
          projects={data?.projects ?? []}
          onClose={() => setCreating(false)}
          onSave={(item) => {
            setCreating(false)
            setFilter(item.scope ?? '')
            useReminderFocus.setState((s) => ({
              version: s.version + 1,
              target: {
                kind: 'plan',
                scope: item.scope,
                file: item.file,
                row: item.upcoming[0]?.row ?? '1',
              },
            }))
          }}
        />
      )}
      {!creating && data && !items.length && (
        <div className="rem-card">
          <small>暂无提醒。可以新建计划，或在 Agent 的时间表下选择「设为提醒」。</small>
        </div>
      )}
      {items.map((item) => (
        <Plan
          key={JSON.stringify([item.scope, item.file])}
          item={item}
          onSaved={(result) =>
            setData(
              (current) =>
                current && {
                  ...current,
                  items: [...current.items.filter((i) => i.scope !== item.scope), ...result.items],
                },
            )
          }
          focus={
            target && target.scope === item.scope && target.file === item.file
              ? target.row
              : undefined
          }
        />
      ))}
      {!project && <Preferences />}
    </div>
  )
}

function Plan({
  item,
  focus,
  onSaved,
}: {
  item: ReminderView
  focus?: string
  onSaved: (result: List) => void
}) {
  const { scope, file, revision, doc } = item
  const ref = { scope, file, revision }
  const [draft, setDraft] = useState<{ raw: string; revision: string; row?: ReminderRow }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState('')
  const rowRef = useRef<HTMLDivElement>(null)
  const editing = !!draft
  useEffect(() => {
    if (focus) rowRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [focus])
  useEffect(() => {
    if (!editing) return
    const mark = (value: boolean) =>
      void request({ action: 'editing', scope, file, revision, value }).catch(() => {})
    mark(true)
    return () => mark(false)
  }, [editing, scope, file, revision])
  async function run(action: ReminderCommand | (() => Promise<void>)) {
    setBusy(true)
    setError('')
    try {
      if (typeof action === 'function') await action()
      else {
        onSaved(await request(action))
        setDraft(undefined)
        setConfirm('')
        useReminderFocus.setState((s) => ({ version: s.version + 1 }))
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function agent() {
    if (scope)
      await (
        await import('../workspace-open/workspace-open-controller')
      ).openWorkspaceRef({ kind: 'local', path: scope })
    useAppPageStore.getState().showWorkbench()
    askAi(
      '请用 reminder_list 和 reminder_save 修改' +
        label(scope) +
        ' 的提醒文档「' +
        file +
        '」（scope=' +
        (scope ? 'project' : 'personal') +
        '），保留其他行和备注。我的要求是：',
    )
  }
  function remove(row?: string) {
    if (row && doc && doc.rows.length > 1)
      void run({ action: 'save', ...ref, raw: patchReminder(item.raw, row, null) })
    else void run({ action: 'remove', ...ref })
  }
  return (
    <article className="rem-card">
      <div className="rem-line">
        <strong className="rem-grow">{doc?.title ?? file}</strong>
        <span className={item.enabled && !item.problem ? 'rem-on' : ''}>
          {item.problem
            ? '需检查'
            : item.enabled
              ? item.upcoming.length
                ? '下次 ' + when(item.upcoming[0].at)
                : doc?.taskId
                  ? '等待任务结果'
                  : '已结束'
              : '已暂停'}
        </span>
      </div>
      <small title={scope ?? 'Studio 个人'}>
        {scope ? label(scope) + ' / 提醒/本机' : 'Studio 个人 / 提醒'}/{file} · {doc?.timezone}
      </small>
      {item.problem && <p role="alert">{item.problem}</p>}
      {doc?.rows.map((row) => {
        const next = item.upcoming.find((n) => n.row === row.id)
        return (
          <div
            className={'rem-line rem-row' + (focus === row.id ? ' rem-focus' : '')}
            key={row.id}
            ref={focus === row.id ? rowRef : null}
          >
            <span className="rem-grow">
              {row.text}
              <br />
              <small>
                {row.rule}
                {next ? ' · 下次 ' + when(next.at) : ''}
              </small>
            </span>
            {!editing && !confirm && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setDraft({ raw: item.raw, revision, row })}
              >
                编辑
              </button>
            )}
            {!editing && next && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void run({ action: 'skip', ...ref, row: row.id })}
              >
                跳过下次
              </button>
            )}
            {!editing && doc.rows.length > 1 && (
              <button type="button" disabled={busy} onClick={() => setConfirm(row.id)}>
                移除此项
              </button>
            )}
          </div>
        )
      })}
      {item.last && <small>{item.last}</small>}
      {error && <p role="alert">{error}</p>}
      {confirm ? (
        <div className="rem-line">
          {confirm === '*'
            ? '删除整份提醒文档？'
            : '移除「' + doc?.rows.find((r) => r.id === confirm)?.text + '」？'}
          <button
            type="button"
            disabled={busy}
            onClick={() => remove(confirm === '*' ? undefined : confirm)}
          >
            确认移除
          </button>
          <button type="button" onClick={() => setConfirm('')}>
            取消
          </button>
        </div>
      ) : draft ? (
        <>
          {draft.row ? (
            <div className="rem-line">
              <label>
                触发规则{' '}
                <input
                  aria-label="触发规则"
                  value={draft.row.rule}
                  onChange={(e) =>
                    setDraft({ ...draft, row: { ...draft.row!, rule: e.target.value } })
                  }
                />
              </label>
              <label>
                通知内容{' '}
                <input
                  maxLength={240}
                  value={draft.row.text}
                  onChange={(e) =>
                    setDraft({ ...draft, row: { ...draft.row!, text: e.target.value } })
                  }
                />
              </label>
            </div>
          ) : (
            <textarea
              aria-label="提醒 Markdown 原文"
              spellCheck={false}
              value={draft.raw}
              onChange={(e) => setDraft({ ...draft, raw: e.target.value })}
            />
          )}
          <div className="rem-line">
            <button
              type="button"
              className="rem-primary"
              disabled={busy}
              onClick={() =>
                void run({
                  action: 'save',
                  ...ref,
                  revision: draft.revision,
                  raw: draft.row ? patchReminder(draft.raw, draft.row.id, draft.row) : draft.raw,
                })
              }
            >
              保存文档
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(undefined)
                setError('')
              }}
            >
              放弃编辑
            </button>
          </div>
        </>
      ) : (
        revision && (
          <div className="rem-line">
            <button
              type="button"
              disabled={busy}
              onClick={() => setDraft({ raw: item.raw, revision })}
            >
              打开文档
            </button>
            <button type="button" disabled={busy} onClick={() => void run(agent)}>
              让 Agent 修改
            </button>
            <button
              type="button"
              disabled={busy || !doc}
              onClick={() => void run({ action: 'enable', ...ref, value: !item.enabled })}
            >
              {item.enabled ? '暂停' : '启用'}
            </button>
            {item.conversation && (
              <button type="button" onClick={() => void run(() => visit(item.conversation!))}>
                来源会话
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => setConfirm('*')}>
              移除计划
            </button>
          </div>
        )
      )}
    </article>
  )
}
