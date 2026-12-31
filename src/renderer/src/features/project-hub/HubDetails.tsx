import { ProjectHome } from '../project-home/ProjectHome'
import { useMemo, useState, useLayoutEffect, useRef, useEffect } from 'react'
import { useAgentStore, useWorkspaceStore, useUIStore } from '../../stores'
import { selectedProjectConversation } from '../agent-conversations/project-conversations'
import { useToastStore } from '../../components/common/Toast'
import MarkdownIt from 'markdown-it'
import type { HubOverview, HubChange } from '@shared/project-hub'
import {
  IconFile,
  IconFolder,
  IconClipboard,
  IconLink,
  IconNewspaper,
} from '../../components/common/Icons'
import { ensureHubConversation } from './HubAgent'
import { linkedDocument } from './hub-files'
import { visit } from './navigation'
import { Evidence, Records } from './Records'
import {
  useHub,
  type ProjectFocus,
  projectTabs as tabs,
  type ProjectTab as Tab,
} from './hub-context'
import {
  deliveryLabels,
  safeEvidence,
  reviewLabel,
  testLabels,
  type Member,
  stages as workStages,
} from './research-model'
import { ProjectIcon, RepoLink, Totals } from './ProjectCards'
import { changeDay, sectionText, type Entry } from './project-facts'
import { openChange, dateTime } from './board-model'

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
  const { research } = useHub()
  // Evidence in a change may be prose. Only link verified Hub paths or pinned references.
  function reference(value: string) {
    const data = research?.data
    if (data && ((!value.includes(':') && data.files.includes(value)) || safeEvidence(data, value)))
      return <Evidence paths={[value]} />
    return <p>{value}</p>
  }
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
            {reference(c.evidence[id] || '未提供依据')}
          </div>
        ))}
        <h4>契约引用</h4>
        {c.contracts.length ? (
          c.contracts.map((path) => <div key={path}>{reference(path)}</div>)
        ) : (
          <p>未引用契约</p>
        )}
        <h4>实施顺序</h4>
        <p>{c.order}</p>
        <h4>回退方式</h4>
        <p>{c.rollback}</p>
      </div>
    </details>
  )
}

// Only known relative links become controls. No href, raw HTML or media loads.
const reader = new MarkdownIt({ html: false, linkify: false }).disable(['image', 'autolink'])
reader.renderer.rules.link_open = (tokens, i, _, env: { path: string; files: string[] }) => {
  const path = linkedDocument(env.path, tokens[i].attrGet('href') ?? '', env.files)
  return path
    ? '<button type="button" data-hub-file="' + reader.utils.escapeHtml(path) + '">'
    : '<button type="button" disabled>'
}
reader.renderer.rules.link_close = () => '</button>'
function HubImage({ path, readAt }: { path: string; readAt: number }) {
  const [image, setImage] = useState<string | null>()
  useEffect(() => {
    let alive = true
    void window.cclinkStudio.workspaceState
      .hubImage({ path, readAt })
      .catch(() => null)
      .then((src) => {
        if (alive) setImage(src)
      })
    return () => {
      alive = false
    }
  }, [path, readAt])
  if (image === undefined) return <p>正在读取图片…</p>
  return image ? (
    <img alt={path} src={image} style={{ maxWidth: '100%' }} />
  ) : (
    <p>图片未载入。仅在线快照或本机目录支持预览 1 MB 以内的 PNG、JPEG 和 WebP。</p>
  )
}
export function FilePreview({ path, data }: { path: string; data: HubOverview }) {
  const { target, locate, references, setReferences, setPreview, source, openFile } = useHub()
  const active = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const conversation = useAgentStore((s) =>
    source ? selectedProjectConversation(s, active, source)?.id : undefined,
  )
  const pinned = conversation ? (references[conversation] ?? []) : []
  const body = data.documents[path]
  const [plain, toggle] = useState(Boolean(target?.query))
  const markdown = /\.md$/i.test(path)
  const html = useMemo(
    () => (markdown && body ? reader.render(body, { path, files: data.files }) : ''),
    [markdown, body, path, data.files],
  )
  const json = /\.json$/i.test(path)
  const formatted = useMemo(() => {
    if (!json || !body) return body
    try {
      return JSON.stringify(JSON.parse(body), null, 2)
    } catch {
      return body
    }
  }, [json, body])
  const view = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = view.current
    if (!el || !target || target.path !== path) return
    const section = target.section
    if (section && !plain) {
      const h = Array.from(el.querySelectorAll('h2')).find((n) => n.textContent?.trim() === section)
      h?.setAttribute('data-current-section', '')
      h?.scrollIntoView({ block: 'start' })
      return () => h?.removeAttribute('data-current-section')
    }
    const q = target.query?.toLowerCase()
    if (!q) return
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = (node.textContent ?? '').toLowerCase().indexOf(q)
      if (index < 0 || index + q.length > (node.textContent?.length ?? 0)) continue
      const range = document.createRange()
      range.setStart(node, index)
      range.setEnd(node, index + q.length)
      const mark = document.createElement('mark')
      range.surroundContents(mark)
      mark.scrollIntoView({ block: 'center' })
      return () => {
        mark.replaceWith(...mark.childNodes)
      }
    }
  }, [target, path, plain, body])
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      useToastStore.getState().show('已复制', 'info')
    } catch {
      useToastStore.getState().show('复制失败，请手动选择路径', 'error')
    }
  }
  function cite() {
    useUIStore.getState().showAgentChat()
    const id = ensureHubConversation(data)
    if (!id) return
    const files = references[id] ?? []
    if (!files.includes(path)) {
      if (files.length >= 4) {
        useToastStore.getState().show('每个会话最多固定 4 份资料，请先移除其他引用', 'info')
        return
      }
      setReferences((prev) => ({ ...prev, [id]: [...files, path] }))
    }
    setPreview(true)
  }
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
      </h2>
      <div className="hub-flex hub-file-actions">
        {(markdown || json) && body && (
          <>
            <button aria-pressed={!plain} onClick={() => toggle(false)}>
              {markdown ? '预览' : '格式化'}
            </button>
            <button aria-pressed={plain} onClick={() => toggle(true)}>
              原文
            </button>
          </>
        )}
        <span className="hub-grow" />
        <button title="在仓库中定位" aria-label="在仓库中定位" onClick={() => locate(path)}>
          <IconFolder />
        </button>
        <button title="复制相对路径" aria-label="复制相对路径" onClick={() => void copy(path)}>
          <IconClipboard />
        </button>
        {url && (
          <>
            <button
              title="复制 GitHub 链接"
              aria-label="复制 GitHub 链接"
              onClick={() => void copy(url)}
            >
              <IconLink />
            </button>
            <button onClick={() => void visit(url, path)}>GitHub ↗</button>
          </>
        )}
        {!!body?.trim() && active.kind !== 'remote' && (
          <button onClick={cite} title="固定到当前研发会话，发送时附带文字摘录">
            {pinned.includes(path) ? '已引用' : '引用到 AI'}
          </button>
        )}
      </div>
      <div ref={view}>
        {/\.(png|jpe?g|webp)$/i.test(path) ? (
          <HubImage key={path + data.readAt} path={path} readAt={data.readAt} />
        ) : body === undefined ? (
          <p>
            文件未预载或超出预览限制。
            {url ? '可在 GitHub 查看同一快照的原文。' : '可在汇总目录中查看。'}
          </p>
        ) : !body.trim() ? (
          <p>空文件</p>
        ) : markdown && !plain ? (
          <div
            className="hub-markdown"
            onClick={(e) => {
              const link = (e.target as Element).closest<HTMLButtonElement>('button[data-hub-file]')
                ?.dataset.hubFile
              if (link) openFile({ path: link })
            }}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <pre>{plain ? body : formatted}</pre>
        )}
      </div>
    </article>
  )
}
export function Marketing() {
  const { research, go } = useHub()
  const repo = research?.marketing
  const path = 'publishing/README.md'
  return (
    <>
      <h2>
        <IconNewspaper />
        市场宣发
      </h2>
      {repo ? (
        <>
          <p>稿件、专用素材和发布记录由独立宣发仓维护。需要相应的 GitHub 访问权限。</p>
          <button
            className="hub-btn"
            onClick={() => void visit('https://github.com/' + repo, '市场宣发')}
          >
            打开宣发仓 · {repo} ↗
          </button>
        </>
      ) : (
        <p>当前快照没有可用的宣发仓入口。</p>
      )}
      {research?.data.files.includes(path) && (
        <button className="hub-doc-link" onClick={() => go('file:' + path)}>
          查看 Hub 宣发说明 ›
        </button>
      )}
    </>
  )
}
function Posts({ p, data }: { p: Member; data: HubOverview }) {
  const { go } = useHub()
  const { posts } = p.content
  return (
    <details>
      <summary>历史宣发记录 · {posts.length || '未登记'}</summary>
      {!posts.length && <p>Hub 未收录相关历史记录，最新发布情况请查阅宣发仓。</p>}
      {posts.map((post, i) => (
        <div className="hub-post" key={i}>
          <div>
            <strong>{post.article}</strong>
            {data.files.includes(post.path) ? (
              <button onClick={() => go('file:' + post.path)}>{post.path}</button>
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
    </details>
  )
}

const tabFor = (focus: ProjectFocus): Tab =>
  focus === 'daily' || focus === 'releases'
    ? '研发动态'
    : focus === 'risk'
      ? '质量与风险'
      : focus === 'done' || focus === 'todo'
        ? '研发进度'
        : focus
function Rows({ rows, empty = '未登记' }: { rows: Entry[]; empty?: string }) {
  const { go } = useHub()
  return (
    <>
      {rows.map(({ title, note, source, status, evidence, change, priority, kind }, i) => (
        <div className="hub-source-row" key={i}>
          <div className="hub-grow">
            {status && (
              <small className="hub-work-label">
                {priority} · {kind} · {workStages[status]}
              </small>
            )}
            {title}
            {change && <button onClick={() => go('change:' + change)}>{change} ›</button>}
            {note && (
              <p>
                <small>{note}</small>
              </p>
            )}
            {!!evidence?.length && (
              <details>
                <summary>查看依据</summary>
                <Evidence paths={evidence} />
              </details>
            )}
          </div>
          {source && !evidence?.length && (
            <button title={source} onClick={() => go('file:' + source)}>
              依据 ›
            </button>
          )}
        </div>
      ))}
      {!rows.length && (
        <p>
          <small>{empty}</small>
        </p>
      )}
    </>
  )
}
function Docs({ paths }: { paths: string[] }) {
  const { go } = useHub()
  return (
    <>
      {paths.map((path) => (
        <button className="hub-doc-link" key={path} onClick={() => go('file:' + path)}>
          <IconFile />
          {path}
        </button>
      ))}
      {!paths.length && <p>暂无关联资料。</p>}
    </>
  )
}
function Materials({ p }: { p: Member }) {
  const [q, search] = useState('')
  const paths = p.content.files.filter((f) => f.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <>
      <h2>项目资料</h2>
      <input
        type="search"
        placeholder="搜索项目资料"
        aria-label="搜索资料"
        value={q}
        onChange={(e) => search(e.target.value)}
      />
      <Docs paths={paths} />
    </>
  )
}
function Activity({ p, initial }: { p: Member; initial: string }) {
  const { go } = useHub()
  const [kind, pick] = useState(initial)
  const [q, search] = useState('')
  const profilePath = 'projects/' + p.id + '/status.json'
  const commits = p.commits.map((c) => ({
    kind: '提交',
    title: c.summary,
    day: c.date.length === 10 ? c.date : dateTime(c.date).slice(0, 10),
    note: c.sha.slice(0, 8),
    path: p.history?.commits.some((h) => h.sha === c.sha) ? '' : profilePath,
  }))
  const other = [
    ...p.reports.map((d) => ({
      ...d,
      kind: '日报',
      note: d.path.startsWith('journals/') ? '研发日记' : '研发日报',
    })),
    ...[...(p.status?.tests ?? [])].reverse().map((t) => ({
      kind: '测试',
      day: t.date,
      title:
        (p.tasks.find((w) => w.id === t.item)?.title ?? t.item) +
        ' · ' +
        (t.result ? testLabels[t.result] : '依据不可用，待核实'),
      note: t.scope + ' · ' + t.summary,
      path: profilePath,
      evidence: t.evidence,
    })),
    ...p.releases.map((d) => ({
      kind: '版本',
      day: d.date,
      title: d.version + ' · ' + d.scope + ' · ' + deliveryLabels[d.status],
      note: d.summary,
      path: profilePath,
      evidence: d.evidence,
    })),
    ...p.content.changes.map((c) => ({
      kind: '变更',
      day: changeDay(c.id),
      title: c.goal,
      note: c.id + ' · ' + (c.owner === p.id ? '牵头' : '参与') + ' · ' + stages[c.status],
      path: 'changes/' + c.id + '.json',
    })),
  ].sort((a, b) => b.day.localeCompare(a.day))
  // Interleave other events without reordering Git history by author date.
  let index = 0
  const timeline: ((typeof commits)[number] & { evidence?: string[] })[] = []
  for (const c of commits) {
    while (index < other.length && other[index].day > c.day) timeline.push(other[index++])
    timeline.push(c)
  }
  const entries = timeline
    .concat(other.slice(index))
    .filter(
      (e) =>
        (kind === '全部' || e.kind === kind) &&
        (e.title + e.path + e.note + e.day).toLowerCase().includes(q.trim().toLowerCase()),
    )
  return (
    <>
      <div className="hub-filters">
        {['全部', '提交', '日报', '测试', '版本', '变更'].map((k) => (
          <button key={k} aria-pressed={kind === k} onClick={() => pick(k)}>
            {k}
          </button>
        ))}
        <span className="hub-grow" />
        <input
          aria-label="搜索研发动态"
          type="search"
          value={q}
          onChange={(e) => search(e.target.value)}
          placeholder="搜索动态"
        />
      </div>
      {entries.map((e, i) => (
        <div key={i} className="hub-source-row">
          <time>{e.day}</time>
          <small>{e.kind}</small>
          <div className="hub-grow">
            {e.title}　<small>{e.note}</small>
            {e.evidence && <Evidence paths={e.evidence} />}
          </div>
          {e.path && (
            <button title={e.path} onClick={() => go('file:' + e.path)}>
              原文 ›
            </button>
          )}
        </div>
      ))}
      {!entries.length && <p>汇总仓库中暂无匹配的{kind === '全部' ? '研发动态' : kind}记录。</p>}
    </>
  )
}
function Section({ body, name }: { body: string; name: string }) {
  const text = sectionText(body, name)
    .replace(/^\s*\[[^\]\n]+\]\([^)]+\)(?:\s*·\s*\[[^\]\n]+\]\([^)]+\))*\s*$/gm, '\n')
    .replace(/\[([^\]\n]+)\]\([^)]+\)/g, '$1')
    .trim()
  return text ? (
    <>
      <h2>{name}</h2>
      <p>{text}</p>
    </>
  ) : null
}
function Features({ p }: { p: Member }) {
  const { research, go } = useHub()
  const rows =
    research?.groups.flatMap((g) =>
      g.status.features
        .filter((f) => f.projects.includes(p.id))
        .map((f) => {
          const test = g.tests.get(f.id)
          return {
            name: g.name,
            rollout: f.rollout,
            implementation: p.tasks
              .filter((w) => w.feature === g.id + '/' + f.id)
              .map((w) => w.title + ' · ' + workStages[w.status]),
            title: f.title,
            status: workStages[f.status],
            next: f.next,
            latest: test,
            evidence: f.evidence,
            need: g.status.needs.find((n) => n.id === f.need)?.title,
            path: 'products/' + g.id + '/status.json',
            acceptance: f.acceptance,
          }
        }),
    ) ?? []
  return (
    <>
      <div className="hub-feature">
        <b>功能</b>
        <b>研发状态</b>
        <b>最近测试</b>
        <b>上线范围</b>
      </div>
      {rows.map((x, i) => (
        <button
          key={i}
          className="hub-feature"
          title={x.acceptance ?? x.path}
          onClick={() => go('file:' + x.path)}
        >
          <span>
            {x.title}
            <small>{x.name}</small>
          </span>
          <span data-label="研发状态">
            {x.status}
            {x.implementation.map((v, k) => (
              <small key={k}>{v}</small>
            ))}
          </span>
          <span data-label="最近测试">
            {x.latest ? (
              <>
                {x.latest.result ? testLabels[x.latest.result] : '待核实'}
                <small>{x.latest.date}</small>
              </>
            ) : (
              '未登记'
            )}
          </span>
          <span data-label="上线范围">
            {x.rollout ? (
              <>
                {deliveryLabels[x.rollout.status]}
                <small>
                  {x.rollout.version} · {x.rollout.scope} · {x.rollout.date}
                </small>
              </>
            ) : (
              '待核实'
            )}
          </span>
        </button>
      ))}
      {!rows.length && <p>未登记参与的产品功能</p>}
      {rows.map((x, i) => (
        <details key={i}>
          <summary>
            {x.name} · {x.title} · 验收与依据
          </summary>
          <p>需求 · {x.need}</p>
          <p>验收 · {x.acceptance}</p>
          {x.next && <p>下一步 · {x.next}</p>}
          <Evidence paths={x.evidence} />
          {x.latest && (
            <>
              <p>
                最近测试 · {x.latest.date} · {x.latest.scope} · {x.latest.summary}
              </p>
              <Evidence paths={x.latest.evidence} />
            </>
          )}
          {x.rollout && (
            <>
              <p>上线依据 · {x.rollout.scope}</p>
              <Evidence paths={x.rollout.evidence} />
            </>
          )}
        </details>
      ))}
      <Section body={p.readme} name="功能清单" />
      <Section body={p.readme} name="上线记录" />
      <small>功能验收和上线范围分别取证。</small>
    </>
  )
}
export function HubDetails({
  p,
  data,
  personalHidden,
  move,
}: {
  p: Member
  data: HubOverview
  personalHidden: boolean
  move: () => void
}) {
  const { focus, setFocus, go, research, browse, load } = useHub()
  const tab = tabFor(focus)
  const [confirm, ask] = useState(false)
  const { changes, files } = p.content
  const groups = research?.groups.filter((g) => g.members.includes(p)) ?? []
  const upstream = new Set(
    p.status?.dependencies.filter((d) => d.status === 'confirmed').map((d) => d.project),
  )
  const providers = research?.projects.filter((x) => !x.archived && upstream.has(x.id)) ?? []
  const downstream =
    research?.projects.filter(
      (x) =>
        !x.archived &&
        x.status?.dependencies.some((d) => d.project === p.id && d.status === 'confirmed'),
    ) ?? []
  const select = (name: Tab, next: ProjectFocus = name) => {
    setFocus(next)
    ask(false)
  }
  const totals = <Totals p={p} active={focus} select={(key) => select(tabFor(key), key)} />
  if (p.source) {
    const path = p.source
    const controls = (
      <>
        <button onClick={() => browse(p.id)}>
          <IconFolder />
          浏览文件
        </button>
        <RepoLink p={p} />
        {p.archived ? (
          <small>Hub 已归档</small>
        ) : confirm ? (
          <>
            <small>仅影响本机</small>
            <button onClick={move}>{personalHidden ? '确认恢复' : '确认隐藏'}</button>
            <button onClick={() => ask(false)}>取消</button>
          </>
        ) : (
          <button onClick={() => ask(true)}>{personalHidden ? '恢复显示' : '本机隐藏'}</button>
        )}
      </>
    )
    if (!p.home)
      return (
        <>
          <p role="alert">首页读取失败 · {p.homeError}</p>
          {controls}
          <button onClick={() => go('file:' + path)}>查看原文</button>
        </>
      )
    return (
      <>
        <ProjectHome
          key={JSON.stringify([p.id, focus, data.readAt])}
          doc={p.home}
          readOnlySource="Hub 快照只读"
          refresh={() => load('refresh')}
          ruleText={data.documents[path.replace(/STUDIO_HOME\.md$/, 'STUDIO_HOME.rules.md')]}
          raw={data.documents[path]}
          initial={focus}
          actions={controls}
          origin={
            'Hub · ' +
            (p.receipt?.reportedAt ? new Date(p.receipt.reportedAt).toLocaleString() : '未附回执') +
            (data.offline ? ' · 离线快照' : '')
          }
          source={() => go('file:' + path)}
          open={(target) => {
            if (/^https:\/\//i.test(target)) {
              void visit(target, p.name)
              return
            }
            const rev = p.receipt?.revision
            if (rev && p.repo && p.receipt?.evidence.includes(target)) {
              void visit(
                'https://github.com/' +
                  p.repo +
                  '/blob/' +
                  rev +
                  '/' +
                  target.split('/').map(encodeURIComponent).join('/'),
                target,
              )
            } else
              useToastStore
                .getState()
                .show('未绑定可用的源码版本，请在源项目打开 ' + target, 'info')
          }}
        />
        <details className="hub-more" open={focus === 'daily' || undefined}>
          <summary>Hub · 研发日报、跨仓变更与关联资料</summary>
          <Activity p={p} initial="日报" />
          {changes.map((c) => (
            <ChangeRow key={c.id} change={c} />
          ))}
          <Docs paths={files} />
          <Marketing />
          <Posts p={p} data={data} />
        </details>
      </>
    )
  }
  const sources = [
    ...new Set(
      [
        'projects/registry.json',
        'projects/' + p.id + '/status.json',
        'projects/' + p.id + '/README.md',
        p.reports[0]?.path,
        ...p.own.slice(0, 2).map((c) => 'changes/' + c.id + '.json'),
      ].filter((f) => data.files.includes(f)),
    ),
  ]
  return (
    <>
      <div className="hub-hero hub-flex">
        <ProjectIcon p={p} />
        <h1>{p.name}</h1>
        <span className="hub-stage" data-status={p.stage}>
          {p.status?.reviewed ? p.stage : '待核实'}
        </span>
        <span className="hub-grow" />
        <button onClick={() => browse(p.id)}>
          <IconFolder />
          浏览文件
        </button>
        <RepoLink p={p} />
        {p.archived ? (
          <small>Hub 已归档</small>
        ) : confirm ? (
          <>
            <small>仅影响本机</small>
            <button onClick={move}>{personalHidden ? '确认恢复' : '确认隐藏'}</button>
            <button onClick={() => ask(false)}>取消</button>
          </>
        ) : (
          <button onClick={() => ask(true)}>{personalHidden ? '恢复显示' : '本机隐藏'}</button>
        )}
      </div>
      <small>
        {[
          p.repo ?? p.id,
          '开发版 ' + (p.version || '未登记'),
          '资料更新 ' + (p.updated || '未登记'),
          reviewLabel(p.status?.reviewed),
        ].join(' · ')}
      </small>
      {p.profileError && <p className="hub-warning">项目档案读取失败，请在数据来源中查看原因。</p>}
      <nav className="hub-detail-tabs" aria-label="项目详情">
        {tabs.map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => select(t)}>
            {t}
          </button>
        ))}
      </nav>
      {tab === '项目概览' && (
        <>
          <p>{p.scope}</p>
          {totals}
          <div className="hub-profile">
            <div className="hub-progress">
              <span>所属产品</span>
              <div>
                {groups.length
                  ? groups.map((g) => (
                      <button
                        key={g.id}
                        aria-label={'所属产品 · ' + g.name}
                        onClick={() => go('product:' + g.id)}
                      >
                        {g.name} ›
                      </button>
                    ))
                  : '未登记'}
              </div>
            </div>
            <div className="hub-progress">
              <span>目标用户</span>
              {p.audience || '未登记'}
            </div>
            <div className="hub-progress">
              <span>开发版本</span>
              {p.version || '未登记'}
            </div>
            <div className="hub-progress">
              <span>研发阶段</span>
              {p.status?.reviewed ? p.stage : '待项目核实'}
            </div>
          </div>
          <h2>
            各渠道上线状态
            <span className="hub-grow" />
            <button onClick={() => select('研发动态', 'releases')}>发布历史 ›</button>
          </h2>
          {p.channels.map((x) => (
            <div className="hub-record" key={x.scope}>
              <b>
                {x.scope} · {deliveryLabels[x.status]} · {x.version}
              </b>
              <time>{x.date}</time>
              <p>{x.summary}</p>
              <Evidence paths={x.evidence} />
            </div>
          ))}
          {p.pendingChannels.map((scope) => (
            <p key={scope}>{scope} · 最新发布依据不可用，待核实</p>
          ))}
          {!p.channels.length && !p.pendingChannels.length && <p>发布版本未登记</p>}
          <Section
            body={p.readme.replace(/^(?:当前版本|目标用户)[:：].*$/gm, '')}
            name="项目介绍"
          />
          <h2>
            最近进展
            <span className="hub-grow" />
            <button onClick={() => select('研发动态')}>全部动态 ›</button>
          </h2>
          <Rows rows={p.recent.slice(0, 3)} />
          <h2>
            下一步
            <span className="hub-grow" />
            <button onClick={() => select('研发进度')}>全部进度 ›</button>
          </h2>
          <p>{p.next || (p.tasks.length ? '暂无待办' : '未登记')}</p>
          {p.risk[0] && (
            <button className="hub-warning" onClick={() => select('质量与风险', 'risk')}>
              风险 · {p.risk[0].title} ›
            </button>
          )}
          <h2>资料来源</h2>
          <Docs paths={sources} />
          <Marketing />
          <Posts p={p} data={data} />
        </>
      )}
      {tab === '研发进度' && (
        <>
          {totals}
          {focus !== 'todo' && (
            <>
              <h2>已验证</h2>
              <Rows rows={p.done} empty={p.tasks.length ? '暂无已验证事项' : '未登记'} />
            </>
          )}
          {focus !== 'done' && (
            <>
              <h2>
                待办
                {p.awaitingAcceptance > 0 && (
                  <small>含 {p.awaitingAcceptance} 项已实现待验收</small>
                )}
              </h2>
              <Rows rows={p.todo} empty={p.tasks.length ? '暂无待办' : '未登记'} />
            </>
          )}
          {focus === 'done' || focus === 'todo' ? (
            <button className="hub-doc-link" onClick={() => select('研发进度')}>
              查看全部研发进度
            </button>
          ) : (
            <>
              <h2>跨仓变更 · {changes.length}</h2>
              <small>变更按编号单列，不计入工作项统计。</small>
              {changes.map((c) => (
                <ChangeRow key={c.id} change={c} />
              ))}
            </>
          )}
        </>
      )}
      {tab === '功能清单' && <Features p={p} />}
      {tab === '研发动态' && (
        <Activity
          key={focus}
          p={p}
          initial={focus === 'daily' ? '日报' : focus === 'releases' ? '版本' : '全部'}
        />
      )}
      {tab === '技术架构' && (
        <>
          <Section body={p.readme} name="技术架构" />
          <Section body={p.readme} name="技术栈" />
          <h2>上下游依赖</h2>
          {providers.length || downstream.length ? (
            <div className="hub-flow">
              <div>
                {downstream.map((x) => (
                  <button key={x.id} onClick={() => go('project:' + x.id)}>
                    {x.name} →
                  </button>
                ))}
              </div>
              <b>{p.name}</b>
              <div>
                {providers.map((d) => (
                  <button key={d.id} onClick={() => go('project:' + d.id)}>
                    → {d.name}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <p>未登记与在研项目的已确认依赖。</p>
          )}
          {p.status && <Records section="dependencies" status={p.status} />}
          <h2>架构资料</h2>
          <Docs paths={files.filter((f) => /架构|architecture|技术栈|拓扑/i.test(f))} />
          <h2>接口契约</h2>
          <Docs paths={files.filter((f) => f.startsWith('contracts/'))} />
        </>
      )}
      {tab === '质量与风险' && (
        <>
          {totals}
          <h2>风险事项</h2>
          <Rows rows={p.risk} empty={p.tasks.length ? '暂无已登记风险' : '未登记'} />
          {p.status ? <Records status={p.status} section="tests" /> : <h2>测试结果</h2>}
          <Section body={p.readme} name="测试结果" />
          <Docs paths={p.reports.slice(0, 3).map((d) => d.path)} />
          <Section body={p.readme} name="技术债务" />
          <h2>跨仓验收记录</h2>
          {changes.map((c) => (
            <ChangeRow key={c.id} change={c} />
          ))}
        </>
      )}
      {tab === '未来规划' && (
        <>
          <h2>用户需求</h2>
          {groups.flatMap((g) =>
            g.status.needs.map((n) => (
              <p key={g.id + '/' + n.id}>
                {g.name} · {n.status === 'confirmed' ? '已确认' : '待确认'} · {n.title}　
                <small>{n.source}</small>
              </p>
            )),
          )}
          {!groups.some((g) => g.status.needs.length) && <p>未登记产品需求。</p>}
          <h2>下一步</h2>
          <Rows rows={p.todo} empty={p.tasks.length ? '暂无待办' : '未登记'} />
          {!!p.status?.questions.length && <h2>资料待确认</h2>}
          {p.status?.questions.map((q, i) => (
            <p key={i}>待确认 · {q}</p>
          ))}
          <h2>产品路线图</h2>
          <Docs paths={groups.map((g) => g.readme).filter((f) => data.files.includes(f))} />
          <Section body={p.readme} name="研发路线图" />
          <h2>下一版本计划</h2>
          <p>{sectionText(p.readme, '下一版本计划') || '待确认'}</p>
        </>
      )}
      {tab === '知识与决策' && (
        <>
          {p.status ? <Records status={p.status} section="decisions" /> : <h2>历史决策</h2>}
          <Section body={p.readme} name="历史决策" />
          <h2>研究与经验</h2>
          <Docs
            paths={[
              ...new Set([
                ...files.filter((f) => f.startsWith('knowledge/')),
                ...p.reports.map((d) => d.path),
              ]),
            ]}
          />
          <Materials p={p} />
        </>
      )}
    </>
  )
}
