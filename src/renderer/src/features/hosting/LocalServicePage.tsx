import { useState } from 'react'
import type { FrontendStatus } from '@shared/ipc/personal-app'
import { useCustomNavigation } from '../personal-app/custom-navigation'
import { legacyApp, openHosting } from '../personal-app/hosting-navigation'
import { ProjectTasksPanel } from '../personal-app/ProjectTasksPanel'
import { IconCube } from '../../components/common/Icons'

import { useHostingCatalog } from '../personal-app/HostingPage'
import { openRegisteredSite } from '../personal-app/RegisteredApplication'
import type { LocalService } from '@shared/backend-hosting'
import { useLocalServices, checklistStatus } from './local-services'
import { useBackendTitle } from './backend-title'
import { IconRefresh } from '../../components/common/Icons'

export function LocalServicePage({ root, service }: { root: string; service?: LocalService }) {
  const { generation, state, managed, site, busy, working, message, notice, send, control } =
    useHostingCatalog(root)
  const [taskRefresh, refreshTasks] = useState(0)
  const rows = useLocalServices(root)
  const item = service ? rows.find((r) => r.id === service) : rows[0]
  const nav = useCustomNavigation((s) => s.current)
  useBackendTitle(root, item?.name)
  return (
    <section className="hosting-page" aria-label={item?.name ?? '本机服务'}>
      <div>
        <header>
          <h1>{item?.name ?? '本机服务'}</h1>
          <button
            disabled={busy || working}
            onClick={() => {
              if (item?.id === 'tasks') refreshTasks((n) => n + 1)
              if (
                item?.id === 'checklist' &&
                nav?.root === root &&
                nav.generation === generation &&
                !nav.busy
              )
                void nav.serviceAction('refresh')
              void send({ action: 'list' })
            }}
          >
            <IconRefresh size={14} />
            重新检查
          </button>
        </header>
        {working && <p role="status">正在处理管理端，请稍候。</p>}
        {(notice || state?.error) && <p role="alert">{notice || state?.error}</p>}
        {state?.siteError && <p role="alert">{state.siteError}</p>}
        {!item && <p>{state ? '该服务不可用，请从左侧选择' : '正在核对项目…'}</p>}
        {item?.id === 'managed' && managed && (
          <article className="hosting-managed">
            <div>
              <strong>{item.status}</strong>
              <details>
                <summary>详情</summary>
                <p>
                  {managed.publisher} · v{managed.version} · {Math.ceil(managed.bytes / 1048576)}{' '}
                  MiB · Node 22 + SQLite
                </p>
                <p>仅限本机，禁用邮箱和云端。首次启动创建独立数据库和管理员。</p>
                <p>数据目录　{managed.dataPath}</p>
              </details>
              <label className="hosting-keep">
                <input
                  type="checkbox"
                  checked={managed.keepAlive}
                  disabled={working || busy}
                  onChange={(e) => {
                    message('')
                    void send({
                      action: 'setSiteKeepAlive',
                      generation: managed.generation,
                      revision: managed.revision,
                      keepAlive: e.currentTarget.checked,
                    })
                  }}
                />
                切换项目后保留
              </label>
              <p>
                {managed.keepAlive
                  ? '切走后仍占用本机资源，需切回本项目管理。'
                  : '默认随项目停止。开启后切走仍占用本机资源，需切回本项目管理。'}
                切走时清除登录和看板授权，关闭项目或退出 Studio 时停止。
              </p>
              <details>
                <summary>依赖与运行记录</summary>
                <p>关联应用及任务　{['原版管理端', ...managed.dependents].join('、')}</p>
                {managed.events.length ? (
                  managed.events.map(({ at, message }, index) => (
                    <p key={at + ':' + index}>
                      <time>{new Date(at).toLocaleString()}</time>　{message}
                    </p>
                  ))
                ) : (
                  <p>本次会话暂无启停记录。</p>
                )}
              </details>
            </div>
            <button
              disabled={working || busy}
              onClick={() => void control(managed.running ? 'stop' : 'start')}
            >
              {working
                ? '处理中…'
                : managed.running
                  ? '停止管理端'
                  : managed.cached
                    ? '启动服务'
                    : '安装并启动'}
            </button>
          </article>
        )}
        {item?.id === 'registered' && site && (
          <article>
            <div>
              <strong>{item.status}</strong>
              <p>v{site.application.version} · 系统管理 · 仅连接</p>
            </div>
            <button onClick={() => openRegisteredSite(site)}>前往应用</button>
          </article>
        )}
        {item?.id === 'checklist' && (
          <Checklist root={root} generation={generation} state={state} />
        )}
        {item?.id === 'tasks' && (
          <ProjectTasksPanel
            key={root + generation}
            root={root}
            generation={generation}
            refresh={taskRefresh}
          />
        )}
      </div>
    </section>
  )
}
function Checklist({
  root,
  generation,
  state,
}: {
  root: string
  generation: number
  state?: FrontendStatus
}) {
  const [details, expand] = useState(false)
  const nav = useCustomNavigation((s) => s.current)
  const active = nav?.root === root && nav.generation === generation ? nav : undefined
  const svc = active?.state.service
  const legacy = () => openHosting(root, legacyApp)
  const command = async () => {
    if (!active || !svc || active.busy) return
    if (
      svc.running &&
      !window.confirm('停止发版测试清单？项目自定义应用将无法继续读取清单，保留本机数据。')
    )
      return
    if (
      !svc.running &&
      !window.confirm(
        '启动独立只读清单？将校验运行包并使用本项目独立数据库，不访问原管理端或邮箱。',
      )
    )
      return
    if (active === useCustomNavigation.getState().current)
      await active.serviceAction(svc.running ? 'stopService' : 'startService')
  }
  return (
    <>
      {svc && active ? (
        <>
          <article>
            <IconCube size={20} />
            <div>
              <strong>发版测试清单</strong>
              <p>独立只读服务 · {svc.granted ? '已授权' : '未授权'} · 切换项目时停止</p>
            </div>
            <span className={svc.running ? 'online' : ''}>{checklistStatus(svc)}</span>
            <button onClick={() => expand(!details)}>详情</button>
            {svc.running || active.state.mode === 'live' ? (
              <button
                disabled={active.busy || (!svc.running && !!active.state.changed)}
                onClick={() => void command()}
              >
                {svc.running ? '停止' : '启动'}
              </button>
            ) : (
              <button onClick={legacy}>预览并确认</button>
            )}
          </article>
          {details && (
            <article>
              <div>
                {svc.publisher} · v1.0.0 · {Math.ceil(svc.size / 1048576)} MiB
                <p>只供项目自定义应用读取测试项。不会启动原版管理端。</p>
              </div>
              <button onClick={legacy}>管理授权</button>
            </article>
          )}
          {(svc.error || active.state.error) && (
            <p role="alert">{svc.error || active.state.error}</p>
          )}
        </>
      ) : active?.state.serviceError ? (
        <p role="alert">{active.state.serviceError}</p>
      ) : state?.checklistDeclared ? (
        <article>
          <div>
            发版测试清单 · 待核验<p>打开关联应用核对后台声明和签名。不会执行仓库脚本。</p>
          </div>
          <button onClick={legacy}>预览应用</button>
        </article>
      ) : (
        <p>待核验</p>
      )}
    </>
  )
}
