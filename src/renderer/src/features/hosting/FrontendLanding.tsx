import { useEffect, useRef, useState } from 'react'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { blankDraft, PageForm, type PageDraft } from './PageForm'
import { useFrontendRows } from './frontend-rows'
import { frontendTab } from './frontend-tab'

export function FrontendLanding({
  root,
  tabId,
  autoOpen = true,
}: {
  root: string
  tabId: string
  autoOpen?: boolean
}) {
  const model = useFrontendRows(root)
  const { pages, catalog, first, rows, launch } = model
  const { data, scan, scanError, error, current } = pages
  const [form, edit] = useState<PageDraft>()
  const attempted = useRef(false)
  const active = useTabStore((s) => s.activeTabId === tabId)
  const loading = !catalog.state || (!data && !error) || (!first && !scan && !scanError)
  useEffect(() => {
    if (!active || !current()) return
    const ui = useUIStore.getState()
    if (ui.activePanel !== 'frontend-hosting') ui.showPanel('frontend-hosting', 'user')
  }, [active, tabId])
  useEffect(() => {
    const store = useTabStore.getState
    const valid = () => current() && store().activeTabId === tabId
    if (!autoOpen || attempted.current || !valid() || loading || pages.busy || catalog.busy) return
    attempted.current = true
    if (!first) return
    void launch(first, valid).then(() => {
      const opened = store().getActiveTab()
      if (current() && opened && opened.id !== tabId && frontendTab(opened, root))
        store().closeTab(tabId)
    })
  })
  return (
    <section className="hosting-page hosting-landing">
      {loading ? (
        <p>正在读取页面…</p>
      ) : rows.length || !data ? (
        <p>从左侧选择页面</p>
      ) : form ? (
        <PageForm initial={form} model={model} data={data} close={() => edit(undefined)} />
      ) : (
        <header>
          <button className="primary" onClick={() => edit(blankDraft('create'))}>
            新建 HTML
          </button>
          <button onClick={() => edit(blankDraft('url'))}>添加网址</button>
        </header>
      )}
      {catalog.notice && <p role="alert">{catalog.notice}</p>}
    </section>
  )
}
