import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import {
  patchReminder,
  type ReminderRow,
  type ReminderCommand,
  type ReminderView,
  type ReminderReply,
} from '@shared/scheduled-task/reminder'
import { useSettingsStore } from '../../stores/settings-store'
import { askAi } from '../workspace-open/diary-ai'
import { ReminderForm, label, when } from './ReminderForm'
import { openReminderWorkspace, request, useReminderFocus, visit } from './reminder-navigation'

type NotifyKey =
  | 'notifySchedule'
  | 'notifyCondition'
  | 'notifyApproval'
  | 'notifySuccess'
  | 'notifyFailure'
  | 'notifyMessage'
  | 'notifyPreview'

const REMINDER_PREFS: Array<{ key: NotifyKey; label: string; sub: string }> = [
  { key: 'notifySchedule', label: '时刻提醒', sub: '按日期、每日或工作日触发' },
  { key: 'notifyCondition', label: '条件提醒', sub: '定时任务运行成功或失败时触发' },
]

const AGENT_PREFS: Array<{ key: NotifyKey; label: string; sub: string }> = [
  { key: 'notifyApproval', label: '等待审批', sub: '需要你确认执行权限时' },
  { key: 'notifySuccess', label: 'Agent 已回复', sub: '长任务完成并给出回复' },
  { key: 'notifyFailure', label: '运行失败', sub: '任务异常中断或报错' },
  { key: 'notifyMessage', label: 'Agent / Bot 主动消息', sub: '定时巡检或主动回报' },
]

function Preferences() {
  const settings = useSettingsStore((s) => s.settings)
  const update = useSettingsStore((s) => s.updateSettings)
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const [showTroubleshoot, setShowTroubleshoot] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const togglePref = (key: NotifyKey, checked: boolean) => {
    void update({ [key]: checked })
      .then((ok) => {
        if (!mounted.current) return
        if (!ok) setNotice({ tone: 'error', text: '保存通知偏好失败' })
        else setNotice((current) => (current?.tone === 'error' ? null : current))
      })
      .catch(() => {
        if (mounted.current) setNotice({ tone: 'error', text: '保存通知偏好失败' })
      })
  }

  const renderToggleItem = (item: { key: NotifyKey; label: string; sub: string }) => (
    <label key={item.key} className="rem-toggle-row">
      <span className="rem-toggle-text">
        <span className="rem-toggle-label">{item.label}</span>
        <span className="rem-toggle-sub">{item.sub}</span>
      </span>
      <span className="rem-switch">
        <input
          type="checkbox"
          checked={settings[item.key] !== false}
          onChange={(e) => togglePref(item.key, e.target.checked)}
        />
        <span className="rem-switch-track" aria-hidden="true" />
        <span className="rem-switch-thumb" aria-hidden="true" />
      </span>
    </label>
  )

  return (
    <section className="rem-section">
      <div className="rem-section-head">
        <div className="rem-section-title-group">
          <strong className="rem-section-title">通知偏好</strong>
          <span className="rem-section-desc">关闭通知不影响提醒计划本身，仍可随时在下方查看</span>
        </div>
        <div className="rem-section-controls">
          <button
            type="button"
            className="rem-btn"
            disabled={testing}
            onClick={() => {
              setTesting(true)
              void request({ action: 'test' })
                .then((r) => {
                  if (!mounted.current) return
                  const text = r.issues.join(' ').trim()
                  setNotice({
                    tone: 'info',
                    text: text || '已发送测试桌面通知，请留意系统横幅。',
                  })
                })
                .catch((e) => {
                  if (mounted.current) setNotice({ tone: 'error', text: String(e) })
                })
                .finally(() => {
                  if (mounted.current) setTesting(false)
                })
            }}
          >
            {testing ? '发送中…' : '发送测试通知'}
          </button>
        </div>
      </div>

      <div className="rem-panel-card">
        <div className="rem-pref-groups">
          <div className="rem-pref-col">
            <div className="rem-pref-col-title">提醒计划触发</div>
            <div className="rem-toggle-list">{REMINDER_PREFS.map(renderToggleItem)}</div>
          </div>
          <div className="rem-pref-col">
            <div className="rem-pref-col-title">Agent 与 Bot 通知</div>
            <div className="rem-toggle-list">{AGENT_PREFS.map(renderToggleItem)}</div>
          </div>
        </div>

        <label className="rem-pref-privacy">
          <span className="rem-toggle-text">
            <span className="rem-toggle-label">显示通知正文</span>
            <span className="rem-toggle-sub">
              关闭后仅展示事件标题，适合共享屏幕或投屏时保护内容隐私
            </span>
          </span>
          <span className="rem-switch">
            <input
              type="checkbox"
              checked={settings.notifyPreview !== false}
              onChange={(e) => togglePref('notifyPreview', e.target.checked)}
            />
            <span className="rem-switch-track" aria-hidden="true" />
            <span className="rem-switch-thumb" aria-hidden="true" />
          </span>
        </label>

        {notice && (
          <div
            className={`rem-notice-bar${notice.tone === 'error' ? ' is-error' : ''}`}
            role={notice.tone === 'error' ? 'alert' : 'status'}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              className="rem-btn rem-btn-ghost rem-btn-sm"
              onClick={() => setNotice(null)}
            >
              关闭
            </button>
          </div>
        )}

        <div className="rem-pref-footer">
          <div className="rem-pref-footer-row">
            <span>桌面横幅由系统通知中心托管，专注模式、屏幕共享或镜像期间可能被系统静音。</span>
            <button
              type="button"
              className="rem-link-btn"
              onClick={() => setShowTroubleshoot((open) => !open)}
            >
              {showTroubleshoot ? '收起系统排查' : '收不到通知？查看排查'}
            </button>
          </div>
          {showTroubleshoot && (
            <div className="rem-troubleshoot-box">
              1. 打开 <strong>Mac 系统设置 → 通知</strong>，找到当前运行的 CCLink
              Studio，确认已开启「允许通知」并将提醒样式设为横幅或提醒。
              <br />
              2.
              若当前处于专注模式、屏幕共享或外接镜像投屏，系统会默认静音横幅，可在结束后重新点击「发送测试通知」确认。
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

type List = Extract<ReminderReply, { ok: true }>
export function ReminderPanel({
  project,
  collapsible = false,
}: {
  project?: string
  collapsible?: boolean
}) {
  return <ReminderList key={project} project={project} collapsible={collapsible} />
}

function ReminderList({ project, collapsible }: { project?: string; collapsible: boolean }) {
  const [data, setData] = useState<List>()
  const [loadedVersion, setLoadedVersion] = useState<number>()
  const contentRef = useRef<HTMLDivElement>(null)

  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const [filter, setFilter] = useState('*')
  const { target, version } = useReminderFocus()
  useEffect(() => {
    if (creating) contentRef.current?.querySelector<HTMLElement>('.rem-form-card input')?.focus()
  }, [creating])
  const hasProjectDraft = useDrafts((drafts) => {
    if (!project) return false
    for (const key of drafts.keys()) {
      try {
        const parsed = JSON.parse(key)
        if (Array.isArray(parsed) && parsed[0] === project) return true
      } catch {
        // Ignore unexpected draft keys.
      }
    }
    return false
  })
  useEffect(() => {
    if (!project && target) setFilter(target.scope ?? '')
  }, [target, project])
  useEffect(() => {
    let live = true
    void request(project ? { action: 'list', scope: project } : { action: 'list' })
      .then((r) => {
        if (live) {
          setData(r)
          setLoadedVersion(version)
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
  const isEmpty = !creating && Boolean(data) && items.length === 0
  const isFilteredEmpty = isEmpty && !project && filter !== '*' && (data?.items.length ?? 0) > 0
  const showHeaderCreate = !creating && (!data || items.length > 0 || !!error || hasProjectDraft)
  const initialFormScope = !project && filter !== '*' ? filter : undefined
  const extraFilterProject =
    !project && filter !== '*' && filter !== '' && data && !data.projects.includes(filter)
      ? filter
      : null
  const shouldCollapse =
    collapsible &&
    Boolean(project) &&
    loadedVersion === version &&
    isEmpty &&
    !error &&
    !(data?.issues.length ?? 0) &&
    !hasProjectDraft &&
    target?.scope !== project

  if (shouldCollapse) {
    return (
      <div className="workspace-settings-disclosure reminder-disclosure">
        <details className="workspace-settings-disclosure" aria-label="提醒计划">
          <summary>
            <span className="workspace-settings-disclosure-left">
              <strong className="workspace-settings-disclosure-title">项目提醒</strong>
              <span className="muted">暂无本项目提醒（全局通知设置中可查看全部提醒）</span>
            </span>
          </summary>
          <div className="workspace-settings-disclosure-body">
            保存到此项目的「提醒/本机」目录，Studio 运行期间生效，错过的时刻不补发。
          </div>
        </details>
        <button type="button" className="rem-btn" onClick={() => setCreating(true)}>
          新建提醒
        </button>
      </div>
    )
  }

  const content = (
    <div ref={contentRef} className="reminders">
      {!project && (
        <div className="rem-page-header">
          <h2>通知与提醒</h2>
          <span className="rem-page-subtitle">
            管理桌面通知偏好，以及 Studio 个人与本机项目的提醒计划
          </span>
        </div>
      )}

      {!project && <Preferences />}

      <section className="rem-section">
        <div className="rem-section-head">
          <div className="rem-section-title-group">
            <strong className="rem-section-title">提醒计划</strong>
            <span className="rem-section-desc">
              {project ? '保存到此项目的「提醒/本机」目录' : '汇总 Studio 个人和本机已登记项目'} ·
              Studio 运行期间生效，错过的时刻不补发
            </span>
          </div>
          <div className="rem-section-controls">
            {!project && (
              <select
                aria-label="按归属筛选"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="*">全部归属</option>
                <option value="">Studio 个人</option>
                {extraFilterProject && (
                  <option value={extraFilterProject} title={extraFilterProject}>
                    {label(extraFilterProject)}
                  </option>
                )}
                {data?.projects.map((p) => (
                  <option key={p} value={p} title={p}>
                    {label(p)}
                  </option>
                ))}
              </select>
            )}
            {showHeaderCreate && (
              <button
                type="button"
                className="rem-btn rem-btn-primary"
                onClick={() => setCreating(true)}
              >
                新建提醒
              </button>
            )}
          </div>
        </div>

        {error && (
          <p className="rem-alert-banner" role="alert">
            {error}
          </p>
        )}
        {data?.issues.map((issue) => (
          <p className="rem-alert-banner" role="alert" key={issue}>
            {issue}
          </p>
        ))}

        {creating && (
          <ReminderForm
            project={project}
            defaultScope={initialFormScope}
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

        {!data && !error && <p role="status">正在读取提醒计划…</p>}
        {hasProjectDraft && isEmpty && <p role="status">仍有未保存的提醒草稿，原计划暂未列出。</p>}
        {isEmpty && !error && !hasProjectDraft && (
          <div className="rem-empty-card">
            <div className="rem-empty-title">
              {isFilteredEmpty ? '当前归属下暂无提醒计划' : '暂无提醒计划'}
            </div>
            <div className="rem-empty-desc">
              {isFilteredEmpty
                ? '可以为此归属新建提醒，或切换回「全部归属」查看已有计划。'
                : '可新建定时或条件提醒，或在 Agent 生成的时间表下方选择「设为提醒」。'}
            </div>
            <div className="rem-empty-actions">
              <button
                type="button"
                className="rem-btn rem-btn-primary"
                onClick={() => setCreating(true)}
              >
                新建提醒
              </button>
              {isFilteredEmpty && (
                <button type="button" className="rem-btn" onClick={() => setFilter('*')}>
                  查看全部归属
                </button>
              )}
            </div>
          </div>
        )}

        {items.length > 0 && (
          <div className="rem-plan-list">
            {items.map((item) => (
              <Plan
                key={JSON.stringify([item.scope, item.file])}
                item={item}
                showScopeTag={!project}
                onSaved={(result) =>
                  setData(
                    (current) =>
                      current && {
                        ...current,
                        items: [
                          ...current.items.filter((i) => i.scope !== item.scope),
                          ...result.items,
                        ],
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
          </div>
        )}
      </section>
    </div>
  )
  if (collapsible && project) {
    return (
      <section className="workspace-settings-group" aria-label="提醒计划">
        {content}
      </section>
    )
  }
  return content
}

// Both settings entrances share the same in-memory draft. Filtering or following a
// notification unmounts Plan, but only an explicit discard or a successful save ends editing.
type Draft = { raw: string; revision: string; row?: ReminderRow }
const useDrafts = create<Map<string, Draft>>(() => new Map())
type Removal = { revision: string; row?: ReminderRow }

function Plan({
  item,
  focus,
  showScopeTag,
  onSaved,
}: {
  item: ReminderView
  focus?: string
  showScopeTag: boolean
  onSaved: (result: List) => void
}) {
  const { scope, file, revision, doc } = item
  const ref = { scope, file, revision }
  const key = JSON.stringify([scope, file])
  const draft = useDrafts((drafts) => drafts.get(key))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Removal>()
  const confirm = pending?.revision === revision ? pending : undefined
  const rowRef = useRef<HTMLDivElement>(null)
  const editing = !!draft
  useEffect(() => {
    if (focus) rowRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [focus])
  useEffect(() => {
    if (pending && pending.revision !== revision) {
      setPending(undefined)
      setError('文档已更新，已取消移除。请核对后重试。')
    }
  }, [pending, revision])
  function setDraft(next?: Draft) {
    const drafts = new Map(useDrafts.getState())
    // A save can finish after navigation and a newer edit. Keep that newer draft.
    if (drafts.get(key) !== draft) return
    if (next) drafts.set(key, next)
    else drafts.delete(key)
    useDrafts.setState(drafts, true)
    if (!!next !== !!draft)
      void request({ action: 'editing', ...ref, value: !!next }).catch((e) => setError(String(e)))
  }
  async function run(action: ReminderCommand | (() => Promise<void>)) {
    setBusy(true)
    setError('')
    try {
      if (typeof action === 'function') await action()
      else {
        onSaved(await request(action))
        if (draft) setDraft()
        setPending(undefined)
        useReminderFocus.setState((s) => ({ version: s.version + 1 }))
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function agent() {
    const target = await openReminderWorkspace(scope)
    askAi(
      '请用 reminder_list 和 reminder_save 修改' +
        label(scope) +
        ' 的提醒文档「' +
        file +
        '」（scope=' +
        (scope ? 'project' : 'personal') +
        '），保留其他行和备注。我的要求是：',
      target,
    )
  }
  function remove() {
    if (!confirm) return
    if (!confirm.row) {
      void run({ action: 'remove', ...ref })
      return
    }
    if (!doc || doc.rows.length < 2 || !doc.rows.some((row) => row.id === confirm.row?.id)) {
      setPending(undefined)
      setError('提醒行已变化，请重新核对。')
      return
    }
    void run({ action: 'save', ...ref, raw: patchReminder(item.raw, confirm.row.id, null) })
  }

  const statusTone = item.problem ? 'is-error' : item.enabled ? 'is-active' : 'is-paused'
  const statusText = item.problem
    ? '需检查'
    : item.enabled
      ? item.upcoming.length
        ? '下次 ' + when(item.upcoming[0].at)
        : doc?.taskId
          ? '等待任务结果'
          : '已结束'
      : '已暂停'

  return (
    <article className="rem-plan-card">
      <div className="rem-plan-head">
        <div className="rem-plan-title-wrap">
          <div className="rem-plan-title-line">
            <strong className="rem-plan-title">{doc?.title ?? file}</strong>
            {showScopeTag && <span className="rem-scope-tag">{label(scope)}</span>}
          </div>
          <span className="rem-plan-meta" title={scope ?? 'Studio 个人'}>
            {scope ? label(scope) + ' / 提醒/本机' : 'Studio 个人 / 提醒'}/{file}
            {doc?.timezone ? ` · ${doc.timezone}` : ''}
          </span>
        </div>
        <span className={`rem-status-pill ${statusTone}`}>{statusText}</span>
      </div>

      {item.problem && (
        <p className="rem-plan-alert" role="alert">
          {item.problem}
        </p>
      )}

      {doc && doc.rows.length > 0 && (
        <div className="rem-rows">
          {doc.rows.map((row) => {
            const next = item.upcoming.find((n) => n.row === row.id)
            return (
              <div
                className={'rem-item-row' + (focus === row.id ? ' rem-focus' : '')}
                key={row.id}
                ref={focus === row.id ? rowRef : null}
              >
                <div className="rem-item-main">
                  <span className="rem-item-text">{row.text}</span>
                  <span className="rem-item-rule">
                    {row.rule}
                    {next ? ' · 下次 ' + when(next.at) : ''}
                  </span>
                </div>
                {!editing && !confirm && (
                  <div className="rem-item-actions">
                    <button
                      type="button"
                      className="rem-btn rem-btn-ghost rem-btn-sm"
                      disabled={busy}
                      onClick={() => setDraft({ raw: item.raw, revision, row })}
                    >
                      编辑
                    </button>
                    {next && (
                      <button
                        type="button"
                        className="rem-btn rem-btn-ghost rem-btn-sm"
                        disabled={busy}
                        onClick={() => void run({ action: 'skip', ...ref, row: row.id })}
                      >
                        跳过下次
                      </button>
                    )}
                    {doc.rows.length > 1 && (
                      <button
                        type="button"
                        className="rem-btn rem-btn-danger-ghost rem-btn-sm"
                        disabled={busy}
                        onClick={() => setPending({ revision, row })}
                      >
                        移除此项
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {item.last && <div className="rem-plan-last">{item.last}</div>}
      {error && (
        <p className="rem-plan-alert" role="alert">
          {error}
        </p>
      )}

      {confirm ? (
        <div className="rem-confirm-inline">
          <span>{confirm.row ? '移除「' + confirm.row.text + '」？' : '删除整份提醒文档？'}</span>
          <div className="rem-section-controls">
            <button
              type="button"
              className="rem-btn rem-btn-primary rem-btn-sm"
              disabled={busy}
              onClick={remove}
            >
              确认移除
            </button>
            <button
              type="button"
              className="rem-btn rem-btn-sm"
              disabled={busy}
              onClick={() => setPending(undefined)}
            >
              取消
            </button>
          </div>
        </div>
      ) : draft ? (
        <div className="rem-plan-editor">
          {draft.row ? (
            <div className="rem-plan-editor-row">
              <label className="rem-field">
                <span className="rem-field-label">触发规则</span>
                <input
                  disabled={busy}
                  aria-label="触发规则"
                  value={draft.row.rule}
                  onChange={(e) =>
                    setDraft({ ...draft, row: { ...draft.row!, rule: e.target.value } })
                  }
                />
              </label>
              <label className="rem-field">
                <span className="rem-field-label">通知内容</span>
                <input
                  disabled={busy}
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
              disabled={busy}
              aria-label="提醒 Markdown 原文"
              spellCheck={false}
              value={draft.raw}
              onChange={(e) => setDraft({ ...draft, raw: e.target.value })}
            />
          )}
          <div className="rem-form-actions">
            <button
              type="button"
              className="rem-btn rem-btn-primary rem-btn-sm"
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
              className="rem-btn rem-btn-sm"
              disabled={busy}
              onClick={() => {
                setDraft(undefined)
                setError('')
              }}
            >
              放弃编辑
            </button>
          </div>
        </div>
      ) : (
        revision && (
          <div className="rem-plan-footer">
            <div className="rem-plan-footer-left">
              <button
                type="button"
                className="rem-btn rem-btn-sm"
                disabled={busy || !doc}
                onClick={() => void run({ action: 'enable', ...ref, value: !item.enabled })}
              >
                {item.enabled ? '暂停' : '启用'}
              </button>
              <button
                type="button"
                className="rem-btn rem-btn-ghost rem-btn-sm"
                disabled={busy}
                onClick={() => setDraft({ raw: item.raw, revision })}
              >
                打开文档
              </button>
              <button
                type="button"
                className="rem-btn rem-btn-ghost rem-btn-sm"
                disabled={busy}
                onClick={() => void run(agent)}
              >
                让 Agent 修改
              </button>
              {item.conversation && (
                <button
                  type="button"
                  className="rem-btn rem-btn-ghost rem-btn-sm"
                  onClick={() =>
                    void run(() =>
                      visit(
                        item.conversation!,
                        item.scope ? { workspaceKey: item.scope } : undefined,
                      ),
                    )
                  }
                >
                  来源会话
                </button>
              )}
            </div>
            <button
              type="button"
              className="rem-btn rem-btn-danger-ghost rem-btn-sm"
              disabled={busy}
              onClick={() => setPending({ revision })}
            >
              移除计划
            </button>
          </div>
        )
      )}
    </article>
  )
}
