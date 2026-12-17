import { useEffect, useMemo, useState } from 'react'
import MarkdownIt from 'markdown-it'
import type { HubOverview, HubChange } from '@shared/project-hub'
import {
  IconBranch,
  IconChevronRight,
  IconClipboard,
  IconFile,
  IconFolder,
  IconLink,
  IconNewspaper,
  IconSend,
  IconSparkle,
} from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { visit } from './navigation'
import { Records } from './Records'
import { useHub } from './hub-context'
import type { Member } from './research-model'
import { openChange, dateTime, type BoardCard } from './board-model'

const covers = import.meta.glob<string>('./covers/*.png', {
  eager: true,
  query: '?url',
  import: 'default',
})
export function coverUrl(p: BoardCard) {
  return (
    covers['./covers/' + p.cover + '.png'] ??
    Object.values(covers)[p.index % Object.keys(covers).length]
  )
}
const stages: Record<HubChange['status'], string> = {
  proposed: '提议',
  agreed: '已约定',
  implementing: '实施中',
  verifying: '联调中',
  closed: '已关闭',
  cancelled: '已取消',
}
export function ChangeRow({
  change: c,
  expanded,
}: {
  change: HubChange
  expanded?: boolean
}): React.ReactElement {
  return (
    <details className="hub-change" open={expanded}>
      <summary>
        <span className="hub-line">
          <strong data-open={openChange(c)}>{stages[c.status]}</strong>
          <span>{c.id}</span>
          <span>牵头 · {c.owner}</span>
        </span>
        <span className="hub-goal">{c.goal}</span>
        <small>
          {c.projects.join(' · ')}　｜　{Object.keys(c.evidence).length} / {c.projects.length}{' '}
          方已填报
        </small>
      </summary>
      <div className="hub-report">
        <h4>结果记录</h4>
        <p>{c.result || '尚未记录结论'}</p>
        <h4>验收要求</h4>
        <p>{c.acceptance}</p>
        <h4>各方依据</h4>
        {c.projects.map((id) => (
          <div key={id}>
            <b>{id}</b>
            <p>{c.evidence[id] || '未提供依据'}</p>
          </div>
        ))}
        <h4>契约引用</h4>
        <p>{c.contracts.join('\n') || '未引用契约'}</p>
        <h4>实施顺序</h4>
        <p>{c.order}</p>
        <h4>回退方式</h4>
        <p>{c.rollback}</p>
      </div>
    </details>
  )
}

const tabs = ['项目概览', '提交记录', '研发日记', '测试与变更', '宣发记录', '项目资料'] as const
type Tab = (typeof tabs)[number]
function Timeline({ p, all, more }: { p: BoardCard; all: boolean; more: () => void }) {
  const list = all ? p.commits : p.commits.slice(0, 4)
  return (
    <section className="hub-panel hub-timeline">
      <h2>
        <IconBranch size={22} />
        最近提交
        <span className="hub-grow" />
        {all ? (
          p.repo &&
          p.history?.branch && (
            <button
              onClick={() =>
                void visit(
                  'https://github.com/' +
                    p.repo +
                    '/commits/' +
                    encodeURIComponent(p.history!.branch),
                  p.name,
                )
              }
            >
              在 GitHub 查看更多 ↗
            </button>
          )
        ) : (
          <button onClick={more}>
            查看全部
            <IconChevronRight />
          </button>
        )}
      </h2>
      {p.history?.error && (
        <p className="hub-warning">
          {p.history.error} {p.history.checkedAt ? '上次读取 ' + dateTime(p.history.checkedAt) : ''}
        </p>
      )}
      {!list.length && !p.history?.error && (
        <p>
          {!p.repo
            ? '待登记 GitHub 地址'
            : !p.history
              ? '本机目录未读取远端提交'
              : '该仓库暂无提交'}
        </p>
      )}
      {list.map((c, i) => {
        const [day, time] = dateTime(c.date).split(' ')
        return (
          <div key={c.sha}>
            {(!i || !dateTime(list[i - 1].date).startsWith(day)) && (
              <p>{day.replace('-', ' 年 ').replace('-', ' 月 ')} 日</p>
            )}
            <button
              className="hub-commit"
              title={c.title + ' · 在 GitHub 查看提交'}
              onClick={() =>
                void visit('https://github.com/' + p.repo + '/commit/' + c.sha, c.title)
              }
            >
              <span>
                <strong>{c.summary}</strong>
                {all && c.summary !== c.title && <small>{c.title}</small>}
                <code>{c.sha.slice(0, 7)}</code>
              </span>
              <time>{time}</time>
            </button>
          </div>
        )
      })}
    </section>
  )
}
// Render Markdown without raw HTML, navigation, or requests to embedded media.
const reader = new MarkdownIt({ html: false, linkify: false }).disable([
  'image',
  'link',
  'autolink',
])
export function FilePreview({ path, data }: { path: string; data: HubOverview }) {
  const body = data.documents[path]
  const [plain, toggle] = useState(false)
  const markdown = /\.md$/i.test(path)
  const html = useMemo(() => (markdown && body ? reader.render(body) : ''), [markdown, body])
  const url =
    data.repository && data.revision
      ? 'https://github.com/' +
        data.repository +
        '/blob/' +
        data.revision +
        '/' +
        path.split('/').map(encodeURIComponent).join('/')
      : ''
  return (
    <article className="hub-panel hub-preview">
      <h2>
        <IconFile />
        <span>{path}</span>
        {markdown && body && (
          <button onClick={() => toggle(!plain)}>{plain ? '阅读' : '原文'}</button>
        )}
        {url && <button onClick={() => void visit(url, path)}>GitHub ↗</button>}
      </h2>
      {body === undefined ? (
        <p>{url ? '请在 GitHub 查看完整文件。' : '本地未预览此文件，可在汇总目录中查看。'}</p>
      ) : markdown && !plain ? (
        <div dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre>{body}</pre>
      )}
    </article>
  )
}
export function reserved(label: string) {
  useToastStore.getState().show(label + '入口已预留，暂未开放。', 'info')
}
export function HubDetails({
  p,
  data,
  archived,
  move,
}: {
  p: Member
  data: HubOverview
  archived: boolean
  move: () => void
}) {
  const [tab, setTab] = useState<Tab>('项目概览')
  const [confirm, ask] = useState(false)
  const [path, open] = useState('')
  const [filter, search] = useState('')
  const [full, expand] = useState(false)
  const content = p.content
  const { setFile, go: openPage, research } = useHub()
  const { changes, files, logs, posts, latest, progress, done, todo } = content
  function go(next: Tab, file = '') {
    setTab(next)
    ask(false)
    open(file)
    search('')
  }
  const groups = [
    { title: '最新进展', items: progress },
    { title: '已完成', items: done },
    { title: '待办', items: todo },
  ]
  const overview = tab === '项目概览'
  const paths =
    tab === '研发日记'
      ? logs
      : files.map((path) => ({ path, title: path.split('/').pop(), day: '' }))
  const visible = paths.filter((f) =>
    (f.path + ' ' + f.title).toLowerCase().includes(filter.toLowerCase()),
  )
  const selected = path || visible[0]?.path
  const reading = tab === '项目资料' || tab === '研发日记' ? (selected ?? '') : ''
  useEffect(() => {
    setFile(reading)
    return () => setFile('')
  }, [reading, setFile])
  return (
    <>
      <div className="hub-hero hub-flex">
        <img alt="" src={coverUrl(p)} />
        <div className="hub-grow">
          <h1>
            {p.name} <small>{p.stage}</small>
          </h1>
          <p title={p.scope}>{p.scope}</p>
          {p.release && (
            <small>
              GitHub Release · {p.release.tag} · {dateTime(p.release.date)}
              {p.history?.error ? ' · 缓存' : ''}
            </small>
          )}
          <div className="hub-flex">
            {p.repo ? (
              <button
                title={'https://github.com/' + p.repo}
                onClick={() => void visit('https://github.com/' + p.repo, p.name)}
              >
                <IconLink />
                {p.repo}
              </button>
            ) : (
              'GitHub 地址待登记'
            )}
            {p.unconfirmed && <small>日记关联 · 待登记</small>}
            {p.history?.branch && (
              <>
                <IconBranch />
                {p.history.branch}
              </>
            )}
          </div>
        </div>
        <div className="hub-flex hub-actions">
          <button className="hub-primary" onClick={() => reserved('生成稿件')}>
            <IconSparkle size={21} />
            生成稿件
          </button>
          <button className="hub-btn" onClick={() => reserved('发稿')}>
            <IconSend size={21} />
            发稿
          </button>
        </div>
      </div>
      <nav className="hub-flex" aria-label="项目详情">
        {tabs.map((name) => (
          <button key={name} aria-pressed={tab === name} onClick={() => go(name)}>
            {name}
          </button>
        ))}
        <div className="hub-grow" />
        {confirm ? (
          <>
            <small>仅影响本机</small>
            <button onClick={move}>{archived ? '确认恢复' : '确认归档'}</button>
            <button onClick={() => ask(false)}>取消</button>
          </>
        ) : (
          <button onClick={() => ask(true)}>
            <IconFolder />
            {archived ? '恢复项目' : '归档项目'}
          </button>
        )}
      </nav>
      {overview || tab === '提交记录' ? (
        <div className={overview ? 'hub-overview' : ''}>
          <Timeline p={p} all={!overview} more={() => go('提交记录')} />
          {overview && (
            <div className="hub-side">
              {p.status && (
                <section>
                  <h2>项目档案 · {p.status.updated}</h2>
                  <p>{p.status.summary}</p>
                  {p.status.commit && (
                    <p>
                      档案提交 · {p.status.commit.date} · {p.status.commit.sha.slice(0, 7)}　
                      {p.status.commit.subject}
                    </p>
                  )}
                  <Records status={p.status} section="work" />
                  <Records status={p.status} section="dependencies" />
                </section>
              )}
              {research?.groups
                .filter((g) => g.members.includes(p))
                .map((g) => (
                  <button key={g.id} onClick={() => openPage('product:' + g.id)}>
                    {g.status ? '所属产品' : '资料归组'} · {g.name} ›
                  </button>
                ))}
              <section className="hub-panel">
                <h2>
                  <IconClipboard size={22} />
                  {p.status ? '历史记录' : '项目进展'}
                  {latest && <small className="hub-day">{latest.day} 日记</small>}
                  <span className="hub-grow" />
                  <button aria-expanded={full} onClick={() => expand(!full)}>
                    {full ? '收起' : '查看依据'}
                    <IconChevronRight />
                  </button>
                </h2>
                {groups
                  .filter((g) => full || g.items.length)
                  .map((g) => (
                    <div className="hub-progress" data-group={g.title} key={g.title}>
                      <span>{g.title}</span>
                      <div>
                        {g.items.length ? (
                          g.items
                            .slice(0, full ? undefined : g.title === '最新进展' ? 2 : 1)
                            .map((text, i) => (
                              <p key={i} title={text} className={full ? '' : 'hub-truncate'}>
                                {text}
                              </p>
                            ))
                        ) : (
                          <p>暂无明确记录</p>
                        )}
                      </div>
                    </div>
                  ))}
                {!full && !groups.some((g) => g.items.length) && (
                  <p>
                    暂无明确的进度记录。
                    {changes.length > 0 && (
                      <button onClick={() => go('项目资料')}>
                        查看 {changes.length} 条关联变更 ↗
                      </button>
                    )}
                  </p>
                )}
                {full && (
                  <div className="hub-links">
                    <p>根据最新日记和本项目牵头的变更整理。待办按文档记录，需核对后续进展。</p>
                    {latest && (
                      <button onClick={() => go('研发日记', latest.path)}>
                        日记 · {latest.day} ↗
                      </button>
                    )}
                    {changes.length > 0 && (
                      <button onClick={() => go('项目资料')}>跨仓变更 · {changes.length} ↗</button>
                    )}
                  </div>
                )}
              </section>
              <section className="hub-panel">
                <h2>
                  <IconNewspaper size={22} />
                  研发日记
                  <span className="hub-grow" />
                  <button aria-label="全部研发日记" onClick={() => go('研发日记')}>
                    <IconChevronRight />
                  </button>
                </h2>
                {!logs.length && <p>暂无关联日记</p>}
                {logs.slice(0, 2).map((l, i) => (
                  <button key={l.path} className="hub-diary" onClick={() => go('研发日记', l.path)}>
                    <img alt="" src={i ? covers['./covers/journal.png'] : coverUrl(p)} />
                    <strong>{l.title}</strong>
                    <time>{l.day}</time>
                  </button>
                ))}
              </section>
            </div>
          )}
        </div>
      ) : tab === '测试与变更' ? (
        <section>
          {p.status ? (
            <>
              <Records status={p.status} section="tests" />
              <Records status={p.status} section="decisions" />
            </>
          ) : (
            <p>
              尚未登记独立测试记录。
              {latest && (
                <button onClick={() => go('研发日记', latest.path)}>查阅日记 · {latest.day}</button>
              )}
            </p>
          )}
          <h2>跨项目变更 · {changes.length}</h2>
          {changes.map((c) => (
            <ChangeRow key={c.id} change={c} />
          ))}
        </section>
      ) : tab === '宣发记录' ? (
        <section className="hub-panel">
          <h2>宣发记录 · {posts.length}</h2>
          {!posts.length && <p>没有按原稿路径关联到本项目的宣发记录。</p>}
          {posts.map((post, i) => (
            <div className="hub-post" key={i}>
              <div>
                <strong>{post.article}</strong>
                {data.files.includes(post.path) ? (
                  <button onClick={() => go('项目资料', post.path)}>{post.path}</button>
                ) : (
                  <small>原稿未收录在汇总仓库 · {post.path}</small>
                )}
              </div>
              <span>{post.platform}</span>
              <span>{post.result}</span>
              <time>{post.time}</time>
              {post.link && (
                <button onClick={() => void visit(post.link!, post.article)}>查看 ↗</button>
              )}
            </div>
          ))}
        </section>
      ) : (
        <>
          {tab === '项目资料' && !path && (
            <section className="hub-panel hub-materials">
              <h2>项目介绍</h2>
              <p>{p.scope}</p>
              <h2>跨仓变更 · {changes.length}</h2>
              {changes.map((c) => (
                <ChangeRow key={c.id} change={c} />
              ))}
              {!changes.length && <p>暂无关联变更</p>}
            </section>
          )}
          <div className="hub-docs">
            <div className="hub-panel">
              <input
                aria-label="搜索资料"
                type="search"
                placeholder={'搜索' + tab}
                value={filter}
                onChange={(e) => {
                  search(e.target.value)
                  open('')
                }}
              />
              {tab === '项目资料' && path && (
                <button onClick={() => open('')}>← 项目介绍与变更</button>
              )}
              {!visible.length && <p>{filter ? '无匹配结果' : '暂无关联资料'}</p>}
              {visible.map((l) => (
                <button
                  key={l.path}
                  title={l.path}
                  aria-pressed={l.path === selected}
                  onClick={() => open(l.path)}
                >
                  {l.title}
                  <small>{l.day || l.path}</small>
                </button>
              ))}
            </div>
            {selected && <FilePreview key={selected} data={data} path={selected} />}
          </div>
        </>
      )}
    </>
  )
}
