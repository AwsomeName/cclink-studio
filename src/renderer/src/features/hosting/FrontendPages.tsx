import { useEffect, useState, useRef } from 'react'
import type { FrontendInput, FrontendEntry, FrontendList } from '@shared/ipc/project-frontends'
import { activateOrFocusTab } from '../../utils/activate-or-focus-tab'
import { useTabStore } from '../../stores/tab-store'
import { isWorkspaceTargetCurrent, useWorkspaceStore } from '../../stores/workspace-store'
import { openLocalFile } from '../local-browse/open-local-path'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { useFsStore } from '../../stores/fs-store'

export function FrontendPages({ root }: { root: string }) {
  const [data, set] = useState<FrontendList>()
  const [error, notify] = useState('')
  const [scan, discover] = useState<{ paths: string[]; truncated: boolean }>()
  const [filter, search] = useState('')
  const [form, edit] = useState<{
    mode: 'create' | 'html' | 'url'
    name: string
    value: string
    id?: string
    template: boolean
  }>()
  const tabs = useTabStore((s) => s.tabs)
  const activeId = useTabStore((s) => s.activeTabId)
  const tab = tabs.find((t) => t.id === activeId)
  const generation = useWorkspaceStore((s) => s.generation)
  const ref = { kind: 'local' as const, path: root }
  const current = () => isWorkspaceTargetCurrent({ ref, generation })
  const sequence = useRef(0)
  const scanEpoch = useRef(0)
  const [busy, wait] = useState(false)
  const opening = useRef(false)
  async function launch(entry: FrontendEntry) {
    if (!current() || opening.current) return
    opening.current = true
    try {
      if (entry.kind === 'html')
        await openLocalFile(root + '/' + entry.path, {
          workspaceOnly: true,
          restoreHtmlView: 'browser',
        })
      else {
        const store = useTabStore.getState()
        const pages = store.tabs.filter(
          (t) =>
            t.workspaceRef?.kind === 'local' &&
            t.workspaceRef.path === root &&
            t.type === 'browser',
        )
        const existing =
          pages.find(
            (t) =>
              t.hostingEntryId === entry.id &&
              (!t.hostingEntryUrl || t.hostingEntryUrl === entry.url),
          ) ?? pages.find((t) => !t.hostingEntryId && t.initialUrl === entry.url)
        if (existing) {
          store.setHostingBrowser(existing.id, {
            hostingEntryId: entry.id,
            hostingEntryUrl: entry.url,
          })
          await activateOrFocusTab(existing.id)
        } else
          await openDefaultBrowserTab(ref, {
            title: entry.name,
            initialUrl: entry.url,
            hostingEntryId: entry.id,
            current,
          })
      }
    } finally {
      opening.current = false
    }
  }
  async function request(input: FrontendInput) {
    const epoch = ++sequence.current
    const valid = () => current() && epoch === sequence.current
    wait(true)
    notify('')
    try {
      const res = await window.cclinkStudio.projectFrontends.request(root, input)
      if (!valid()) return
      if ('error' in res) {
        notify(res.error)
        if (input.action === 'list') set(undefined)
        return
      }
      if (!('entries' in res)) return
      set(res)
      if (input.action !== 'list') edit(undefined)
      if (input.action === 'create') {
        void useFsStore.getState().refreshWorkspace()
        await launch(res.entries[res.entries.length - 1])
      }
    } catch {
      if (valid()) notify('清单读写失败，请刷新重试')
    } finally {
      if (valid()) wait(false)
    }
  }
  function refresh() {
    void request({ action: 'list' })
    const epoch = ++scanEpoch.current
    const valid = () => current() && epoch === scanEpoch.current
    discover(undefined)
    void window.cclinkStudio.projectFrontends
      .request(root, { action: 'scan' })
      .then((res) => {
        if (!valid()) return
        if (!('paths' in res)) throw Error()
        discover(res)
      })
      .catch(() => {
        if (!valid()) return
        discover({ paths: [], truncated: false })
        notify('扫描失败，请重试')
      })
  }
  useEffect(() => {
    refresh()
    return () => {
      scanEpoch.current++
      sequence.current++
    }
  }, [root, generation])
  // A recently closed page can return while the sidebar is already mounted.
  useEffect(() => {
    if (!data || !current()) return
    const targets = new Map(data.entries.filter((e) => e.kind === 'url').map((e) => [e.id, e.url]))
    const { setHostingBrowser } = useTabStore.getState()
    for (const t of tabs) {
      if (
        t.type !== 'browser' ||
        !t.hostingEntryId ||
        t.workspaceRef?.kind !== 'local' ||
        t.workspaceRef.path !== root
      )
        continue
      const url = targets.get(t.hostingEntryId)
      if (!url || (t.hostingEntryUrl && t.hostingEntryUrl !== url))
        setHostingBrowser(t.id, { hostingEntryId: undefined, hostingEntryUrl: undefined })
      else if (!t.hostingEntryUrl) setHostingBrowser(t.id, { hostingEntryUrl: url })
    }
  }, [data, tabs, root, generation])
  const entries = data?.entries ?? []
  const registered = new Set(entries.flatMap((e) => (e.kind === 'html' ? [e.path] : [])))
  const paths =
    scan?.paths.filter(
      (path) => !registered.has(path) && path.toLowerCase().includes(filter.toLowerCase()),
    ) ?? []
  const start = (value = '', mode: 'create' | 'html' | 'url' = 'create') =>
    edit({ mode, name: '', value, template: true })
  return (
    <>
      <div className="hosting-actions">
        <button disabled={!data || busy} onClick={() => start()}>
          ＋ 添加页面
        </button>
        <button disabled={busy} onClick={refresh}>
          刷新列表
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {form && data && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const revision = data.revision
            if (form.mode === 'create')
              return void request({
                action: 'create',
                revision,
                path: form.value,
                template: form.template,
              })
            const entry =
              form.mode === 'url'
                ? { kind: 'url' as const, url: form.value, name: form.name }
                : { kind: 'html' as const, path: form.value, name: form.name || undefined }
            void request(
              form.id
                ? { action: 'update', id: form.id, revision, entry }
                : { action: 'register', revision, entry },
            )
          }}
        >
          <select
            aria-label="页面类型"
            value={form.mode}
            disabled={!!form.id}
            onChange={(e) => start('', e.target.value as typeof form.mode)}
          >
            <option value="create">新建 HTML</option>
            <option value="html">登记已有文件</option>
            <option value="url">登记 URL</option>
          </select>
          <input
            required
            aria-label="页面地址"
            placeholder={
              form.mode === 'url' ? 'http://localhost:5173' : '项目相对路径，如 web/demo.html'
            }
            value={form.value}
            onChange={(e) => edit({ ...form, value: e.target.value })}
          />
          {form.mode === 'create' ? (
            <select
              aria-label="初始内容"
              value={form.template ? 'template' : 'blank'}
              onChange={(e) => edit({ ...form, template: e.target.value === 'template' })}
            >
              <option value="template">基础模板</option>
              <option value="blank">空白页面</option>
            </select>
          ) : (
            <input
              required={form.mode === 'url'}
              aria-label="页面名称"
              placeholder="页面名称"
              value={form.name}
              onChange={(e) => edit({ ...form, name: e.target.value })}
            />
          )}
          {form.mode === 'url' && (
            <p>
              完整地址将写入项目清单，请勿包含令牌。
              <br />
              {form.value}
            </p>
          )}
          <div className="hosting-actions">
            <button disabled={busy} type="submit">
              {form.mode === 'create' ? '创建并预览' : '保存登记'}
            </button>
            <button type="button" onClick={() => edit(undefined)}>
              取消
            </button>
          </div>
          {form.id && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void request({ action: 'remove', id: form.id!, revision: data.revision })
              }
            >
              移除登记（保留文件）
            </button>
          )}
        </form>
      )}
      {entries.map((e) => {
        const value = e.kind === 'html' ? e.path : e.url
        const missing = data?.missing.includes(e.id)
        return (
          <div className="hosting-actions" key={e.id}>
            <button
              disabled={missing}
              title={value}
              aria-pressed={
                e.kind === 'html'
                  ? tab?.filePath === root + '/' + value
                  : tab?.hostingEntryId === e.id
              }
              onClick={() => void launch(e)}
            >
              {e.name || value}
              {missing && <small>文件不存在或不可用</small>}
            </button>
            <button
              aria-label={'编辑登记 ' + (e.name || value)}
              onClick={() =>
                edit({ mode: e.kind, value, name: e.name ?? '', id: e.id, template: false })
              }
            >
              编辑
            </button>
          </div>
        )
      })}
      <details open={entries.length === 0}>
        <summary>自动发现 · {scan ? paths.length : '扫描中'}</summary>
        <input placeholder="筛选 HTML" value={filter} onChange={(e) => search(e.target.value)} />
        {paths.map((path) => (
          <div className="hosting-actions" key={path}>
            <button
              aria-pressed={tab?.filePath === root + '/' + path}
              onClick={() => void launch({ kind: 'html', path, id: '' })}
            >
              {path}
            </button>
            <button disabled={!data} onClick={() => start(path, 'html')}>
              登记
            </button>
          </div>
        ))}
        {scan?.truncated && <p>已达到扫描上限，其他页面可手动登记。</p>}
      </details>
      <small>
        本地预览若受跨域限制，可登记开发服务器地址。受保护的应用目录请用专用 Agent 修改。
      </small>
      <h3>项目应用</h3>
    </>
  )
}
