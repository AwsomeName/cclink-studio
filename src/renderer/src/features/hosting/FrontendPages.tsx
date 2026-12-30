import { useEffect, useLayoutEffect, useState, useRef, useId } from 'react'
import { useTabStore } from '../../stores/tab-store'
import { IconRefresh, IconFile, IconGlobe } from '../../components/common/Icons'
import { openLocalFile } from '../local-browse/open-local-path'
import {
  bindFrontendActions,
  type FrontendActions,
} from '../context-actions/domains/frontend-context-actions'
import { PageRow } from './PageRow'
import { PageActions, PageDialog } from './PageDialog'
import type { PageDraft } from './PageForm'
import { useFrontendRows } from './frontend-rows'

export function FrontendPages({ root }: { root: string }) {
  const model = useFrontendRows(root)
  const { pages, rows, describe, launch } = model
  const { data, current, generation, busy, error } = pages
  const tabs = useTabStore((s) => s.tabs)
  const active = useTabStore((s) => s.activeTabId)
  const [form, edit] = useState<PageDraft>()
  const menu = useId()
  const anchor = useRef<HTMLDivElement>(null)
  const close = () => edit(undefined)
  useLayoutEffect(() => {
    anchor.current
      ?.closest('.hosting-sidebar')
      ?.querySelector('.hosting-item[aria-pressed=true]')
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [active, root, data])
  const pin = (path: string) =>
    data && pages.request({ action: 'registerHtml', revision: data.revision, paths: [path] })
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
      const actions: FrontendActions = {}
      if (entry.kind === 'html') {
        if (!id) actions.save = () => pin(entry.path)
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
        <span>{data?.entries.length ?? 0}</span>
        <button
          title="刷新列表"
          aria-label="刷新列表"
          disabled={busy}
          onClick={() => void pages.refresh()}
        >
          <IconRefresh size={14} />
        </button>
        <div className="frontend-add" ref={anchor}>
          <button disabled={!data || busy} popoverTarget={menu}>
            ＋ 添加
          </button>
          <div
            id={menu}
            popover="auto"
            className="hosting-add"
            onClick={(e) => e.currentTarget.hidePopover()}
          >
            <PageActions edit={edit} />
          </div>
        </div>
      </header>
      {form ? (
        <PageDialog draft={form} model={model} close={close} />
      ) : (
        error && <p role="alert">{error}</p>
      )}
      {rows.map((entry) => {
        const { key, name, detail, suffix, selected, missing } = describe(entry)
        const Icon = entry.kind === 'html' ? IconFile : IconGlobe
        return (
          <PageRow key={key} root={root} generation={generation} row={key} name={name}>
            <button
              className="hosting-item"
              data-kind={entry.kind}
              aria-label={name}
              aria-pressed={selected}
              disabled={missing}
              title={missing ? detail + ' · 文件不存在或不可用' : detail}
              onClick={() => void launch(entry)}
            >
              <Icon size={14} />
              <strong>{name}</strong>
              {suffix && <small>{suffix}</small>}
            </button>
            {entry.kind === 'html' && !entry.id && (
              <button
                className="frontend-pin"
                disabled={!data || busy}
                aria-label={'固定 ' + name}
                onClick={() => void pin(entry.path)}
              >
                固定
              </button>
            )}
          </PageRow>
        )
      })}
    </>
  )
}
