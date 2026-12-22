import { ReportHome } from './ReportHome'
import { HomeTabs, HomeBlocks } from './MarkdownHome'
import { homeLayout } from './home-layout'
import { Fragment, useMemo, useState, useRef, useEffect, type ReactNode } from 'react'
import {
  homeStates,
  phaseNames,
  projectLink,
  results,
  type ProjectHome as Document,
  type HomeFocus,
  type HomeWork,
} from '@shared/project-home-v2'
import {
  IconChevronRight,
  IconFile,
  IconList,
  IconCheck,
  IconClose,
} from '../../components/common/Icons'
import logo from '../../../../../resources/icon.png'
import './project-home.css'

type Props = {
  ruleText?: string | null
  doc: Document
  raw: string
  open: (path: string) => void
  source: () => void
  actions?: ReactNode
  saveDate?: (stage: Document['plans'][number], date: string) => Promise<void>
  initial?: HomeFocus
  origin: string
}
function Panel({
  title,
  action,
  children,
}: {
  title: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="ph-card">
      <div className="ph-head">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}
function Drawer({
  title,
  children,
  close,
}: {
  title: string
  children: ReactNode
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="ph-drawer"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current && e.clientX < e.currentTarget.getBoundingClientRect().left)
          close()
      }}
    >
      <div className="ph-head">
        <h2>{title}</h2>
        <button aria-label="关闭" onClick={close}>
          <IconClose />
        </button>
      </div>
      {children}
    </dialog>
  )
}
const filters = { all: '全部', todo: '待办', pending: '待验收', done: '已验证', risk: '风险' }
const tones = { done: 'green', todo: 'blue', risk: 'red' }
export function ProjectHome({
  doc: d,
  raw,
  open,
  source,
  origin,
  actions,
  saveDate,
  initial,
  ruleText,
}: Props) {
  const layout = useMemo(() => homeLayout(ruleText, d), [ruleText, d])
  const [selected, select] = useState<string | undefined>(initial)
  const focus = selected ?? layout.pages[0]?.key ?? '项目概览'
  const [pending, onlyPending] = useState(false)
  const [search, query] = useState('')
  const [chosen, choose] = useState('')
  const [drawer, show] = useState('')
  const [dateBase, setDateBase] = useState('')
  const [error, fail] = useState('')
  const [saving, busy] = useState(false)
  const [notice, notify] = useState('')
  const empty = <small>未登记</small>
  const stage =
    d.plans.find((p) => p.name === chosen) ?? d.plans.find((p) => p.current) ?? d.plans[0]
  const targetTab =
    focus === 'done' || focus === 'todo' || focus === 'risk'
      ? '研发进度'
      : focus === 'daily' || focus === 'releases'
        ? '研发动态'
        : focus
  const tab =
    layout.pages.length && !layout.pages.some((p) => p.key === targetTab)
      ? layout.pages[0]?.key
      : targetTab
  const custom = layout.pages.find((p) => p.key === tab)?.blocks
  const filter = pending
    ? 'pending'
    : focus === 'done' || focus === 'todo' || focus === 'risk'
      ? focus
      : 'all'
  const byId = new Map(d.work.map((w) => [w.id, w]))
  const item = byId.get(drawer)
  const pins = d.pins.map((id) => byId.get(id)!).filter((w) => w.status !== 'verified')
  const done = d.work.filter((w) => w.status === 'verified')
  const todo = d.work.filter((w) => w.status !== 'verified')
  const risk = d.work.filter((w) => w.risk)
  const groups = { done, todo, risk, all: d.work, pending: todo.filter((w) => w.status === 'done') }
  const color = (w: HomeWork) =>
    w.status === 'verified' ? 'green' : w.status === 'done' ? 'blue' : w.risk ? 'amber' : ''
  function go(dest: string) {
    select(dest)
    onlyPending(false)
    query('')
    show('')
  }
  function link(ref: string, key?: number) {
    const a = projectLink(ref)
    return a ? (
      <button
        type="button"
        className="ph-link"
        key={key}
        title={a.target}
        onClick={() => open(a.target)}
      >
        {a.label} ↗
      </button>
    ) : (
      <span key={key}>{ref}</span>
    )
  }
  function rows(lines: string[]) {
    return lines.length
      ? lines.map((s, i) => (
          <div className="ph-row" key={i}>
            {s.split(' · ').map((part, j) => {
              const cmd = /^`([^`]+)`$/.exec(part)?.[1]
              return cmd ? (
                <button
                  key={j}
                  title="仅复制命令"
                  onClick={() =>
                    void navigator.clipboard.writeText(cmd).then(
                      () => notify('已复制命令，未执行'),
                      () => notify('复制失败'),
                    )
                  }
                >
                  <code>{cmd}</code> ⧉
                </button>
              ) : (
                link(part, j)
              )
            })}
          </div>
        ))
      : empty
  }
  function pick(w: HomeWork, long = false) {
    return (
      <button key={w.id} className="ph-row ph-pick" onClick={() => show(w.id)}>
        <code>{w.id}</code>
        <span className="ph-grow">
          {w.title}
          {long && <small>{w.next ?? w.category}</small>}
        </span>
        <small className={w.priority === 'P0' ? 'red' : ''}>{w.priority}</small>
        <span className={'ph-label ' + color(w)}>{homeStates[w.status]}</span>
        <IconChevronRight />
      </button>
    )
  }
  const stats = (
    <div className="ph-metrics">
      {(['done', 'todo', 'risk'] as const).map((k) => (
        <button key={k} data-count={k} className={tones[k]} onClick={() => go(k)}>
          <span className="ph-symbol">
            {k === 'done' ? <IconCheck /> : k === 'todo' ? <IconList /> : '△'}
          </span>
          <span className="ph-grow">
            <small>
              {filters[k]}
              {k === 'done' && done.length > 0 && done.every((w) => w.category === '工程')
                ? ' · 工程'
                : ''}
            </small>
            <b>{d.work.length ? groups[k].length : '未登记'}</b>
          </span>
          <IconChevronRight />
        </button>
      ))}
    </div>
  )
  const next = (dest: HomeFocus, label: string) => (
    <button className="ph-link" onClick={() => go(dest)}>
      {label}
      <IconChevronRight />
    </button>
  )
  const plan = (
    <Panel title="开发计划" action={tab === '项目概览' && next('未来规划', '全部规划')}>
      {stage ? (
        <>
          <div className="ph-time" aria-label="阶段时间轴">
            {d.plans.map((p, i) => (
              <button
                key={p.name}
                aria-pressed={p === stage}
                aria-current={p.current ? 'step' : undefined}
                onKeyDown={(e) => {
                  if (!['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
                  e.preventDefault()
                  const index =
                    e.key === 'Home'
                      ? 0
                      : e.key === 'End'
                        ? d.plans.length - 1
                        : i + (e.key === 'ArrowLeft' ? -1 : 1)
                  const el = e.currentTarget.parentElement?.children[index]
                  if (el instanceof HTMLButtonElement) {
                    el.focus()
                    el.click()
                  }
                }}
                onClick={() => choose(p.name)}
              >
                <small>{p.date}</small>
                <i />
                <strong>{p.name}</strong>
              </button>
            ))}
          </div>
          <div className="ph-box" aria-live="polite">
            <div className="ph-line">
              <b>{stage.name}</b>
              {stage.current && <span className="ph-label blue">当前阶段</span>}
              <span className="ph-grow" />
              {stage.refs.map(link)}
            </div>
            <div className="ph-line ph-jobs">
              {stage.jobs.map((s, i) => (
                <span key={i}>{s}</span>
              ))}
            </div>
            <p>
              <strong>验收　</strong>
              {stage.acceptance}
            </p>
          </div>
          <div className="ph-head ph-foot">
            <small>{d.info.get('排期说明')}</small>
            {saveDate && (
              <button
                className="ph-link"
                onClick={() => {
                  fail('')
                  setDateBase(raw)
                  show('date')
                }}
              >
                调整日期
              </button>
            )}
          </div>
        </>
      ) : (
        empty
      )}
    </Panel>
  )
  const releases = [...d.releases].reverse()
  const channels = [...new Map(d.releases.map((r) => [r.scope, r])).values()]
  function release(r: Document['releases'][number], i: number) {
    return (
      <div key={i} className="ph-row">
        <span className="ph-grow">
          {r.scope} · {r.version}
          <small>{r.date}</small>
        </span>
        <span
          className={
            'ph-label ' + (r.evidence.length && r.status === 'published' ? 'green' : 'amber')
          }
        >
          {r.evidence.length ? r.summary : '待核实'}
        </span>
        {link(r.ref)}
      </div>
    )
  }
  const versions = (
    <Panel title="版本与上线" action={next('releases', '历史')}>
      <div className="ph-head">
        开发版 <b>{d.meta.dev || '未登记'}</b>
      </div>
      {channels.length ? channels.map(release) : empty}
      <small>{d.info.get('版本说明')}</small>
    </Panel>
  )
  const about = (
    <Panel title="项目资料">
      <dl>
        {[
          ['所属产品', d.info.get('所属产品')],
          ['目标用户', d.info.get('目标用户')],
          ['源码仓库', d.meta.repo],
          ['研发阶段', phaseNames[d.phase]],
          ['资料更新', d.meta.updated],
          ['核实日期', d.meta.reviewed],
          ['统计范围', d.info.get('统计范围')],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v || '未登记'}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  )
  const files = (
    <Panel title="常用资料" action={tab === '项目概览' && next('知识与决策', '全部')}>
      {rows(d.files)}
      {d.shortcuts.length > 0 && (
        <>
          <h3>快捷入口</h3>
          {rows(d.shortcuts)}
        </>
      )}
    </Panel>
  )
  const events = (
    <Panel
      title={tab === '项目概览' ? '最近进展' : '研发记录'}
      action={tab === '项目概览' && next('研发动态', '全部动态')}
    >
      {d.events.length
        ? d.events.slice(0, tab === '项目概览' ? 4 : undefined).map((e, i) => (
            <div className="ph-row" key={i}>
              <small>{e.date}</small>
              <span className="ph-grow">{e.title}</span>
              {link(e.ref)}
            </div>
          ))
        : empty}
    </Panel>
  )
  function tests(id?: string) {
    const list = [...d.tests].reverse().filter((t) => !id || id === t.item)
    return list.length
      ? list.map((t) => (
          <div className="ph-row" key={t.id}>
            <div className="ph-grow">
              <div className="ph-line">
                <small>{t.date}</small>
                {!id && (
                  <button className="ph-link" onClick={() => show(t.item)}>
                    {t.item}
                  </button>
                )}
                <span
                  className={
                    'ph-label ' +
                    (t.result === 'pass' ? 'green' : t.result === 'fail' ? 'red' : 'amber')
                  }
                >
                  {results[t.result]}
                </span>
              </div>
              {t.summary}
            </div>
            {link(t.ref)}
          </div>
        ))
      : empty
  }
  const modules = {
    当前重点: d.info.get('当前重点') && (
      <p>
        <strong className="blue">当前重点　</strong>
        {d.info.get('当前重点')}
      </p>
    ),
    进度统计: stats,
    开发计划: plan,
    精选待办: (
      <Panel title="精选待办" action={next('研发进度', '全部进度')}>
        {pins.length ? pins.map((w) => pick(w)) : '暂无精选待办'}
      </Panel>
    ),
    最近进展: events,
    项目资料: about,
    版本与上线: versions,
    常用资料: files,
  }
  const renderColumn = (keys: (keyof typeof modules)[]) =>
    keys.map((k) => <Fragment key={k}>{modules[k]}</Fragment>)
  const stageLabel = d.meta.reviewed ? phaseNames[d.phase] : '待核实'
  const visible = groups[filter].filter((w) =>
    (w.id + ' ' + w.title + ' ' + (w.next ?? ''))
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  )
  return (
    <div className="ph2">
      <div className="ph-line ph-hero">
        {d.meta.project === 'cclink-studio' ? <img src={logo} alt="" /> : <IconFile />}
        <div className="ph-grow">
          <div className="ph-line">
            <h1>{d.title}</h1>
            <span className="ph-label green">{stageLabel}</span>
          </div>
          <small>{d.summary}</small>
        </div>
        <button className="ph-btn" onClick={source}>
          <IconFile />
          {saveDate ? '编辑原文' : '查看原文'}
        </button>
        {saveDate && (
          <button className="ph-btn blue" onClick={() => show('report')}>
            汇报到 Hub
          </button>
        )}
      </div>
      <HomeTabs layout={layout} active={tab} select={go} />
      {custom && <HomeBlocks blocks={custom} open={open} />}
      {d.warnings.length > 0 && (
        <p role="alert" className="amber">
          {d.warnings.slice(0, 3).join(' · ')}
        </p>
      )}
      {tab === '项目概览' && (
        <div
          className={
            layout.columns.主栏.length && layout.columns.侧栏.length ? 'ph-layout' : 'ph-stack'
          }
        >
          {layout.columns.主栏.length > 0 && (
            <div className="ph-stack">{renderColumn(layout.columns.主栏)}</div>
          )}
          {layout.columns.侧栏.length > 0 && (
            <aside className="ph-stack">{renderColumn(layout.columns.侧栏)}</aside>
          )}
        </div>
      )}
      {tab === '研发进度' && (
        <div className="ph-stack">
          {stats}
          <Panel
            title="工作项"
            action={
              <button className="ph-link" onClick={() => show('rules')}>
                统计口径
              </button>
            }
          >
            <div className="ph-line ph-filters">
              {(Object.keys(filters) as (keyof typeof filters)[]).map((k) => (
                <button
                  className="ph-btn"
                  key={k}
                  aria-pressed={k === filter}
                  onClick={() => {
                    go(k === 'all' || k === 'pending' ? '研发进度' : k)
                    onlyPending(k === 'pending')
                  }}
                >
                  {filters[k]}
                </button>
              ))}
              <input
                type="search"
                aria-label="搜索工作项"
                placeholder="搜索编号或事项"
                value={search}
                onChange={(e) => query(e.target.value)}
              />
            </div>
            {visible.length
              ? visible.map((w) => pick(w, true))
              : d.work.length
                ? '没有匹配的工作项'
                : empty}
          </Panel>
        </div>
      )}
      {tab === '功能清单' && (
        <div className="ph-grid">
          {d.features.length
            ? d.features.map((f, i) => (
                <Panel key={i} title={f.name}>
                  <p>{f.goal}</p>
                  <small>验收　{f.acceptance}</small>
                  {f.items.map((k) => pick(byId.get(k)!))}
                </Panel>
              ))
            : empty}
        </div>
      )}
      {tab === '研发动态' && (
        <div className="ph-stack">
          {focus !== 'releases' && events}
          <Panel title="发布历史">{releases.length ? releases.map(release) : empty}</Panel>
          {focus === 'releases' && events}
        </div>
      )}
      {tab === '技术架构' && (
        <div className="ph-stack">
          <Panel title="架构与技术栈">{rows(d.architecture)}</Panel>
          <Panel title="上下游依赖与契约">
            {d.deps.length
              ? d.deps.map((v, i) => (
                  <div className="ph-row" key={i}>
                    <span className="ph-label">{v.relation}</span>
                    <b>{v.name}</b>
                    <span className="ph-grow">{v.description}</span>
                    {link(v.ref)}
                  </div>
                ))
              : empty}
          </Panel>
        </div>
      )}
      {tab === '质量与风险' && (
        <div className="ph-stack">
          <Panel title="风险事项">{risk.length ? risk.map((w) => pick(w, true)) : empty}</Panel>
          <Panel title="测试记录">{tests()}</Panel>
        </div>
      )}
      {tab === '未来规划' && (
        <div className="ph-stack">
          {plan}
          <Panel title="全部阶段">
            {d.plans.length
              ? d.plans.map((p) => (
                  <button className="ph-row ph-pick" key={p.name} onClick={() => choose(p.name)}>
                    <small>{p.date}</small>
                    <span className="ph-grow">
                      {p.name}
                      <small>{p.jobs.join(' · ')}</small>
                    </span>
                    {p === stage ? '正在查看' : '查看验收'}
                  </button>
                ))
              : empty}
          </Panel>
          <Panel title="待推进的工作">{todo.length ? todo.map((w) => pick(w, true)) : empty}</Panel>
        </div>
      )}
      {tab === '知识与决策' && (
        <div className="ph-layout">
          <div className="ph-stack">
            <Panel title="历史决策">{rows(d.decisions)}</Panel>
            <Panel title="项目约定">{rows(d.rules)}</Panel>
          </div>
          {files}
        </div>
      )}
      <div className="ph-line ph-bottom">
        <small>{origin} · STUDIO_HOME.md</small>
        <button className="ph-link" onClick={() => show('rules')}>
          统计口径
        </button>
        {actions}
      </div>
      {notice && <p role="status">{notice}</p>}
      {item && (
        <Drawer title="工作项详情" close={() => show('')}>
          <div className="ph-line">
            <code>{item.id}</code>
            <span className={'ph-label ' + color(item)}>{homeStates[item.status]}</span>
            {item.risk && <span className="ph-label red">风险</span>}
            {item.priority} · {item.category}
          </div>
          <h2>{item.title}</h2>
          {item.next && (
            <div className="ph-box">
              <small>下一步</small>
              <p>{item.next}</p>
            </div>
          )}
          {d.features
            .filter((f) => f.items.includes(item.id))
            .map((f, i) => (
              <div key={i}>
                <h3>{f.name} · 功能验收</h3>
                <p>{f.acceptance}</p>
              </div>
            ))}
          <details>
            <summary>定位原文 · 第 {item.line} 行</summary>
            <pre style={{ whiteSpace: 'pre-wrap' }}>{raw.split(/\r?\n/)[item.line - 1]}</pre>
          </details>
          <h3>工作依据</h3>
          {link(item.ref)}
          <h3>测试记录</h3>
          {tests(item.id)}
          <button
            className="ph-btn"
            onClick={() => {
              show('')
              source()
            }}
          >
            打开完整原文
          </button>
        </Drawer>
      )}
      {drawer === 'rules' && (
        <Drawer title="统计口径" close={() => show('')}>
          <p>
            {d.info.get('统计范围')} · 共 {d.work.length} 个工作项
          </p>
          <h3>已验证 {done.length}</h3>
          <p>
            工作项标记已验证，最近测试通过且有依据。其中工程验证{' '}
            {done.filter((w) => w.category === '工程').length} 项。外部链接请打开复核。
          </p>
          <h3>待办 {todo.length}</h3>
          <p>所有未验证工作，含已实现待验收 {groups.pending.length} 项。</p>
          <h3>风险 {risk.length}</h3>
          <p>阻塞、未验证的问题或技术债、最新测试失败，按编号去重。风险可与待办重叠。</p>
        </Drawer>
      )}
      {drawer === 'date' && stage && saveDate && (
        <Drawer
          title="调整日期"
          close={() => {
            if (!saving) show('')
          }}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              const date = String(new FormData(e.currentTarget).get('date'))
              busy(true)
              fail('')
              try {
                if (dateBase !== raw) throw Error('首页已更新，关闭后重新选择阶段。')
                await saveDate(stage, date)
                choose(stage.name)
                show('')
                notify('已保存并重新读取计划')
              } catch (e) {
                fail(e instanceof Error ? e.message : '保存失败')
              } finally {
                busy(false)
              }
            }}
          >
            <h3>{stage.name}</h3>
            <label>
              预计完成日　
              <input
                name="date"
                type="date"
                required
                defaultValue={stage.date === '待排期' ? '' : stage.date}
              />
            </label>
            <p>只更新当前阶段日期，保存后按日期重排。</p>
            {error && (
              <p role="alert" className="red">
                {error}
              </p>
            )}
            <button className="ph-btn" disabled={saving}>
              保存改期
            </button>
          </form>
        </Drawer>
      )}
      {drawer === 'report' && (
        <Drawer title="汇报到 Hub" close={() => show('')}>
          <ReportHome key={raw} doc={d} raw={raw} />
        </Drawer>
      )}
    </div>
  )
}
