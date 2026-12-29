import { useState } from 'react'
import type { FrontendStatus } from '@shared/ipc/personal-app'
import { useCustomNavigation } from '../personal-app/custom-navigation'
import { legacyApp, openHosting } from '../personal-app/hosting-navigation'
import { ProjectTasksPanel } from '../personal-app/ProjectTasksPanel'
import { IconCube } from '../../components/common/Icons'

import { useHostingCatalog, HostingCatalogFrame } from '../personal-app/HostingPage'

export function LocalServicePage({ root }: { root: string }) {
  const catalog = useHostingCatalog(root)
  const { generation, state, managed, site, busy, working, message, send, control } = catalog
  const [taskRefresh, refreshTasks] = useState(0)
  return (
    <HostingCatalogFrame
      catalog={catalog}
      title="后台管理"
      section="后端"
      heading="后台服务"
      description="只显示当前项目的服务和任务。"
      onRefresh={() => refreshTasks((n) => n + 1)}
      managedTitle="管理后台 API"
      managedDetails={
        managed && (
          <>
            {' '}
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
          </>
        )
      }
      managedActions={
        managed && (
          <>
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
          </>
        )
      }
      siteActions={<button onClick={() => openHosting(root, 'apps')}>前往应用</button>}
    >
      <ChecklistAndTasks
        root={root}
        generation={generation}
        state={state}
        taskRefresh={taskRefresh}
        hasSite={!!site}
      />
    </HostingCatalogFrame>
  )
}

function ChecklistAndTasks({
  root,
  generation,
  state,
  taskRefresh,
  hasSite,
}: {
  root: string
  generation: number
  state?: FrontendStatus
  taskRefresh: number
  hasSite: boolean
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
            <span className={svc.running ? 'online' : ''}>
              {svc.running ? '运行中' : svc.phase ? '准备中' : svc.cached ? '已停止' : '未安装'}
            </span>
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
      ) : !active && state?.checklistDeclared ? (
        <article>
          <div>
            发版测试清单 · 待核验<p>打开关联应用核对后台声明和签名。不会执行仓库脚本。</p>
          </div>
          <button onClick={legacy}>预览应用</button>
        </article>
      ) : (
        !hasSite && !state?.managed && <p>{state ? '暂无可用的托管服务。' : '正在核对项目…'}</p>
      )}
      <ProjectTasksPanel
        key={root + generation}
        root={root}
        generation={generation}
        refresh={taskRefresh}
      />
    </>
  )
}
