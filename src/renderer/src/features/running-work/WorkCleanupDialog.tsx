import { useEffect, useState, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import {
  useCleanupStore,
  listCleanupRoots,
  previewCleanup,
  applyCleanup,
  type CleanupRequest,
  type CleanupRoot,
  type CleanupRow,
} from './work-cleanup'
import './work-cleanup.css'

export function WorkCleanupDialog() {
  const request = useCleanupStore((s) => s.request)
  return request ? <Dialog request={request} /> : null
}
type Outcome = { row: CleanupRow; error?: string }
function Dialog({ request }: { request: CleanupRequest }) {
  const [roots, setRoots] = useState<CleanupRoot[]>([])
  const [selected, setSelected] = useState<CleanupRoot>()
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewCleanup>>>()
  const [chosen, setChosen] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [outcomes, setOutcomes] = useState<Outcome[]>([])
  const [refresh, setRefresh] = useState(0)
  const [query, setQuery] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const writing = useRef(false)
  const failed = outcomes.filter((o) => o.error)
  const done = !!outcomes.length && !failed.length
  const finish = (complete = false) => {
    if (writing.current) return
    useCleanupStore.setState({ request: null })
    request.resolve(complete)
  }
  useFloatingSurfaceRegistration(true)
  useEscapeDismiss(true, () => finish(done))
  useEffect(() => {
    let disposed = false
    setBusy(true)
    setError('')
    setPreview(undefined)
    setOutcomes([])
    heading.current?.focus()
    void (async () => {
      const list = selected ? [selected] : await listCleanupRoots(request)
      if (disposed) return
      if (!selected) setRoots(list)
      const target = request.path ? list[0] : selected
      if (request.path && !target) throw Error('项目已不在本机登记列表中')
      if (!target) return
      const model = await previewCleanup(target, request)
      if (disposed) return
      setPreview(model)
      setChosen(model.rows.filter((r) => !r.blocked && !r.agent).map((r) => r.key))
    })()
      .catch((e) => {
        if (!disposed) setError(String(e.message || e))
      })
      .finally(() => {
        if (!disposed) setBusy(false)
      })
    return () => {
      disposed = true
    }
  }, [request, selected, refresh])
  const execute = async (rows: CleanupRow[]) => {
    if (writing.current || !rows.length) return
    writing.current = true
    setBusy(true)
    const next = outcomes.filter((o) => !o.error)
    try {
      for (const row of rows) {
        try {
          await applyCleanup(row)
          next.push({ row })
        } catch (e) {
          next.push({ row, error: e instanceof Error ? e.message : '未确认完成，请重新检查' })
        }
      }
      setOutcomes(next)
      heading.current?.focus()
    } finally {
      writing.current = false
      setBusy(false)
    }
  }
  const path = request.path ?? selected?.path
  const title = !path
    ? '管理已关闭项目'
    : outcomes.length
      ? failed.length
        ? failed.length + ' 项未完成'
        : '已处理 ' + outcomes.length + ' 项'
      : request.disableOnly
        ? '关闭并停用定时任务'
        : request.path
          ? '关闭并停止后台工作'
          : '清理后台工作'
  const visible = roots.filter((r) => r.path.toLowerCase().includes(query.toLowerCase().trim()))
  return createPortal(
    <div className="fixed-space-overlay">
      <div
        className="fixed-space-dialog work-cleanup"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header>
          <h2 tabIndex={-1} ref={heading}>
            {title}
          </h2>
          <button aria-label="关闭清理窗口" disabled={busy} onClick={() => finish(done)}>
            ×
          </button>
        </header>
        {path ? (
          <p className="fixed-space-path">
            {request.path ? '已打开' : '已关闭'} · {path}
          </p>
        ) : (
          <p>显示最近 7 天关闭的项目，以及仍有后台工作或状态待核实的项目。固定空间不参与清理。</p>
        )}
        {busy && <p role="status">{writing.current ? '正在处理，请稍候…' : '正在检查…'}</p>}
        {error && <p role="alert">{error}</p>}
        {!path && !error && !busy && (
          <>
            <input
              type="search"
              aria-label="搜索项目"
              placeholder="搜索项目或路径"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="work-cleanup-list">
              {visible.map((r) => (
                <button key={r.path} onClick={() => setSelected(r)}>
                  <span>
                    <strong>{r.path.split('/').at(-1)}</strong>
                    <small>{r.path}</small>
                  </span>
                  <span>{r.count ? r.count + ' 项' : r.reason || '查看详情'} ›</span>
                </button>
              ))}
              {!visible.length && (
                <p>{query.trim() ? '没有匹配的已关闭项目' : '暂无需要显示的已关闭项目'}</p>
              )}
            </div>
          </>
        )}
        {preview &&
          (outcomes.length ? (
            <div className="work-cleanup-list" aria-live="polite">
              {outcomes.map(({ row, error }) => (
                <div key={row.key}>
                  <strong>{row.title}</strong>
                  {error ? (
                    <p role="alert">{error}</p>
                  ) : (
                    <small>✓ 已处理 · {row.description}</small>
                  )}
                </div>
              ))}
              {preview.rows.length > outcomes.length && (
                <p>未选择的 {preview.rows.length - outcomes.length} 项仍然保留。</p>
              )}
            </div>
          ) : (
            <>
              {preview.warnings.map((w) => (
                <p key={w} role="alert">
                  {w}
                </p>
              ))}
              <div className="work-cleanup-list">
                {preview.rows.map((row) => (
                  <label key={row.key}>
                    <input
                      type="checkbox"
                      checked={chosen.includes(row.key)}
                      disabled={!!row.blocked || busy}
                      onChange={(e) =>
                        setChosen(
                          e.target.checked
                            ? [...chosen, row.key]
                            : chosen.filter((k) => k !== row.key),
                        )
                      }
                    />
                    <span>
                      {row.title}
                      <small>{row.description}</small>
                      {row.blocked && <small className="work-cleanup-warning">{row.blocked}</small>}
                    </span>
                  </label>
                ))}
                {!preview.rows.length && <p>没有可清理的工作</p>}
                {!!preview.history.length && (
                  <details>
                    <summary>已处理记录（{preview.history.length}）</summary>
                    {preview.history.map((text, i) => (
                      <p key={i}>{text}</p>
                    ))}
                  </details>
                )}
              </div>
            </>
          ))}
        {path && (
          <p className="work-cleanup-note">
            仅处理本机勾选项，保留历史、终端、交办和提醒。「我的空间」同步、Git
            配置和共享任务文件保持原样。
          </p>
        )}
        <footer>
          {!done && (
            <button
              disabled={busy}
              onClick={() => {
                if (selected) {
                  setSelected(undefined)
                  setQuery('')
                } else finish()
              }}
            >
              {selected ? '返回' : '取消'}
            </button>
          )}
          {!done && (
            <button disabled={busy} onClick={() => setRefresh((n) => n + 1)}>
              重新检查
            </button>
          )}
          {failed.length > 0 ? (
            <button
              className="primary"
              disabled={busy}
              onClick={() => void execute(failed.map((o) => o.row))}
            >
              仅重试失败项
            </button>
          ) : done ? (
            <button className="primary" onClick={() => finish(true)}>
              {request.path ? '完成并关闭项目' : '完成'}
            </button>
          ) : (
            preview && (
              <button
                className="primary"
                disabled={busy || !chosen.length}
                onClick={() => void execute(preview.rows.filter((r) => chosen.includes(r.key)))}
              >
                {request.disableOnly ? '停用并关闭' : request.path ? '清理并关闭' : '确认清理'}（
                {chosen.length}）
              </button>
            )
          )}
        </footer>
      </div>
    </div>,
    document.body,
  )
}
