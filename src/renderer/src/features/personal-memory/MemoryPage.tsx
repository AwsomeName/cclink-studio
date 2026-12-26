import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  address,
  memoryAgents,
  remaining,
  type MemoryView,
  type Draft,
  type Folder,
  type Note,
  type Target,
  type MemoryRequest,
} from '@shared/personal-memory'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { openPersonalSpace, useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { openDiarySync } from '../workspace-open/open-diary-sync'
import { useMemoryLink, scope } from './MemoryProposal'
import { DeploymentPanel, type Run } from './DeploymentPanel'
import './memory.css'

const names = { github: 'GitHub', cloudflare: 'Cloudflare' }
const labels = {
  codex: 'Codex',
  'claude-code': '内置 Claude',
  'claude-local': '本机 Claude',
  opencode: 'OpenCode',
  agy: '本机 agy',
}
const targets = ['github', 'cloudflare'] as const
const date = (n: number) => new Date(n).toLocaleString()
function Modal({
  close,
  children,
  error,
}: {
  close: () => void
  children: ReactNode
  error: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog className="pm pm-modal" ref={ref} onCancel={close}>
      <button className="pm-close" onClick={close}>
        关闭
      </button>
      {children}
      {error && <p role="alert">{error}</p>}
    </dialog>
  )
}
function status(data: MemoryView, target: Target, note?: Note) {
  const state = data[target]
  const last = state.copies.find((c) => c.id === note?.id)
  const { send, remove } = remaining(data, target)
  const deleting = note ? remove.includes(note.id) : remove.length > 0
  const waiting = note ? send.some((e) => e.id === note.id) : send.length > 0
  const selected = data.folders.some((f) => f[target] && (!note || note.folder === f.id))
  const configured = target === 'github' ? data.repository : data.deploy?.step === 5
  const text = deleting
    ? target === 'github'
      ? '待移除'
      : '待撤回'
    : waiting
      ? '待同步'
      : !configured
        ? '未配置'
        : !selected
          ? '未选择'
          : note
            ? '已同步'
            : '已核实 ' + state.copies.length + ' 条'
  return (
    <span className={deleting || waiting ? 'warn' : selected && configured ? 'good' : ''}>
      {text}
      {(deleting || waiting) && state.error ? ' · 失败' : ''}
      {last ? ' · v' + last.version + ' · ' + date(last.at) : ''}
    </span>
  )
}
function destination(data: MemoryView, t: Target) {
  if (t !== 'github') return address(data.deploy)
  const active =
    data.github.copies.length > 0 ||
    data.github.pending.length > 0 ||
    data.folders.some((f) => f.github)
  return active ? (data.github.destination ?? data.repository) : data.repository
}
function TargetRow({
  data,
  target,
  note,
  manage,
  run,
}: {
  data: MemoryView
  target: Target
  note?: Note
  manage?: () => void
  run: Run
}) {
  const state = data[target],
    diff = remaining(data, target)
  return (
    <section>
      <div className="pm-row">
        <strong>{names[target]}</strong>
        {status(data, target, note)}
        <span className="spacer" />
        {(diff.send.length > 0 || diff.remove.length > 0) && (
          <button
            disabled={data.running.includes(target)}
            onClick={() => void run({ op: 'sync', target })}
          >
            {data.running.includes(target) ? '同步中' : state.error ? '重试' : '立即同步'}
          </button>
        )}
        {manage && <button onClick={manage}>管理</button>}
      </div>
      <small>
        {destination(data, target) || '未配置'}
        {target === 'github' && destination(data, target) ? ' · 私有仓库 / ' + data.branch : ''}
      </small>
      {state.error && <p role="alert">{state.error}</p>}
      {!!diff.remove.length && (
        <p className="warn">
          {diff.remove.length} 条待移除。旧副本可能仍可见。
          {target === 'github' ? '历史提交仍会保留。' : ''}
        </p>
      )}
    </section>
  )
}
function FolderEdit({
  data,
  folder,
  run,
  close,
}: {
  data: MemoryView
  folder: Folder
  run: Run
  close: () => void
}) {
  const [f, set] = useState(folder)
  const [remove, del] = useState(false)
  const [revision] = useState(data.revision)
  const original = data.folders.find((v) => v.id === folder.id)
  const entries = data.entries.filter((e) => e.folder === folder.id)
  const first = folder.id === data.folders[0].id
  const dest = remove ? data.folders[0] : f
  const save = async () => {
    const input: MemoryRequest = remove
      ? { op: 'removeFolder', id: f.id, revision }
      : {
          op: 'folder',
          folder: f,
          revision,
          github: data.repository,
          cloudflare: address(data.deploy) || undefined,
        }
    if (await run(input)) close()
  }
  return (
    <>
      <h3>{remove ? '删除文件夹' : original ? '文件夹设置' : '新建文件夹'}</h3>
      {remove ? (
        <p>保留以下条目，移入「未分类」。全局注入将关闭。</p>
      ) : (
        <>
          <input
            aria-label="文件夹名称"
            maxLength={80}
            disabled={first}
            value={f.name}
            onChange={(e) => set({ ...f, name: e.target.value })}
            placeholder="文件夹名称"
          />
          <label>
            <input
              type="checkbox"
              checked={f.search}
              onChange={(e) => set({ ...f, search: e.target.checked })}
            />
            允许 Agent 搜索
          </label>
          {targets.map((t) => (
            <label key={t}>
              <input
                type="checkbox"
                checked={f[t]}
                disabled={!f[t] && !(t === 'github' ? data.repository : data.deploy?.step === 5)}
                onChange={(e) => set({ ...f, [t]: e.target.checked })}
              />
              同步到 {names[t]} ·{' '}
              {t === 'github'
                ? (data.repository ?? '请先配置仓库')
                : data.deploy?.step === 5
                  ? address(data.deploy)
                  : '请先部署'}
            </label>
          ))}
        </>
      )}
      <p>当前及后续条目 · {scope(dest)}</p>
      {original?.search && !dest.search && <p>关闭后不自动恢复旧注入。</p>}
      {(original?.github || dest.github) && (
        <p>GitHub 仓库读者可见。取消将移除当前副本，历史提交仍保留。</p>
      )}
      {(original?.cloudflare || dest.cloudflare) && (
        <p>Cloudflare 仅本人可读。取消后将撤回，联网核实前旧副本仍可能可见。</p>
      )}
      <details open>
        <summary>影响 {entries.length} 条记忆</summary>
        {entries.map((e) => (
          <details key={e.id}>
            <summary>
              {e.title} · v{e.version}
            </summary>
            <pre>{e.text}</pre>
          </details>
        ))}
      </details>
      <div className="pm-row">
        <button className="primary" disabled={!f.name.trim()} onClick={() => void save()}>
          {remove ? '确认移入并删除' : '确认保存范围'}
        </button>
        {!first && original && !remove && <button onClick={() => del(true)}>删除文件夹</button>}
      </div>
    </>
  )
}
function Editor({
  data,
  note,
  folder,
  file,
  text,
  run,
  close,
}: {
  data: MemoryView
  note?: Note
  folder: Folder
  file?: string
  text?: string
  run: Run
  close: (saved?: boolean) => void
}) {
  const [draft, set] = useState<Draft>({
    title: note?.title ?? file?.replace(/\.(md|txt)$/i, '') ?? '',
    text: note?.text ?? text ?? '',
    folder: note?.folder ?? folder.id,
    enabled: note?.enabled ?? true,
    inject: note?.inject ?? false,
    workspace: note?.workspace ?? null,
    agent: note?.agent ?? null,
  })
  const [revision] = useState(data.revision)
  const dest = data.folders.find((f) => f.id === draft.folder)
  const [remove, del] = useState(false)
  const save = async () => {
    if (
      await run(
        remove && note
          ? { op: 'remove', revision, id: note.id }
          : { op: 'save', revision, id: note?.id, file, draft },
      )
    )
      close(true)
  }
  return (
    <>
      <h3>{remove ? '删除记忆' : file ? '导入预览' : note ? '编辑记忆' : '新建记忆'}</h3>
      {remove ? (
        <p>
          删除「{note?.title}」的本机正文，并撤回已同步副本。Git 历史和已发出的对话仍可能保留内容。
        </p>
      ) : (
        <>
          <input
            aria-label="标题"
            placeholder="标题"
            value={draft.title}
            maxLength={80}
            onChange={(e) => set({ ...draft, title: e.target.value })}
          />
          <textarea
            aria-label="正文"
            placeholder="写下想记住的内容，勿保存凭证、权限或进度"
            rows={8}
            value={draft.text}
            maxLength={32000}
            onChange={(e) => set({ ...draft, text: e.target.value })}
          />
          <label>
            所属文件夹
            <select
              value={draft.folder}
              onChange={(e) => set({ ...draft, folder: e.target.value, inject: false })}
            >
              {data.folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <p>{dest && scope(dest)}</p>
          {note && note.folder !== draft.folder && (
            <p>原范围 · {scope(folder)}。移出将撤回不再同步的副本，Git 历史可能仍保留内容。</p>
          )}
          <div className="pm-row">
            <label>
              项目
              <select
                value={draft.workspace ?? ''}
                onChange={(e) => set({ ...draft, workspace: e.target.value || null })}
              >
                <option value="">全部本地项目</option>
                {data.workspaces.map((w) => (
                  <option key={w.path} value={w.id}>
                    {w.path}
                  </option>
                ))}
                {draft.workspace && !data.workspaces.some((w) => w.id === draft.workspace) && (
                  <option value={draft.workspace}>原项目不可用</option>
                )}
              </select>
            </label>
            <label>
              Agent
              <select
                value={draft.agent ?? ''}
                onChange={(e) =>
                  set({ ...draft, agent: (e.target.value as Draft['agent']) || null })
                }
              >
                <option value="">全部本地 Agent</option>
                {memoryAgents.map((a) => (
                  <option key={a} value={a}>
                    {labels[a]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) => set({ ...draft, enabled: e.target.checked, inject: false })}
            />
            启用 Agent 使用
          </label>
          <label>
            <input
              type="checkbox"
              disabled={!draft.enabled || !dest?.search}
              checked={draft.inject}
              onChange={(e) => set({ ...draft, inject: e.target.checked })}
            />
            全局注入 · 每轮在授权范围内按预算带入
          </label>
        </>
      )}
      <div className="pm-row">
        <button
          className="primary"
          onClick={() => void save()}
          disabled={!draft.title.trim() || !draft.text.trim()}
        >
          {remove ? '确认删除' : '确认保存'}
        </button>
        {note && !remove && <button onClick={() => del(true)}>删除</button>}
      </div>
    </>
  )
}

function GithubRepoForm({
  data,
  run,
  personalRoot,
  close,
}: {
  data: MemoryView
  run: Run
  personalRoot?: string
  close: () => void
}) {
  const [repoInput, setRepoInput] = useState(data.githubRepository ?? data.repository ?? '')
  useEffect(() => {
    setRepoInput(data.githubRepository ?? data.repository ?? '')
  }, [data.githubRepository, data.repository])
  const saveRepo = (repository: string | null) =>
    void run({ op: 'githubRepo', revision: data.revision, repository })
  return (
    <div className="pm-github-repo">
      <p>
        独立绑定任意 GitHub 私有仓库（无需初始化「我的空间」），单向备份至本机专用分支{' '}
        <code>{data.branch}</code>。仓库读者可见，移除后历史仍可能保留。
      </p>
      <div className="pm-row">
        <input
          aria-label="GitHub 私有仓库"
          placeholder="owner/repo 或 https://github.com/owner/repo"
          value={repoInput}
          onChange={(e) => setRepoInput(e.target.value)}
        />
        <button
          className="primary"
          disabled={!repoInput.trim()}
          onClick={() => saveRepo(repoInput.trim())}
        >
          保存仓库
        </button>
      </div>
      <div className="pm-row">
        {data.personalRepository && data.githubRepository && (
          <button onClick={() => saveRepo(null)}>
            沿用我的空间仓库（{data.personalRepository}）
          </button>
        )}
        {data.githubRepository && !data.personalRepository && (
          <button onClick={() => saveRepo(null)}>清除独立仓库</button>
        )}
        <button
          onClick={() => {
            close()
            useAppPageStore.getState().openSettings('connections:github')
          }}
        >
          配置 GitHub 连接
        </button>
        {personalRoot && (
          <button
            onClick={() => {
              close()
              useAppPageStore.getState().showWorkbench({ restoreWorkspace: false })
              void openPersonalSpace().then((ref) => {
                if (ref) openDiarySync(ref)
              })
            }}
          >
            打开我的空间同步设置
          </button>
        )}
      </div>
    </div>
  )
}

export interface MemoryPageShell {
  sidebarVisible: boolean
  sidebarWidth: number
  resizeHandle?: ReactNode
  onClose?: () => void
}

type Panel =
  | { type: 'folder'; folder: Folder }
  | { type: 'editor'; note?: Note; text?: string; file?: string }
  | { type: 'sync'; target: Target }
export function MemoryPage({ shell }: { shell?: MemoryPageShell }) {
  const [data, display] = useState<MemoryView>()
  const [error, notify] = useState('')
  const [folder, select] = useState('')
  const [query, find] = useState('')
  const [filter, toggle] = useState('全部')
  const [panel, open] = useState<Panel>()
  const [id, pick] = useState('')
  const link = useMemoryLink((s) => s.id)
  const focusNoteId = useAppPageStore((s) => s.memoryFocusNoteId)
  const personalSpace = useFixedSpacesStore((s) => s.spaces?.personal)
  const activeWorkspaceRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const workspaceSettingsName = useWorkspaceStore((s) => s.settingsSnapshot?.settings.name)
  const returnLabel =
    activeWorkspaceRef.kind === 'local'
      ? `← 返回 ${workspaceSettingsName || activeWorkspaceRef.path.split('/').filter(Boolean).at(-1) || '工作台'}`
      : activeWorkspaceRef.kind === 'remote'
        ? `← 返回 ${activeWorkspaceRef.label || activeWorkspaceRef.path.split('/').filter(Boolean).at(-1) || '工作台'}`
        : '返回工作台'
  const file = useRef<HTMLInputElement>(null)
  const epoch = useRef(0)
  const run: Run = async (input) => {
    const seq = ++epoch.current
    try {
      const result = await window.cclinkStudio.personalApp.memory(input)
      if ('error' in result) {
        notify(result.error)
        return false
      }
      if ('view' in result && seq === epoch.current) {
        display(result.view)
        const pendingIds = new Set(
          targets.flatMap((t) => {
            const diff = remaining(result.view, t)
            return [...diff.remove, ...diff.send.map((e) => e.id)]
          }),
        )
        useMemoryLink.setState({ pendingCount: pendingIds.size })
      }
      if (input.op !== 'list') notify('')
      return true
    } catch {
      notify('记忆服务暂时不可用')
      return false
    }
  }
  useEffect(() => {
    const targetId = focusNoteId ?? link
    if (targetId) {
      pick(targetId)
      select('')
      find('')
      toggle('全部')
      if (link) useMemoryLink.setState({ id: undefined })
      if (focusNoteId) useAppPageStore.getState().clearMemoryFocusNote()
    }
  }, [link, focusNoteId])
  useEffect(() => {
    void run({ op: 'list' })
    const timer = setInterval(() => void run({ op: 'list' }), 2500)
    return () => clearInterval(timer)
  }, [])
  if (!data) {
    return (
      <div className="pm pm-loading">
        <span>{error || '正在读取本机记忆…'}</span>
        {shell?.onClose && <button onClick={shell.onClose}>返回工作台</button>}
      </div>
    )
  }
  const close = () => {
    open(undefined)
    notify('')
  }
  const current = data.folders.find((f) => f.id === folder)
  const manage = (target: Target) => open({ type: 'sync', target })
  const edit = (f: Folder) => open({ type: 'folder', folder: f })
  const pending = new Set(
    targets.flatMap((t) => {
      const diff = remaining(data, t)
      return [...diff.remove, ...diff.send.map((e) => e.id)]
    }),
  )
  const list = data.entries.filter(
    (e) =>
      (!current || e.folder === current.id) &&
      [e.title, e.text, e.source].some((s) => s.toLowerCase().includes(query.toLowerCase())) &&
      (filter === '全部' ||
        (filter === '已启用' ? e.enabled : filter === '全局注入' ? e.inject : pending.has(e.id))),
  )
  const note = list.find((e) => e.id === id) ?? list[0]
  const parent = data.folders.find((f) => f.id === note?.folder) ?? data.folders[0]
  const sidebarBody = (
    <nav className="pm pm-folders" aria-label="记忆文件夹">
      <div className="pm-row pm-folders-head">
        <b>记忆文件夹</b>
        <span className="spacer" />
        <button
          onClick={() =>
            edit({
              id: crypto.randomUUID(),
              name: '',
              search: false,
              github: false,
              cloudflare: false,
            })
          }
        >
          ＋ 新建
        </button>
      </div>
      {[undefined, ...data.folders].map((f) => (
        <button
          key={f?.id ?? 'all'}
          aria-pressed={current === f}
          onClick={() => {
            select(f?.id ?? '')
            pick('')
          }}
        >
          <span>{f?.name ?? '全部记忆'}</span>
          <small>
            {f?.search ? '搜 ' : ''}
            {f?.github ? 'Git ' : ''}
            {f?.cloudflare ? '云 ' : ''}
            {data.entries.filter((e) => !f || e.folder === f.id).length}
          </small>
        </button>
      ))}
      {current && <button onClick={() => edit(current)}>文件夹设置</button>}
      <p className="pm-folders-note">
        个人记忆保存在本机受保护区，跨所有项目生效，不依赖「我的空间」；「私人」夹默认仅本机可见。
      </p>
    </nav>
  )
  const sidebarVisible = shell?.sidebarVisible ?? true
  return (
    <div className="pm pm-shell">
      <div
        className={`workspace-sidebar-shell studio-memory-sidebar ${sidebarVisible ? '' : 'collapsed'}`}
        inert={!sidebarVisible}
        style={
          shell
            ? {
                width: shell.sidebarWidth,
                minWidth: shell.sidebarWidth,
                opacity: sidebarVisible ? 1 : 0,
              }
            : undefined
        }
      >
        <div className="studio-memory-sidebar-inner">{sidebarBody}</div>
      </div>
      {sidebarVisible ? shell?.resizeHandle : null}
      <div className="pm-page">
        <div className="pm-row pm-header">
          <b>个人记忆 / {current?.name ?? '全部记忆'}</b>
          <span className="spacer" />
          <button className="primary" onClick={() => open({ type: 'editor' })}>
            ＋ 新建记忆
          </button>
          <button onClick={() => file.current?.click()}>导入</button>
          <input
            type="file"
            ref={file}
            hidden
            accept=".md,.txt"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (!f) return
              if (!/\.(md|txt)$/i.test(f.name) || f.size > 128000) {
                notify('请选择 32000 字以内的 Markdown 或纯文本文件')
                return
              }
              try {
                const text = await f.text()
                if (text.length > 32000 || text.includes('\0')) throw Error()
                open({ type: 'editor', text, file: f.name })
              } catch {
                notify('无法读取，请使用 32000 字以内的 UTF-8 文本')
              }
            }}
          />
          <button onClick={() => manage('github')}>同步管理 {pending.size || ''}</button>
          {data.deploy?.step === 5 && (
            <button onClick={() => void run({ op: 'open' })}>手机只读预览</button>
          )}
          {shell?.onClose && (
            <button className="pm-return" onClick={shell.onClose}>
              {returnLabel}
            </button>
          )}
        </div>
        <small>
          {data.entries.length} 条本机 · GitHub {data.github.copies.length} · Cloudflare{' '}
          {data.cloudflare.copies.length} · 同步与 Agent 授权相互独立
        </small>
        {error && !panel && <p role="alert">{error}</p>}
        <div className="pm-grid">
          <aside>
            <input
              type="search"
              placeholder="搜索标题、正文、来源…"
              value={query}
              onChange={(e) => find(e.target.value)}
            />
            <div className="pm-row">
              {['全部', '已启用', '全局注入', '待处理'].map((s) => (
                <button key={s} aria-pressed={s === filter} onClick={() => toggle(s)}>
                  {s}
                </button>
              ))}
            </div>
            {list.map((e) => (
              <button
                className="pm-item"
                key={e.id}
                aria-pressed={e === note}
                onClick={() => pick(e.id)}
              >
                <strong>{e.title}</strong>
                <span>{e.text}</span>
                <small>
                  {data.folders.find((f) => f.id === e.folder)?.name} · v{e.version}{' '}
                  {e.inject ? ' · 注入' : ''}
                  {pending.has(e.id) ? ' · 待处理' : ''}
                </small>
              </button>
            ))}
          </aside>
          <article>
            {note ? (
              <>
                <small>
                  v{note.version} · 来源 {note.source} · 创建 {date(note.createdAt)} · 修改{' '}
                  {date(note.updatedAt)}
                </small>
                <h2>{note.title}</h2>
                <pre>{note.text}</pre>
                <button onClick={() => open({ type: 'editor', note })}>编辑、移动或删除</button>
                <section>
                  <div className="pm-row">
                    <strong>{parent.name}</strong>
                    <button onClick={() => edit(parent)}>文件夹设置</button>
                  </div>
                  {scope(parent)}
                </section>
                {targets.map((t) => (
                  <TargetRow
                    key={t}
                    run={run}
                    note={note}
                    data={data}
                    target={t}
                    manage={() => manage(t)}
                  />
                ))}
                <section>
                  <h3>Agent 检索范围与全局注入</h3>
                  <p>
                    {!note.enabled
                      ? '已停用'
                      : !parent.search
                        ? '文件夹未授权'
                        : note.inject
                          ? '已开启全局注入'
                          : '仅按需搜索'}{' '}
                    ·{' '}
                    {note.workspace
                      ? (data.workspaces.find((w) => w.id === note.workspace)?.path ??
                        '原项目不可用')
                      : '全部本地项目'}{' '}
                    · {note.agent ? labels[note.agent] : '全部本地 Agent'}
                  </p>
                  <button onClick={() => open({ type: 'editor', note })}>调整范围与注入</button>
                  <details>
                    <summary>引用记录</summary>
                    {data.uses
                      .filter((u) => u.id === note.id)
                      .map((u, i) => (
                        <p key={i}>
                          {u.mode} v{u.version} · {date(u.at)} · {u.agent} · {u.conversation}
                        </p>
                      ))}
                  </details>
                </section>
              </>
            ) : (
              <>
                <h2>{query || filter !== '全部' ? '没有匹配的记忆' : '先记下一条'}</h2>
                <p>
                  手写、导入 Markdown 或在项目里说「记住，周报先写结论」。新文件夹默认仅本机可见。
                </p>
              </>
            )}
          </article>
        </div>
      </div>
      {panel && (
        <Modal close={close} error={error}>
          {panel.type === 'folder' ? (
            <FolderEdit data={data} folder={panel.folder} run={run} close={close} />
          ) : panel.type === 'editor' ? (
            <Editor
              data={data}
              folder={panel.note ? parent : (current ?? data.folders[0])}
              {...panel}
              run={run}
              close={(saved) => {
                close()
                if (saved) {
                  pick(panel.note?.id ?? '')
                  select('')
                  find('')
                  toggle('全部')
                }
              }}
            />
          ) : (
            <>
              <h3>同步管理</h3>
              <div className="pm-row">
                {targets.map((t) => (
                  <button key={t} aria-pressed={panel.target === t} onClick={() => manage(t)}>
                    {names[t]}
                  </button>
                ))}
              </div>
              <TargetRow target={panel.target} data={data} run={run} />
              {panel.target === 'cloudflare' ? (
                <DeploymentPanel data={data} run={run} />
              ) : (
                <GithubRepoForm
                  data={data}
                  run={run}
                  personalRoot={
                    personalSpace?.diaryRootConfirmed ? personalSpace.workspacePath : undefined
                  }
                  close={close}
                />
              )}
              <h3>选择文件夹</h3>
              {data.folders.map((f) => (
                <div key={f.id} className="pm-row">
                  <b>{f.name}</b>
                  <small>
                    {f[panel.target] ? '已选择' : '未选择'} ·{' '}
                    {data.entries.filter((e) => e.folder === f.id).length} 条
                  </small>
                  <span className="spacer" />
                  <button onClick={() => edit(f)}>预览并设置</button>
                </div>
              ))}
            </>
          )}
        </Modal>
      )}
    </div>
  )
}
