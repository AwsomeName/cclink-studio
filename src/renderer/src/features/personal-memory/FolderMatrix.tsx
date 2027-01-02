import { useMemo, useState } from 'react'
import {
  address,
  remaining,
  isLegacyRepository,
  isPersonalRepository,
  needsGithubVerification,
  type Folder,
  type MemoryView,
} from '@shared/personal-memory'
import { EntryPreview } from './GithubPanel'
import { useFolderDraft, type EditorRun } from './use-folder-draft'
import type { Capability } from './MemoryCloudPanel'

const labels = { knowledge: '加入知识库', github: '同步到 GitHub', cloudflare: '同步到阅读页' }
function ready(data: MemoryView, purpose: Capability, githubAccount?: string) {
  if (purpose === 'knowledge') return data.knowledge.ready
  if (purpose === 'cloudflare') return data.deploy?.step === 5
  return (
    !!data.repository &&
    !!githubAccount &&
    data.github.identity?.account === githubAccount &&
    !isLegacyRepository(data) &&
    !isPersonalRepository(data.repository, data) &&
    !data.personalUnavailable &&
    !needsGithubVerification(data)
  )
}

const emptyGroup = () => ({
  count: 0,
  enabled: 0,
  send: 0,
  remove: 0,
  knowledge: { removing: 0, failed: 0, processing: 0, indexed: 0 },
})
function groupMatrix(data: MemoryView, purpose: Capability) {
  const groups = new Map(data.folders.map((f) => [f.id, emptyGroup()]))
  const byId = new Map(
    data.entries.map((e) => {
      const group = groups.get(e.folder)
      if (group) {
        group.count++
        if (e.enabled) group.enabled++
      }
      return [e.id, group]
    }),
  )
  if (purpose === 'knowledge') {
    for (const item of data.knowledgeItems ?? []) {
      const group = byId.get(item.id)
      if (group) group.knowledge[item.state]++
    }
  } else {
    const diff = remaining(data, purpose)
    for (const { id } of diff.send) {
      const group = byId.get(id)
      if (group) group.send++
    }
    for (const id of diff.remove) {
      const group = byId.get(id)
      if (group) group.remove++
    }
  }
  return groups
}
function badge(text: string, tone = '', key?: string) {
  return (
    <span key={key} className={'pm-repo-badge ' + tone}>
      {text}
    </span>
  )
}
function matrixState(
  data: MemoryView,
  purpose: Capability,
  folder: Folder,
  group: ReturnType<typeof emptyGroup>,
) {
  const running = data.running.includes(purpose)
  if (purpose === 'knowledge') {
    if (!data.knowledgeItems) return badge('未能确认')
    const labels = { removing: '待撤回', failed: '失败', processing: '处理中', indexed: '已索引' }
    const states = (Object.keys(labels) as (keyof typeof labels)[]).filter(
      (s) => group.knowledge[s],
    )
    if (!states.length) return badge(folder.knowledge ? '无启用条目' : '未加入')
    return states.map((s) =>
      badge(labels[s] + ' ' + group.knowledge[s], s === 'indexed' ? 'good' : 'warn', s),
    )
  }
  const state = data[purpose]
  if (purpose === 'github' && isLegacyRepository(data))
    return folder.github ? badge('历史共仓 · 已暂停', 'warn') : badge('未选择')
  const { remove, send } = group
  const paused =
    purpose === 'cloudflare'
      ? data.deploy?.step !== 5 || state.destination !== address(data.deploy)
      : data.personalUnavailable ||
        isPersonalRepository(data.repository, data) ||
        needsGithubVerification(data)
  const pending = [
    remove && '待撤回 ' + remove,
    send && '待同步 ' + send,
    paused && folder[purpose] && '待核实',
    (remove || send || folder[purpose]) && (state.error ? '失败' : running ? '同步中' : ''),
  ]
    .filter(Boolean)
    .join(' · ')
  return pending
    ? badge(pending, 'warn')
    : folder[purpose]
      ? badge('已同步 ' + group.count, 'good')
      : badge('未选择')
}
function Impact({ data, before, after }: { data: MemoryView; before: Folder; after: Folder }) {
  const notes = data.entries.filter((e) => e.folder === before.id)
  const enabled = notes.filter((e) => e.enabled)
  const ids = new Set(notes.map((e) => e.id))
  const searchChanged = before.search !== after.search
  const receipts = data.knowledgeReceipts?.filter((i) => ids.has(i.id))
  const knowledgeOnly = before.knowledge !== after.knowledge && !searchChanged
  return (
    <>
      <strong>
        「{before.name}」当前及后续 · {notes.length} 条（启用 {enabled.length}）
      </strong>{' '}
      {searchChanged && (
        <p>
          {after.search
            ? '允许对应范围内的 Agent 检索，命中正文可能发送给模型。'
            : '停止搜索并清除全局注入。'}{' '}
          全夹更新版本。
        </p>
      )}
      {before.knowledge !== after.knowledge && (
        <>
          <p>
            Cloudflare 知识库 {data.knowledge.instance} · …{data.knowledge.account?.slice(-6)} ·{' '}
            {after.knowledge
              ? '上传 ' + enabled.length + ' 条启用正文，查询词也可能外发。'
              : '停止上传，撤回核实前旧副本仍可能可见。'}
          </p>
          {!after.knowledge &&
            (receipts ? (
              <details>
                <summary>
                  撤回 {receipts.filter((i) => i.confirmed).length} 个副本，另有{' '}
                  {receipts.filter((i) => !i.confirmed).length} 个版本待核对
                </summary>
                {receipts.map((i) => (
                  <p key={i.id + i.version}>
                    {notes.find((e) => e.id === i.id)?.title} · v{i.version} ·{' '}
                    {i.confirmed ? '撤回' : '待核对'}
                  </p>
                ))}
              </details>
            ) : (
              <p>副本数量未能确认。</p>
            ))}
        </>
      )}
      {(['github', 'cloudflare'] as const).map((t) => {
        if (before[t] === after[t] && !(searchChanged && after[t])) return null
        if (t === 'github' && isLegacyRepository(data))
          return (
            <p key={t}>
              {data.repository ? data.repository + ' / ' + data.branch : '原仓目标待核对'} ·
              {after.github ? '历史共仓已暂停同步。' : '仅取消本机选择，原仓副本需另行处理。'}
            </p>
          )
        const state = data[t]
        const copies = new Set(
          [...state.pending, ...state.copies.map((c) => c.id)].filter((id) => ids.has(id)),
        )
        return (
          <p key={t}>
            {t === 'github' ? data.repository + ' / ' + data.branch : address(data.deploy)} ·{' '}
            {after[t] ? '同步 ' + notes.length : '撤回 ' + copies.size} 条（含停用项）。
            {t === 'github'
              ? '仓库读者可见，历史提交仍保留。'
              : '仅本人可读，撤回核实前旧副本仍可能可见。'}
          </p>
        )
      })}
      <EntryPreview
        entries={knowledgeOnly && after.knowledge ? enabled : notes}
        folder={before.name}
      />
    </>
  )
}
export function FolderMatrix({
  data,
  purpose,
  run,
  githubAccount,
}: {
  data: MemoryView
  purpose: Capability
  run: EditorRun
  githubAccount?: string
}) {
  const [active, edit] = useState(false)
  const cancel = () => edit(false)
  const { base, f, begin, set, save, saving, conflict, original } = useFolderDraft(
    data,
    data.folders[0],
    run,
    cancel,
  )
  const groups = useMemo(() => groupMatrix(data, purpose), [data, purpose])
  const canAdd = ready(data, purpose, githubAccount)
  const change = (row: Folder, next: Folder) => {
    if (!next.search) next.knowledge = false
    if (
      row.search === next.search &&
      row[purpose] === next[purpose] &&
      row.knowledge === next.knowledge
    )
      return cancel()
    if (active && row.id === f.id) set(next)
    else begin(next)
    edit(true)
  }
  return (
    <section>
      <h3>文件夹范围</h3>
      {purpose === 'github' && !data.repository && (
        <p>请先新建或绑定独立 GitHub 私有仓库，再选择同步文件夹。</p>
      )}
      {purpose === 'github' && data.repository && !canAdd && <p>请先核对独立仓库和授权账号。</p>}
      {purpose === 'knowledge' && <p>先允许 Agent 搜索，再加入知识库。仅索引启用条目。</p>}
      <div className="pm-matrix" role="table" aria-label="文件夹范围">
        <div role="row">
          {['文件夹', '条目', '允许 Agent 搜索', labels[purpose], '当前状态'].map((t) => (
            <b key={t} role="columnheader">
              {t}
            </b>
          ))}
        </div>
        {data.folders.map((row) => {
          const pending = active && f.id === row.id
          const draft = pending ? f : row
          const group = groups.get(row.id)!
          return (
            <div role="row" key={row.id}>
              <strong role="cell">{row.name}</strong>
              <span role="cell">
                {group.count} 条（启用 {group.enabled}）
              </span>
              {(['search', purpose] as const).map((t) => {
                const label = t === 'search' ? '允许 Agent 搜索' : labels[t]
                return (
                  <label role="cell" key={t}>
                    <span>{label}</span>
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={row.name + ' · ' + label}
                      checked={draft[t]}
                      disabled={
                        saving ||
                        (t === 'knowledge' && !draft.search) ||
                        (t !== 'search' && !draft[t] && !row[t] && !canAdd)
                      }
                      onChange={(e) =>
                        change(
                          row,
                          t === 'search'
                            ? {
                                ...draft,
                                search: e.target.checked,
                                knowledge: e.target.checked && draft.knowledge,
                              }
                            : { ...draft, [t]: e.target.checked },
                        )
                      }
                    />
                    <small>
                      {t === 'search'
                        ? draft.search
                          ? '允许'
                          : '关闭'
                        : t === 'knowledge'
                          ? !draft.search
                            ? '需先允许搜索'
                            : draft.knowledge
                              ? '已加入'
                              : '未加入'
                          : draft[t]
                            ? '已选择'
                            : '未选择'}
                    </small>
                  </label>
                )
              })}
              <small role="cell" className="pm-matrix-status">
                {pending ? badge('待确认', 'warn') : matrixState(data, purpose, row, group)}
              </small>
            </div>
          )
        })}
      </div>
      {active && (
        <div className="pm-confirm" role="region" aria-label="确认范围">
          <div className="pm-impact">
            {conflict && <p role="alert">文件夹、回执或目标已变化，已保留输入。请重新核对。</p>}
            {original ? <Impact data={base} before={original} after={f} /> : <p>文件夹已删除。</p>}
          </div>
          <div className="pm-row">
            <button disabled={saving} onClick={cancel}>
              取消
            </button>
            <button
              className="primary"
              disabled={saving || !original || (!original[purpose] && f[purpose] && !canAdd)}
              onClick={() => void save(true)}
            >
              确认保存范围
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
