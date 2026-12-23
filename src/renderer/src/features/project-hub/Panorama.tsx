import { useEffect, useState, useRef, type ReactNode } from 'react'
import {
  journalStates,
  journalBrief as brief,
  type JournalNode,
  type JournalDay,
} from '@shared/hub-journal'
import { useHub } from './hub-context'
import { emptyNode } from './use-panorama'
import { JournalSources, JournalChanges, stamp } from './JournalChanges'
import { visit } from './navigation'

function Inline({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|`[^`\n]+`)/g)
        .map((part, i) => {
          const link = part.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/)
          return link ? (
            <button
              className="pj-link"
              key={i}
              onClick={(e) => {
                e.stopPropagation()
                void visit(link[2], link[1])
              }}
            >
              {link[1]}
            </button>
          ) : part.startsWith('**') && part.endsWith('**') ? (
            <b key={i}>{part.slice(2, -2)}</b>
          ) : part.startsWith('`') && part.endsWith('`') ? (
            <code key={i}>{part.slice(1, -1)}</code>
          ) : (
            part
          )
        })}
    </>
  )
}
type Field = 'progress' | 'plan'
function Editable({
  node,
  field,
  save,
  disabled,
}: {
  node: JournalNode
  field: Field
  save: (n: JournalNode) => Promise<boolean>
  disabled: boolean
}) {
  const [draft, edit] = useState<string>()
  const { panorama } = useHub()
  const original = useRef(node)
  const pending = useRef(false)
  const value = node[field]
  const label = field === 'plan' ? '计划' : node.parent ? '进展记录' : '总体判断'
  function start() {
    if (!disabled) {
      original.current = node
      edit(value)
    }
  }
  async function finish() {
    if (draft === undefined || pending.current) return
    if (draft === original.current[field]) {
      edit(undefined)
      return
    }
    pending.current = true
    if (node[field] !== original.current[field]) {
      panorama.setMessage('这一段已更新，未覆盖新内容。请复制编辑文字，按 Esc 查看当前内容。')
      pending.current = false
      return
    }
    if (await save({ ...node, [field]: draft })) edit(undefined)
    pending.current = false
  }
  if (draft !== undefined)
    return (
      <textarea
        aria-label={node.title + ' ' + label}
        autoFocus
        rows={Math.min(16, Math.max(3, draft.split('\n').length + 1))}
        maxLength={32000}
        value={draft}
        onChange={(e) => edit(e.target.value)}
        onBlur={() => void finish()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            e.preventDefault()
            edit(undefined)
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            void finish()
          }
        }}
      />
    )
  return (
    <div
      className="pj-cell"
      tabIndex={disabled ? undefined : 0}
      role={disabled ? undefined : 'button'}
      aria-label={node.title + ' ' + label}
      title={disabled ? undefined : '点击编辑 · Enter 保存 · Shift+Enter 换行 · Esc 取消'}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) start()
      }}
      onClick={start}
    >
      {value ? <Inline text={value} /> : <small>{disabled ? '—' : '＋ ' + label}</small>}
    </div>
  )
}

function Editor({
  initial,
  day,
  close,
  save,
  readonly,
}: {
  initial: JournalNode
  day: JournalDay
  close: () => void
  save: (n: JournalNode) => Promise<boolean>
  readonly: boolean
}) {
  const { panorama: p, go, research: r } = useHub()
  const [node, set] = useState(initial)
  const [instruction, write] = useState('')
  const [suggestion, propose] = useState('')
  const existing = day.nodes.some((n) => n.id === node.id)
  const groups = day.nodes.filter((n) => !n.parent)
  const isRow = !!node.parent
  const related = r?.projects.filter((m) => node.links.includes(m.id)) ?? []
  return (
    <div
      className="pj-sheet"
      role="dialog"
      aria-label="事项详情"
      onKeyDown={(e) => {
        if (e.key === 'Escape') close()
      }}
    >
      <header>
        <b>
          {existing ? '编辑' : '新增'}
          {isRow ? '事项' : '分组'}
        </b>
        <button onClick={close}>关闭</button>
      </header>
      <fieldset disabled={readonly || p.saving}>
        <input
          autoFocus
          aria-label="名称"
          placeholder={isRow ? '事项名称' : '产品、业务或研究方向'}
          maxLength={240}
          value={node.title}
          onChange={(e) => set({ ...node, title: e.target.value })}
        />
        <div className="pj-tools">
          {isRow && (
            <select
              aria-label="所属分组"
              value={node.parent!}
              onChange={(e) => set({ ...node, parent: e.target.value })}
            >
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
          )}
          <select
            aria-label="状态"
            value={node.status}
            onChange={(e) => set({ ...node, status: e.target.value as JournalNode['status'] })}
          >
            {journalStates.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <label>
            <input
              type="checkbox"
              checked={node.pinned}
              onChange={(e) => set({ ...node, pinned: e.target.checked })}
            />
            置顶
          </label>
          <label>
            顺序{' '}
            <input
              aria-label="顺序"
              type="number"
              value={node.rank}
              onChange={(e) => set({ ...node, rank: Number(e.target.value) })}
            />
          </label>
        </div>
        <label>
          {isRow ? '进展记录' : '总体判断'}
          <textarea
            rows={5}
            maxLength={32000}
            value={node.progress}
            onChange={(e) => set({ ...node, progress: e.target.value })}
          />
        </label>
        {isRow && (
          <>
            <label>
              计划
              <textarea
                aria-label="下一步计划"
                rows={4}
                maxLength={32000}
                value={node.plan}
                onChange={(e) => set({ ...node, plan: e.target.value })}
              />
            </label>
            <details>
              <summary>关联项目 · {node.links.length}</summary>
              {day.reports.map((m) => (
                <label key={m.id}>
                  <input
                    type="checkbox"
                    checked={node.links.includes(m.id)}
                    onChange={(e) =>
                      set({
                        ...node,
                        links: e.target.checked
                          ? [...node.links, m.id]
                          : node.links.filter((x) => x !== m.id),
                      })
                    }
                  />
                  {m.name}
                </label>
              ))}
            </details>
            {existing && !readonly && (
              <details>
                <summary>用自然语言调整计划</summary>
                <p>
                  仅将已保存的事项名称、计划和本次要求发送给当前 Agent 模型。确认保存后才会生效。
                </p>
                <textarea
                  rows={2}
                  value={instruction}
                  onChange={(e) => {
                    write(e.target.value)
                    propose('')
                  }}
                  placeholder="例如把试装推迟到周五，先核对尺寸"
                />
                <button
                  disabled={
                    !instruction.trim() ||
                    initial.plan !== node.plan ||
                    initial.title !== node.title
                  }
                  onClick={async () => {
                    const v = await p.change({
                      kind: 'suggest',
                      date: day.date,
                      revision: day.revision,
                      id: node.id,
                      instruction,
                    })
                    propose(v?.suggestion ?? '')
                  }}
                >
                  生成修改建议
                </button>
                {suggestion && (
                  <>
                    <p>{suggestion}</p>
                    <button
                      onClick={() => {
                        set({ ...node, plan: suggestion })
                        propose('')
                      }}
                    >
                      采用到计划
                    </button>
                  </>
                )}
              </details>
            )}
          </>
        )}
        {!readonly && (
          <button
            className="pj-primary"
            disabled={!node.title.trim()}
            onClick={async () => {
              if (await save(node)) close()
            }}
          >
            保存
          </button>
        )}
      </fieldset>
      {p.message && <p role="alert">{p.message}</p>}
      {!readonly &&
        related.map((m) => (
          <div key={m.id}>
            <button onClick={() => go('project:' + m.id)}>{m.name} · 工程详情 ›</button>
            {m.tasks.slice(0, 6).map((t) => (
              <p key={t.id}>
                {t.priority} · {t.title}
              </p>
            ))}
          </div>
        ))}
    </div>
  )
}
function order(a: JournalNode, b: JournalNode) {
  return Number(b.pinned) - Number(a.pinned) || a.rank - b.rank
}

export function Panorama() {
  const { panorama: p } = useHub()
  const v = p.view
  return (
    <div className="pj" aria-label="研发全景">
      {p.message && (
        <div role="alert">
          {p.message}{' '}
          <button onClick={() => void p.select(p.selected || undefined)}>重新读取</button>
        </div>
      )}
      {!v ? !p.message && <p>正在读取全景…</p> : <JournalBody key={v.today + '/' + p.selected} />}
    </div>
  )
}
function JournalBody() {
  const { panorama: p } = useHub()
  const v = p.view!
  const day = v.day
  const editable = !!day && day.date === v.today
  const [panel, show] = useState<'doc' | 'changes' | 'sources'>('doc')
  const [focus, choose] = useState('')
  const [editor, open] = useState<JournalNode>()
  const [query, search] = useState('')
  const [mode, display] = useState('完整')
  const [filter, filterBy] = useState('全部状态')
  const [group, limit] = useState('')
  const [collapsed, fold] = useState(
    () => new Set(day?.nodes.filter((n) => !n.parent && n.status === '暂缓').map((n) => n.id)),
  )
  const [target, jumpTo] = useState('')
  const today = p.dashboard === 'today'
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    show('doc')
    open(undefined)
  }, [today])
  useEffect(() => {
    const scroller = root.current?.closest('.hub-view')
    if (scroller) scroller.scrollTop = 0
  }, [panel, today])
  useEffect(() => {
    if (!target || today) return
    const row = document.getElementById('pj-' + target)
    if (row) {
      row.scrollIntoView({ block: 'center' })
      row.focus({ preventScroll: true })
      jumpTo('')
    }
  }, [target, today, day])
  function jump(id: string) {
    const parent = day?.nodes.find((n) => n.id === id)?.parent
    fold((old) => {
      const next = new Set(old)
      next.delete(parent || id)
      return next
    })
    search('')
    limit('')
    filterBy('全部状态')
    display('完整')
    if (today) p.switchDashboard('panorama')
    show('doc')
    jumpTo(id)
  }
  function evidence(id: string) {
    choose(id)
    show('sources')
  }
  async function save(node: JournalNode) {
    if (!day || !editable || p.saving) return false
    if (
      editor &&
      day.nodes.some(
        (n) => n.id === editor.id && n !== editor && JSON.stringify(n) !== JSON.stringify(editor),
      )
    ) {
      p.setMessage('该事项已更新，请关闭详情重新核对')
      return false
    }
    return !!(await p.change({ kind: 'edit', node, date: day.date, revision: day.revision }))
  }
  const nodes = day?.nodes ?? []
  const sections = nodes.filter((n) => !n.parent).sort(order)
  const rows = nodes.filter((n) => n.parent).sort(order)
  const previous = v.dates.filter((d) => d < p.selected).at(-1)
  const next = v.dates.find((d) => d > p.selected)
  const urgent = (n: JournalNode) => ['等我', '阻塞'].includes(n.status)
  const add = (parent: string | null) =>
    open(
      emptyNode(
        '',
        parent,
        Math.max(0, ...nodes.filter((n) => n.parent === parent).map((n) => n.rank)) + 1,
      ),
    )
  const active = day?.sources.filter((s) => s.status === '有更新' || s.status === '部分记录') ?? []
  const match = (n: JournalNode) =>
    [
      n.title,
      n.progress,
      n.plan,
      ...n.links.map((id) => day?.reports.find((m) => m.id === id)?.name ?? ''),
    ]
      .join('\n')
      .toLowerCase()
      .includes(query.toLowerCase())
  const queue = (name: string, list: JournalNode[]): ReactNode =>
    list.length > 0 && (
      <section key={name}>
        <h3>
          {name} · {list.length}
        </h3>
        {list.map((n) => (
          <button className="pj-queue" key={n.id} onClick={() => jump(n.id)}>
            <b>
              {sections.find((g) => g.id === n.parent)?.title} / {n.title}
            </b>
            <span>{n.plan || n.progress || '查看事项'}</span>
          </button>
        ))}
      </section>
    )
  return (
    <div ref={root}>
      <div className="pj-bar pj-tools">
        <button disabled={!previous} onClick={() => void p.select(previous)}>
          ‹ {previous?.slice(5) ?? '更早'}
        </button>
        <b>
          {p.selected}{' '}
          {new Date(p.selected + 'T12:00:00').toLocaleDateString('zh-CN', { weekday: 'short' })}
        </b>
        <button disabled={!next} onClick={() => void p.select(next)}>
          {next?.slice(5) ?? '更晚'} ›
        </button>
        {p.selected !== v.today && <button onClick={() => void p.select()}>回到今天</button>}
        <span className="hub-grow" />
        {day && (
          <>
            {panel !== 'doc' && <button onClick={() => show('doc')}>返回正文</button>}
            <button
              aria-pressed={panel === 'changes'}
              onClick={() => show(panel === 'changes' ? 'doc' : 'changes')}
            >
              查看变化{day.history.length ? ' · ' + day.history.length : ''}
            </button>
            <button
              aria-pressed={panel === 'sources'}
              onClick={() =>
                panel === 'sources'
                  ? show('doc')
                  : evidence(day.sources[0]?.projects[0] ?? day.reports[0]?.id ?? '')
              }
            >
              更新依据{day.sources.some((s) => s.status === '读取失败') ? ' · 异常' : ''}
            </button>
            {panel === 'sources' && editable && v.policy.repos.length > 0 && (
              <button disabled={p.collecting} onClick={() => void p.collect(v, true)}>
                重新读取提交
              </button>
            )}
            <small>
              {!editable
                ? '历史只读'
                : p.saving
                  ? '处理中…'
                  : p.collecting
                    ? '正在读取提交…'
                    : '已保存 ' + stamp(day.saved)}
            </small>
          </>
        )}
      </div>
      {!day ? (
        <p>这一天没有记录。请从左侧日历选择有标记的日期。</p>
      ) : panel === 'changes' ? (
        <JournalChanges day={day} view={v} jump={jump} evidence={evidence} />
      ) : panel === 'sources' ? (
        <JournalSources key={focus} day={day} view={v} jump={jump} focus={focus} />
      ) : today ? (
        <div className="pj-today">
          <h2>今日工作</h2>
          {['等我', '阻塞', 'Agent 在做', '推进中'].map((name) =>
            queue(
              name,
              rows.filter(
                (n) =>
                  n.status === name &&
                  (n.status !== '推进中' || n.plan.trim()) &&
                  (!sections.some((s) => s.id === n.parent && s.status === '暂缓') || urgent(n)),
              ),
            ),
          )}
          <h3>本次新增提交 · {active.length} 个仓库</h3>
          {!active.length && (
            <button
              onClick={() => evidence(day.sources[0]?.projects[0] ?? day.reports[0]?.id ?? '')}
            >
              {v.policy.repos.length ? '查看读取情况' : '选择每日读取的仓库'} ›
            </button>
          )}
          {active.map((s) => (
            <button key={s.repo} onClick={() => evidence(s.projects[0])}>
              {s.repo} · {brief(s) || s.detail}
            </button>
          ))}
          <button onClick={() => p.switchDashboard('panorama')}>打开研发全景 ›</button>
        </div>
      ) : (
        <>
          <div className="pj-tools pj-filter">
            <input
              type="search"
              aria-label="搜索全景"
              placeholder="搜索事项、进展或计划…"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {['完整', '只看计划', '只看进展'].map((x) => (
              <button key={x} aria-pressed={mode === x} onClick={() => display(x)}>
                {x}
              </button>
            ))}
            <select aria-label="按分组筛选" value={group} onChange={(e) => limit(e.target.value)}>
              <option value="">全部分组</option>
              {sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
            <select
              aria-label="按状态筛选"
              value={filter}
              onChange={(e) => filterBy(e.target.value)}
            >
              {['全部状态', '等我或阻塞', '置顶', ...journalStates].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
            <span className="hub-grow" />
            <button
              onClick={() => fold(collapsed.size ? new Set() : new Set(sections.map((n) => n.id)))}
            >
              {collapsed.size ? '展开全部' : '折叠全部'}
            </button>
            {editable && (
              <>
                <button onClick={() => add(null)}>＋ 分组</button>
                <button
                  className="pj-primary"
                  onClick={() => add(group || sections[0]?.id || null)}
                >
                  ＋ {sections.length ? '新增事项' : '添加首个分组'}
                </button>
              </>
            )}
          </div>
          {sections
            .filter((s) => !group || s.id === group)
            .map((s) => {
              const list = rows.filter(
                (n) =>
                  n.parent === s.id &&
                  (!query || match(s) || match(n)) &&
                  (filter === '全部状态' ||
                    filter === n.status ||
                    (filter === '置顶' && n.pinned) ||
                    (filter === '等我或阻塞' && urgent(n))),
              )
              if (
                !list.length &&
                ((query && !match(s)) || (filter !== '全部状态' && filter !== s.status))
              )
                return null
              const closed = collapsed.has(s.id) && !query && filter === '全部状态'
              return (
                <section key={s.id} id={'pj-' + s.id} tabIndex={-1}>
                  <header>
                    <button
                      aria-expanded={!closed}
                      onClick={() =>
                        fold((old) => {
                          const next = new Set(old)
                          if (closed) next.delete(s.id)
                          else next.add(s.id)
                          return next
                        })
                      }
                    >
                      {closed ? '›' : '⌄'} {s.pinned ? '★ ' : ''}
                      <strong>{s.title}</strong>{' '}
                      <small>
                        {list.length} 项{s.status !== '推进中' ? ' · ' + s.status : ''}
                      </small>
                    </button>
                    {editable && (
                      <>
                        <button className="pj-secondary" onClick={() => open(s)}>
                          设置
                        </button>
                        <span className="hub-grow" />
                        <button className="pj-secondary" onClick={() => add(s.id)}>
                          ＋ 新增
                        </button>
                      </>
                    )}
                  </header>
                  {!closed && (
                    <>
                      <Editable node={s} field="progress" save={save} disabled={!editable} />
                      <div className={'pj-table ' + (mode === '完整' ? '' : 'pj-two')}>
                        <div className="pj-row pj-heading">
                          <div>事项</div>
                          {mode !== '只看计划' && <div>进展记录</div>}
                          {mode !== '只看进展' && <div>计划</div>}
                        </div>
                        {list.map((n) => (
                          <div className="pj-row" key={n.id} id={'pj-' + n.id} tabIndex={-1}>
                            <div>
                              <button className="pj-name" onClick={() => open(n)}>
                                {n.pinned ? '★ ' : ''}
                                {n.title}
                              </button>
                              {n.status !== '推进中' && (
                                <small className="pj-badge" data-urgent={urgent(n)}>
                                  {n.status}
                                </small>
                              )}
                              {n.links.length > 0 && (
                                <button
                                  className="pj-secondary"
                                  onClick={() => evidence(n.links[0])}
                                >
                                  依据
                                </button>
                              )}
                            </div>
                            {mode !== '只看计划' && (
                              <div>
                                <Editable
                                  node={n}
                                  field="progress"
                                  save={save}
                                  disabled={!editable}
                                />
                              </div>
                            )}
                            {mode !== '只看进展' && (
                              <div>
                                <Editable node={n} field="plan" save={save} disabled={!editable} />
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </section>
              )
            })}
          {!sections.length && (
            <p>先添加一个产品、业务或研究方向，再记录进展和计划。无需绑定仓库。</p>
          )}
        </>
      )}
      {editor && day && (
        <Editor
          key={editor.id}
          readonly={!editable}
          initial={editor}
          day={day}
          save={save}
          close={() => open(undefined)}
        />
      )}
    </div>
  )
}
