import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTabStore, useWorkspaceStore } from '../../stores'
import { CreateCapability } from '../../components/activity-bar/create-capability'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { useCapabilitySlot } from './use-capability-slot'
import {
  chooseHome,
  homeNavigation,
  reconnectHome,
  openCapability,
  refresh,
  useCapabilities,
  useHomeSupported,
  useCanCreateCapability,
} from './custom-capability-store'
import type { Page } from './capability-projection'

export function CapabilityMore({
  id,
  surface,
  pinned = false,
}: {
  id: string
  surface: 'directory' | 'page' | 'home'
  pinned?: boolean
}) {
  const generation = useWorkspaceStore((s) => s.generation)
  const show = useContextMenuStore((s) => s.show)
  return (
    <button
      type="button"
      title="更多操作"
      aria-label="更多操作"
      onClick={(e) => {
        const el = e.currentTarget
        const box = el.getBoundingClientRect()
        show({
          target: {
            kind: 'activity',
            activityId: 'custom-html:' + id,
            capability: { generation, pinned, panel: false, surface },
          },
          x: box.left,
          y: box.bottom,
          focusReturn: el,
        })
      }}
    >
      ⋯
    </button>
  )
}

export function CapabilityHomeSettings() {
  const supported = useHomeSupported()
  const { root, items, homeId, focusHome, savingHome, warning, homeError, pages, offline } =
    useCapabilities()
  const canCreate = useCanCreateCapability()
  const [create, setCreate] = useState(false)
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!focusHome || !section.current) return
    const el = section.current
    el.scrollIntoView({ block: 'center' })
    el.focus({ preventScroll: true })
    useCapabilities.setState({ focusHome: false })
  }, [focusHome, root])
  if (!supported || !root) return null
  const remote = root.kind === 'remote'
  const noAgent = remote && !canCreate
  return (
    <section
      ref={section}
      tabIndex={-1}
      className="workspace-settings-group cc-panel cc-home-settings"
      aria-label="项目首页"
    >
      <div className="workspace-settings-card-head">
        <h3>项目首页</h3>
        <span className="muted">{remote ? '保存在本机，不改远端' : '仅对当前项目、本机生效'}</span>
      </div>
      {homeId === undefined ? (
        <p>正在读取首页设置…</p>
      ) : (
        <>
          <div className="cc-home-option" data-current={!homeId && !homeError}>
            <div>
              <b>⌂ 默认首页（STUDIO_HOME.md）</b>
              <small>项目概览、开发计划与研发文档入口</small>
            </div>
            {!homeId && !homeError ? (
              <strong>当前</strong>
            ) : (
              <button disabled={savingHome} onClick={() => void chooseHome(null, true)}>
                设为首页
              </button>
            )}
          </div>
          {items.map((item) => {
            const detail = pages[item.id]?.detail
            const status = detail?.status ?? item.status
            const blocked = status === 'invalid' || status === 'unsupported-version'
            const review = status === 'untrusted' || status === 'changed'
            return (
              <div key={item.id} className="cc-home-option" data-current={homeId === item.id}>
                <div>
                  <b>◇ {item.name}</b>{' '}
                  <span>
                    {pages[item.id]?.view?.error
                      ? '运行出错'
                      : {
                          ready: '已信任',
                          changed: '定义已变更',
                          unchecked: '待核验',
                          untrusted: '未信任',
                          invalid: '定义不可用',
                          'unsupported-version': '版本不支持',
                        }[status]}
                  </span>
                  <small>{item.reason || item.description || 'HTML 自定义能力'}</small>
                </div>
                {homeId === item.id ? (
                  <strong>当前</strong>
                ) : (
                  <button
                    className={review ? '' : 'cc-primary'}
                    disabled={blocked || savingHome || offline}
                    onClick={() => void chooseHome(item.id, true)}
                  >
                    {review ? '信任并设为首页' : '设为首页'}
                  </button>
                )}
              </div>
            )
          })}
          {homeId && !items.some((t) => t.id === homeId) && (
            <p>当前首页 · {homeId}（未在列表中找到）</p>
          )}
          {!items.length && <p>当前项目尚未列出自定义能力。</p>}
          <div className="cc-row">
            <button disabled={savingHome || noAgent} onClick={() => setCreate(true)}>
              + 新建能力作首页
            </button>
            {noAgent && (
              <small>
                {offline ? '远程未连接' : '远端 Agent 不可用，暂不能新建，已有能力仍可设为首页'}
              </small>
            )}
          </div>
        </>
      )}
      {(homeError || warning) && <p role="alert">{homeError || warning}</p>}
      {create && (
        <CreateCapability
          asHome
          root={root}
          names={items.map((i) => i.name)}
          initial=""
          close={() => setCreate(false)}
        />
      )}
    </section>
  )
}

export function homeProblem(page?: Page) {
  const detail = page?.detail
  if (page?.view?.error || page?.view?.main === 'error') return '运行出错'
  if (!detail && page?.notice) {
    if (/文件不存在|ENOENT/.test(page.notice)) return '的定义文件已移除'
    return (
      '读取失败（' +
      page.notice.replace(/^Error invoking remote method .*?: (?:Error: )?/, '') +
      '）'
    )
  }
  if (!detail) return
  if (detail.status === 'untrusted') return '尚未信任'
  if (detail.status === 'changed' && page?.view?.main !== 'ready') return '定义已变更'
  if (detail.status === 'invalid' || detail.status === 'unsupported-version')
    return detail.reason || '定义不可用'
  if (!page.view) return page.notice
}

export function CapabilityHome({ visible, children }: { visible: boolean; children: ReactNode }) {
  const supported = useHomeSupported()
  const active = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const { root, homeId, homeError, temporaryDefault, pages, offline } = useCapabilities()
  const id = homeId ?? ''
  const page = pages[id]
  const detail = page?.detail
  const focused = useTabStore(
    (s) => !s.activeTabId || s.tabs.find((t) => t.id === s.activeTabId)?.type === 'workspace-home',
  )
  const remote = root?.kind === 'remote'
  const disconnected = remote && (offline || !!page?.view?.offlineAsOf)
  const problem = homeProblem(page)
  // Connection and view notifications arrive separately. Do not detach a live slot
  // while waiting for the last-read timestamp.
  const view = page?.view
  const loaded = !!detail && view?.main === 'ready'
  const ready =
    visible &&
    focused &&
    supported &&
    root === active &&
    !temporaryDefault &&
    !problem &&
    !homeError &&
    loaded
  const slot = useCapabilitySlot(id, 'main', ready)
  useEffect(() => {
    if (
      visible &&
      supported &&
      root === active &&
      id &&
      !temporaryDefault &&
      !useCapabilities.getState().pages[id]?.detail
    )
      void refresh(id)
  }, [visible, supported, root, active, id, temporaryDefault])
  const loading = (
    <div className="cc-home-loading" role="status" aria-busy="true">
      正在加载项目首页…
    </div>
  )
  if (!supported) return children
  if (root !== active || homeId === undefined) return loading
  if (!id && !homeError) return children
  const name = detail?.name ?? id
  if (!temporaryDefault && remote && (homeError || (disconnected && !loaded)))
    return (
      <div className="cc-panel cc-home-loading" role="status">
        <div>
          <h3>远程未连接</h3>
          <p>{homeError || '连接后将自动核对并恢复项目首页。'}</p>
          <div className="cc-row">
            <button className="cc-primary" onClick={() => void reconnectHome()}>
              重新连接
            </button>
            <button onClick={() => homeNavigation(true)}>项目首页设置</button>
          </div>
        </div>
      </div>
    )
  if (temporaryDefault || problem || homeError)
    return (
      <>
        <div className="cc-panel cc-notice cc-row" role="status">
          {temporaryDefault ? (
            <>
              正在临时查看默认首页
              <button onClick={() => useCapabilities.setState({ temporaryDefault: false })}>
                返回「{name}」
              </button>
            </>
          ) : (
            <>
              <strong>
                {homeError ||
                  '首页能力「' + name + '」' + problem + '，暂显示默认首页。首页设置已保留。'}
              </strong>
              {detail && ['changed', 'untrusted'].includes(detail.status) && (
                <button onClick={() => void chooseHome(id)}>查看并信任</button>
              )}
              {detail && page.view?.error && (
                <button onClick={() => openCapability(root, detail)}>查看错误</button>
              )}
              <button onClick={() => homeNavigation(true)}>项目首页设置</button>
            </>
          )}
          {(id || homeError) && <button onClick={() => void chooseHome(null)}>恢复默认首页</button>}
        </div>
        {children}
      </>
    )
  if (!loaded) return loading
  return (
    <section className="cc-main cc-panel cc-home">
      <header className="cc-row">
        <strong>
          ◇ {name}　<small>项目首页</small>
        </strong>
        {remote && <small>远端只读</small>}
        <button
          disabled={disconnected}
          className="cc-primary"
          onClick={() => openCapability(root, detail, false, 'work')}
        >
          用它工作
        </button>
        <CapabilityMore id={id} surface="home" />
      </header>
      {view.preview && <div className="cc-notice">仅本机预览，远端未改变</div>}
      {view.offlineAsOf && (
        <div className="cc-notice cc-row">
          离线，内容截至{' '}
          {new Date(view.offlineAsOf).toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })}
          。重连前无法发消息或打开远端文件。
          <button onClick={() => void reconnectHome()}>重新连接</button>
          <button onClick={() => homeNavigation(true)}>项目首页设置</button>
        </div>
      )}
      {!disconnected && detail.status === 'changed' && (
        <div className="cc-notice">
          定义已变更，继续显示已信任的旧版。
          <button onClick={() => void chooseHome(id)}>查看并信任新版</button>
        </div>
      )}
      {ready ? <div className="cc-slot" ref={slot} /> : <p>聚焦此栏以查看页面</p>}
    </section>
  )
}
