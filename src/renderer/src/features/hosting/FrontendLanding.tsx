import { useChangeStatus } from '../remote-session/project-change'
import { useEffect, useRef, useState } from 'react'
import type { ProjectRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useFrontendRows } from './frontend-rows'
import type { PageDraft } from './PageForm'
import { PageActions, PageDialog } from './PageDialog'
import { frontendTab } from './frontend-tab'
import { openHosting } from '../personal-app/hosting-navigation'

export function FrontendLanding({ root, tabId }: { root: ProjectRef; tabId: string }) {
  const model = useFrontendRows(root)
  const change = useChangeStatus(root.kind === 'remote' ? root : undefined, 'frontend')
  const {
    pages: { data, busy, error, current },
    first,
  } = model
  const [form, edit] = useState<PageDraft>()
  const attempted = useRef(false)
  const active = useTabStore((s) => s.activeTabId === tabId)
  useEffect(() => {
    const store = useTabStore.getState
    const valid = () => current() && store().activeTabId === tabId
    if (!active || attempted.current || !valid() || busy || !data) return
    attempted.current = true
    if (store().tabs.some((t) => t.type !== 'frontend-hosting' && frontendTab(t, root)))
      openHosting(root, 'frontend')
    else if (first && root.kind === 'local') void model.launch(first, valid)
  })
  return (
    <section className="hosting-page hosting-landing">
      {!data ? (
        <p>{error || '正在读取页面…'}</p>
      ) : data.entries.length ? (
        <p>从左侧选择页面</p>
      ) : change?.marker || change?.busy ? (
        <p>{change.message}</p>
      ) : (
        <header>
          {data.writeReason || <PageActions remote={root.kind === 'remote'} edit={edit} />}
        </header>
      )}
      {form && <PageDialog draft={form} model={model} close={() => edit(undefined)} />}
    </section>
  )
}
