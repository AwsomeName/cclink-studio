import { useRef, useState, type ReactNode } from 'react'
import { areas, type Area } from '@shared/workspace-memory'
import type { WorkspaceBrief } from '@shared/workspace-brief'
import { useMemory, sendMemory } from './use-workspace-memory'

const labels = {
  intro: '项目简介',
  progress: '当前进展',
  next: '接下来',
  resources: '重要资料',
  memo: '项目备忘',
}
const icons = {
  progress: 'M2 12h5l4-9 4 18 3-9h4',
  next: 'm4 6 2 2 4-5M13 6h8M4 13h4m5 0h8M4 20h4m5 0h8',
  memo: 'M5 3h14v13l-5 5H5zM14 21v-5h5M9 8h6M9 12h4',
  resources: 'M2 6h8l2 3h10v11H2zM2 6V4h8l2 2h8v3',
}
export function WorkspaceMemory({
  root,
  brief,
  valuePart,
  onLegacy,
}: {
  root: string
  brief?: WorkspaceBrief | null
  valuePart: (text: string) => ReactNode
  onLegacy: () => void
}) {
  const projection = useMemory()
  const { data, busy, notice } =
    projection.root === root ? projection : { data: undefined, busy: false, notice: '' }
  const panel = useRef<HTMLDialogElement>(null)
  const [mode, setMode] = useState<'edit' | 'sources'>('edit')
  const [field, setField] = useState<Area>('intro')
  const [draft, setDraft] = useState('')
  const [revision, setRevision] = useState(0)
  const [fixed, setFixed] = useState(false)
  const [copied, setCopied] = useState('')
  const items = data?.items ?? []
  const content = (area: Area) =>
    items
      .filter((i) => i.area === area)
      .map((i) => i.text)
      .join('\n')
  const lines = (area: Area) => content(area).split('\n').filter(Boolean)
  const send = (request: Parameters<typeof sendMemory>[1]) => sendMemory(root, request)
  function select(area: Area) {
    setField(area)
    setDraft(content(area))
    setRevision(data?.revision ?? 0)
    setFixed(!!data?.locked.includes(area))
  }
  function show(next: 'edit' | 'sources') {
    setMode(next)
    select('intro')
    panel.current?.showModal()
  }
  const heading = (area: keyof typeof icons) => (
    <h2>
      <svg viewBox="0 0 24 24">
        <path d={icons[area]} />
      </svg>
      {labels[area]}
    </h2>
  )
  const [title, ...progress] = lines('progress')
  const resources = lines('resources').map((line) => {
    const parts = line.split('|')
    return { label: parts.length > 1 ? parts[0].trim() : '', value: parts.at(-1)!.trim() }
  })
  const facts = [...(brief?.facts ?? []), ...resources]
  const hasMain = title || content('memo') || content('next')
  return (
    <>
      <button className="memory-edit" onClick={() => show('edit')}>
        编辑首页
      </button>
      {brief?.summary && <p className="brief-summary">{brief.summary}</p>}
      {content('intro') && <p className="memory-intro">{content('intro')}</p>}
      {(hasMain || facts.length > 0) && (
        <div className={'memory-grid ' + (hasMain && facts.length ? 'split' : '')}>
          {hasMain && (
            <div>
              {title && (
                <section>
                  {heading('progress')}
                  <strong>{title}</strong>
                  {progress.map((p, i) => (
                    <p key={i}>{p}</p>
                  ))}
                </section>
              )}
              {!!content('next') && (
                <section>
                  {heading('next')}
                  <ul>
                    {lines('next').map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </section>
              )}
              {!!content('memo') && (
                <section>
                  {heading('memo')}
                  <p>{content('memo')}</p>
                </section>
              )}
            </div>
          )}
          {facts.length > 0 && (
            <aside>
              {heading('resources')}
              {facts.map(({ label, value }, i) => (
                <div key={i}>
                  <small>{label}</small>
                  {value.split(/\s+·\s+/).map((part, j) => {
                    const view = valuePart(part)
                    return (
                      <div key={j}>
                        {typeof view === 'string' ? (
                          <button
                            title="复制"
                            onClick={() =>
                              void navigator.clipboard.writeText(part).then(
                                () => setCopied('已复制'),
                                () => setCopied('复制失败'),
                              )
                            }
                          >
                            {part}　⧉
                          </button>
                        ) : (
                          view
                        )}
                      </div>
                    )
                  })}
                </div>
              ))}
            </aside>
          )}
        </div>
      )}
      {data?.enabled === undefined && (
        <p className="memory-disclosure">
          启用后，Studio 会将本项目的目录名、核心文档与日志摘录、Git 提交标题、工作与交办状态、Agent
          最终回复片段交给自动任务模型。会过滤常见凭证，仍可能包含私有信息。首次生成和后续变化会消耗模型额度，可能产生费用。记忆仅保存在本机。
        </p>
      )}
      <footer>
        <button
          className="memory-toggle"
          disabled={!data}
          onClick={async () => {
            const enabled = !data?.enabled
            if ((await send({ action: 'enable', enabled })) && enabled)
              await send({ action: 'refresh' })
          }}
        >
          {data?.enabled ? '✧ AI 自动维护 · 关闭' : '启用 AI 自动维护'}
        </button>
        {data?.updated ? <span>更新于 {new Date(data.updated).toLocaleString()}</span> : null}
        <button className="memory-sources" onClick={() => show('sources')}>
          查看依据
        </button>
        {data?.enabled !== undefined && (
          <button disabled={busy} onClick={() => void send({ action: 'refresh' })}>
            {busy ? '检查中…' : '↻　立即更新'}
          </button>
        )}
      </footer>
      {data?.enabled && data.check && !notice && (
        <p className="memory-disclosure">
          {new Date(data.check.at).toLocaleTimeString()} ·{' '}
          {data.check.manual ? '手动核对' : '增量检查'} ·{' '}
          {data.check.outcome === 'unchanged'
            ? '依据无变化，已跳过更新'
            : data.check.outcome === 'updated'
              ? '已更新记忆'
              : '本轮未更新'}
          {' · '}读取文件 {data.check.files} · 读取会话 {data.check.conversations} · 模型调用{' '}
          {data.check.generations}
        </p>
      )}
      {(notice || copied) && <p role="status">{notice || copied}</p>}
      <dialog ref={panel}>
        <h2>{mode === 'sources' ? '首页内容依据' : '编辑首页'}</h2>
        {mode === 'sources' ? (
          <>
            {(brief?.summary || brief?.facts.length) && (
              <p>原项目说明 · .cclink-studio/workspace-brief.json</p>
            )}
            {items.map((item, i) => (
              <section key={i}>
                <small>{labels[item.area]}</small>
                <p>{item.text}</p>
                <small>{item.source}</small>
              </section>
            ))}
            <p>提交仅证明代码改动。Agent 自述不能证明测试通过、真人验收或正式发布。</p>
          </>
        ) : (
          <>
            <select
              aria-label="编辑区域"
              value={field}
              onChange={(e) => select(e.target.value as Area)}
            >
              {areas.map((area) => (
                <option key={area} value={area}>
                  {labels[area]}
                  {data?.locked.includes(area) ? ' · 已保护' : ''}
                </option>
              ))}
            </select>
            <textarea
              aria-label={labels[field]}
              rows={6}
              value={draft}
              maxLength={2400}
              onChange={(e) => {
                setDraft(e.target.value)
                setFixed(true)
              }}
            />
            <small>
              {field === 'resources' ? '每行填写 名称 | 文件、目录、网址或 $ 命令。' : '每行一项。'}
              修改或清空后会保护整个区域，取消固定后允许 AI 更新。
            </small>
            <p>
              <label>
                <input
                  type="checkbox"
                  checked={fixed}
                  onChange={(e) => setFixed(e.target.checked)}
                />{' '}
                固定此区域
              </label>
            </p>
            <button
              onClick={() => {
                panel.current?.close()
                onLegacy()
              }}
            >
              编辑原项目说明与共享资料
            </button>
            {notice && <p role="alert">{notice}</p>}
          </>
        )}
        <footer>
          <button onClick={() => panel.current?.close()}>关闭</button>
          {mode === 'edit' && (
            <button
              disabled={!data}
              onClick={async () => {
                if (
                  await send({ action: 'edit', revision, area: field, text: draft, locked: fixed })
                )
                  panel.current?.close()
              }}
            >
              保存
            </button>
          )}
        </footer>
      </dialog>
    </>
  )
}
