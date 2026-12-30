import { useLayoutEffect, useState } from 'react'
import {
  bindFrontendActions,
  type FrontendActions,
} from '../context-actions/domains/frontend-context-actions'
import { CustomAppForm } from '../hosting/CustomAppForm'
import { PageRow } from '../hosting/PageRow'
import { useHostingCatalog } from './HostingPage'
import { openHosting } from './hosting-navigation'
import '../hosting/hosting-sidebar.css'

export function ProjectApps({ root }: { root: string }) {
  const catalog = useHostingCatalog(root)
  const { entries, generation, state, managed, working, notice, send, launch, connected } = catalog
  const [creating, create] = useState(false)
  useLayoutEffect(() =>
    bindFrontendActions((key): FrontendActions | undefined => {
      const entry = entries.find((e) => 'app:' + e.id === key)
      if (!entry) return
      const { id } = entry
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
    }),
  )
  const status = (id: string) =>
    id === 'managed'
      ? managed?.running
        ? '运行中'
        : managed?.cached
          ? '已安装'
          : '待安装'
      : id === 'registered'
        ? connected
          ? '已打开'
          : '仅连接'
        : id === 'legacy'
          ? state?.legacyEnabled
            ? '已启用'
            : '待预览'
          : '自定义应用'
  return (
    <section className="hosting-page project-apps">
      <div>
        <header>
          <h1>项目应用</h1>
          <button disabled={working} onClick={() => void send({ action: 'list' })}>
            刷新列表
          </button>
          <button disabled={working} onClick={() => create(true)}>
            新建自定义应用
          </button>
        </header>
        {creating && <CustomAppForm catalog={catalog} close={() => create(false)} />}
        {working && <p role="status">正在处理管理端，请稍候。</p>}
        {[state?.siteError, state?.error, notice].map(
          (msg, i) =>
            msg && (
              <p role="alert" key={i}>
                {msg}
              </p>
            ),
        )}
        {!!state?.invalid && (
          <p role="alert">已跳过 {state.invalid} 个异常应用，请检查清单和目录。</p>
        )}
        {entries.map((entry) => (
          <PageRow
            key={entry.id}
            root={root}
            generation={generation}
            row={'app:' + entry.id}
            name={entry.name}
          >
            <button
              data-frontend-id={entry.id}
              aria-label={entry.name}
              disabled={working}
              onClick={() => void launch(entry)}
            >
              {entry.name}
              <small>
                {entry.id === state?.pinned ? '默认 · ' : ''}
                {status(entry.id)}
              </small>
            </button>
          </PageRow>
        ))}
      </div>
    </section>
  )
}
