import { useEffect, useLayoutEffect, useState } from 'react'
import { useTabStore } from '../../stores/tab-store'
import { IconRefresh } from '../../components/common/Icons'
import { openLocalFile } from '../local-browse/open-local-path'
import { openHosting } from '../personal-app/hosting-navigation'
import {
  bindFrontendActions,
  type FrontendActions,
} from '../context-actions/domains/frontend-context-actions'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../context-actions/context-menu-trigger'
import { CustomAppForm } from './CustomAppForm'
import { PageForm, blankDraft, type PageDraft } from './PageForm'
import { useFrontendRows } from './frontend-rows'

export function FrontendPages({ root }: { root: string }) {
  const model = useFrontendRows(root)
  const { pages, catalog, rows, describe, launch } = model
  const { data, current, generation, scan, busy, error, scanError } = pages
  const { state, managed, working, notice, send } = catalog
  const tabs = useTabStore((s) => s.tabs)
  const [expanded, expand] = useState(false)
  const [form, edit] = useState<PageDraft | 'custom' | 'add'>()
  const close = () => edit(undefined)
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

  useLayoutEffect(() =>
    bindFrontendActions((key): FrontendActions | undefined => {
      const entry = rows.find((e) => describe(e).key === key)
      if (!entry || !current()) return
      const { id } = entry
      if (entry.kind === 'app') {
        const pin = () => send({ action: 'pin', target: id === state?.pinned ? null : id })
        const actions: FrontendActions = id === state?.pinned ? { unpin: pin } : { pin }
        if (id === 'managed' || id === 'registered') {
          actions.backend = () => openHosting(root, { platform: 'local-service', service: id })
          if (id === 'managed' && managed)
            actions.details = () =>
              window.alert(
                [
                  managed.name + ' · v' + managed.version,
                  managed.publisher,
                  '数据目录　' + managed.dataPath,
                ].join('\n'),
              )
        } else actions.open = () => launch(entry)
        return actions
      }
      const actions: FrontendActions = {}
      if (entry.kind === 'html') {
        const path = root + '/' + entry.path
        actions.source = () =>
          openLocalFile(path, { workspaceOnly: true, restoreHtmlView: 'editor', current })
        actions.reveal = () =>
          window.cclinkStudio.fs.revealPath({ workspacePath: root, targetPath: path })
      }
      if (id && data) {
        actions[entry.kind === 'url' ? 'edit' : 'rename'] = () =>
          edit({
            mode: entry.kind,
            value: entry.kind === 'url' ? entry.url : entry.path,
            name: entry.name ?? '',
            id,
            template: false,
          })
        actions.remove = async () => {
          if (await pages.request({ action: 'remove', id, revision: data.revision })) close()
        }
      }
      return actions
    }),
  )
  return (
    <>
      <header className="hosting-heading">
        <strong>前端页面</strong>
        <span>{rows.length}</span>
        <button
          title="刷新列表"
          aria-label="刷新列表"
          disabled={busy || working}
          onClick={() => {
            void pages.refresh()
            void send({ action: 'list' })
          }}
        >
          <IconRefresh size={14} />
        </button>
        <button aria-expanded={!!form} onClick={() => edit(form ? undefined : 'add')}>
          ＋ 添加
        </button>
      </header>
      {form === 'add' && (
        <div className="hosting-add">
          <button disabled={!data} onClick={() => edit(blankDraft('create'))}>
            新建 HTML
          </button>
          <button disabled={!data} onClick={() => edit(blankDraft('url'))}>
            添加网址
          </button>
          <button onClick={() => edit('custom')}>新建自定义应用</button>
          <button disabled={!data} onClick={() => edit(blankDraft('html'))}>
            选择已有 HTML
          </button>
        </div>
      )}
      {form === 'custom' && <CustomAppForm catalog={catalog} close={close} />}
      {typeof form === 'object' && data && (
        <PageForm
          key={form.id ?? form.mode}
          initial={form}
          data={data}
          model={model}
          close={close}
        />
      )}
      {working && <p role="status">正在处理管理端，请稍候。</p>}
      {[error, scanError, state?.siteError, state?.error, notice].map(
        (msg, i) =>
          msg && (
            <p role="alert" key={i}>
              {msg}
            </p>
          ),
      )}
      {!!state?.invalid && (
        <p role="alert">已跳过 {state.invalid} 个异常前端，请检查前端清单和目录。</p>
      )}
      {rows.slice(0, expanded ? undefined : 20).map((entry) => {
        const { key, name, badge, selected, detail, missing } = describe(entry)
        const target = { kind: 'frontend-page' as const, workspaceKey: root, generation, row: key }
        const show = (element: HTMLElement) =>
          useContextMenuStore.getState().show(buildKeyboardContextMenuInput(target, element))
        return (
          <div
            className="hosting-row"
            key={key}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              useContextMenuStore.getState().show({
                target,
                x: e.clientX,
                y: e.clientY,
                focusReturn: e.currentTarget.querySelector('button'),
              })
            }}
            onKeyDown={(e) => {
              if (isContextMenuKeyboardEvent(e.nativeEvent)) {
                e.preventDefault()
                e.stopPropagation()
                show(e.target as HTMLElement)
              }
            }}
          >
            <button
              className="hosting-item"
              data-frontend-id={entry.kind === 'app' ? entry.id : undefined}
              aria-label={name}
              aria-pressed={selected}
              disabled={missing || working}
              title={detail}
              onClick={() => void launch(entry)}
            >
              <span>
                <strong>{name}</strong>
                <em>{badge}</em>
              </span>
              <small>{missing ? '文件不存在或不可用' : detail}</small>
            </button>
            <button
              className="hosting-more"
              aria-label={'更多操作 ' + name}
              onClick={(e) => show(e.currentTarget)}
            >
              ···
            </button>
          </div>
        )
      })}
      {!expanded && rows.length > 20 && (
        <button onClick={() => expand(true)}>显示其余 {rows.length - 20} 个</button>
      )}
      {scan?.truncated && <p>已达到扫描上限，其他页面可手动添加。</p>}
    </>
  )
}
