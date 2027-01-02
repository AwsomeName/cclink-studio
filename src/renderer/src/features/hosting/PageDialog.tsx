import { createPortal } from 'react-dom'
import { useEffect, useRef, useState } from 'react'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { IconFile, IconFolder, IconGlobe } from '../../components/common/Icons'
import { PageForm, blankDraft, type PageDraft } from './PageForm'
import type { useFrontendRows } from './frontend-rows'

type Model = ReturnType<typeof useFrontendRows>
const options = [
  ['create', '新建 HTML', IconFile],
  ['html', '选择项目已有 HTML', IconFolder],
  ['url', '添加网址', IconGlobe],
] as const
export function PageActions({
  edit,
  remote,
}: {
  remote: boolean
  edit: (draft: PageDraft) => void
}) {
  return (
    <>
      {options
        .filter(([mode]) => !remote || mode !== 'create')
        .map(([mode, label, Icon]) => (
          <button key={mode} onClick={() => edit(blankDraft(mode))}>
            <Icon size={14} />
            {remote && mode === 'html' ? '固定 HTML 路径' : label}
          </button>
        ))}
    </>
  )
}

export function PageDialog({
  draft,
  model,
  close,
}: {
  draft: PageDraft
  model: Model
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const { key, data, error, busy } = model.pages
  useFloatingSurfaceRegistration(true)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  const title = draft.id
    ? draft.mode === 'url'
      ? '编辑网址'
      : '重命名'
    : model.root.kind === 'remote' && draft.mode === 'html'
      ? '固定 HTML 路径'
      : options.find(([mode]) => mode === draft.mode)![1]
  return createPortal(
    <dialog
      ref={ref}
      className="frontend-dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) close()
      }}
    >
      <header>
        {title}
        <button disabled={busy} aria-label="关闭" onClick={close}>
          ×
        </button>
      </header>
      {model.root.kind === 'local' && draft.mode === 'html' && !draft.id
        ? data && <HtmlPicker model={model} close={close} />
        : key && <PageForm key={key} initial={draft} model={model} close={close} />}
      {error && <p role="alert">{error}</p>}
    </dialog>,
    document.body,
  )
}

function HtmlPicker({ model, close }: { model: Model; close: () => void }) {
  const {
    root,
    pages: { data, busy, request, current, generation },
  } = model
  const [query, search] = useState('')
  const [paths, setPaths] = useState<string[]>()
  const [truncated, limit] = useState(false)
  const [failed, fail] = useState(false)
  const [selected, select] = useState(new Set<string>())
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    fail(false)
    void window.cclinkStudio.projectFrontends
      .request(root, { action: 'scan' })
      .then((result) => {
        if (!live || !current()) return
        if (!('paths' in result)) return fail(true)
        setPaths(result.paths.sort())
        limit(result.truncated)
      })
      .catch(() => {
        if (live && current()) fail(true)
      })
    return () => {
      live = false
    }
  }, [root, generation, attempt])
  if (!data) return null
  const registered = new Set(data.entries.flatMap((e) => (e.kind === 'html' ? [e.path] : [])))
  const needle = query.trim().toLowerCase()
  const visible = paths?.filter(
    (path) => !registered.has(path) && path.toLowerCase().includes(needle),
  )
  const add = async () => {
    const result = await request({
      action: 'registerHtml',
      revision: data.revision,
      paths: [...selected],
    })
    if (!result) return
    close()
    const first = result.entries.find((e) => e.kind === 'html' && selected.has(e.path))
    if (first) await model.launch(first)
  }
  return (
    <>
      <input
        type="search"
        autoFocus
        aria-label="搜索文件名或路径"
        placeholder="搜索文件名或路径"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <div className="frontend-choices">
        {failed ? (
          <button onClick={() => retry(attempt + 1)}>扫描失败，重试</button>
        ) : !visible ? (
          <p>正在查找 HTML…</p>
        ) : !visible.length ? (
          <p>没有匹配的未添加页面</p>
        ) : (
          visible.slice(0, 500).map((path) => (
            <label key={path} title={path}>
              <input
                type="checkbox"
                checked={selected.has(path)}
                disabled={busy}
                onChange={(e) => {
                  const next = new Set(selected)
                  if (e.target.checked) next.add(path)
                  else next.delete(path)
                  select(next)
                }}
              />
              <span>{path}</span>
            </label>
          ))
        )}
      </div>
      {visible && visible.length > 500 && <small>显示前 500 项，请输入更具体的路径。</small>}
      {truncated && <small>已达到扫描上限，可从文件树打开页面后固定。</small>}
      <footer>
        <small>已选 {selected.size} 项</small>
        <button disabled={busy} onClick={close}>
          取消
        </button>
        <button className="primary" disabled={busy || !selected.size} onClick={() => void add()}>
          添加所选
        </button>
      </footer>
    </>
  )
}
