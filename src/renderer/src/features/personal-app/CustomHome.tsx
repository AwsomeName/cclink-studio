import { useState, useRef, useCallback, useEffect } from 'react'
import type { CustomRequest, CustomStatus } from '@shared/ipc/personal-app'
import { useCustomNavigation } from './custom-navigation'
import { GuestSlot } from './PersonalAppHome'
import { hideCustomizer, showCustomizer } from './SpaceAgentPanel'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { projectRequest } from './ProjectAppControls'
import { useFsStore } from '../../stores/fs-store'
import { WorkspaceHomeToolbar } from '../workspace-open/WorkspaceHomeToolbar'
import { legacyApp, openHosting } from './hosting-navigation'
import './custom-space.css'

type Action = Exclude<
  CustomRequest['action'],
  | `project${string}`
  | `application${string}`
  | 'create'
  | 'customize'
  | 'bounds'
  | 'close'
  | 'stopEdit'
>
export function CustomHome({
  root,
  tabId,
  visible,
  review = false,
}: {
  review?: boolean
  root: string
  tabId: string
  visible: boolean
}) {
  const generation = useWorkspaceStore((s) => s.generation)
  const [initialAction] = useState<'open' | 'reviewProject'>(review ? 'reviewProject' : 'open')
  const [binding] = useState(() => ({ workspacePath: root, instance: crypto.randomUUID() }))
  const [state, set] = useState<CustomStatus>()
  const latest = useRef<CustomStatus>({})
  const epoch = useRef(0)
  const [starting, start] = useState(false)
  const [busy, wait] = useState(false)
  const ref = { kind: 'local' as const, path: root }
  const [settings, setSettings] = useState(false)
  const show = useCallback(() => {
    setSettings(false)
    openHosting(root, legacyApp)
  }, [root])
  const leave = useCallback(() => {
    if (useTabStore.getState().activeTabId === tabId) openHosting(root, 'apps', { autoOpen: false })
    useTabStore.getState().closeTab(tabId)
  }, [root, tabId])
  const run = useCallback(
    async (action: Action, page?: string) => {
      if (
        (action === 'default' || action === 'revoke') &&
        !window.confirm(
          '停用项目应用？将停止此应用的独立清单服务并撤销访问。保留文件、资料、Git 历史和源码保护。',
        )
      )
        return
      const now = ++epoch.current
      if (action === 'startService') start(true)
      if (action !== 'check') wait(true)
      const api = window.cclinkStudio.personalApp
      try {
        const request: CustomRequest =
          action === 'route'
            ? { ...binding, action, page: page! }
            : action === 'startService' ||
                action === 'grantService' ||
                action === 'stopService' ||
                action === 'denyService'
              ? {
                  ...binding,
                  action,
                  digest: latest.current.digest!,
                  serviceHash: latest.current.service!.hash,
                }
              : action === 'apply'
                ? { ...binding, action, digest: latest.current.digest! }
                : { ...binding, action }
        let next = await api.workspace(request)
        if (now !== epoch.current) return
        // Opening an unapproved version shows the isolated preview, never a blank home.
        if (action === 'open' && next.mode === 'default' && next.exists && next.git && !next.error)
          next = await api.workspace({ ...binding, action: 'preview' })
        if (now !== epoch.current) return
        latest.current = next
        set(next)
        if (
          !next.error &&
          next.mode === 'default' &&
          !next.enabled &&
          (action === 'default' || action === 'revoke' || action === 'cancel')
        ) {
          hideCustomizer(binding.instance)
          if (next.project) {
            if (action === 'cancel') await projectRequest(root, 'projectDismiss').catch(() => {})
            if (now !== epoch.current) return
            await useWorkspaceStore.getState().refreshSettings()
          }
          if (now === epoch.current) leave()
          return
        }
        if (
          next.project &&
          (action === 'apply' || action === 'startService') &&
          next.enabled &&
          next.mode === 'live'
        ) {
          await useWorkspaceStore.getState().refreshSettings()
          if (now !== epoch.current) return
        }
        if (action === 'seed') void useFsStore.getState().refreshWorkspace()
        if (action === 'default' || action === 'revoke' || !next.git)
          hideCustomizer(binding.instance)
        if ((action === 'preview' || action === 'grantService') && !next.error) setSettings(false)
        const fresh = action === 'open' && useCustomNavigation.getState().first === root
        if (fresh) useCustomNavigation.setState({ first: undefined })
        if (
          !next.error &&
          (action === 'enableEditor' ||
            ((fresh || action === 'seed' || action === 'apply') && next.mode === 'live'))
        ) {
          if (action !== 'enableEditor') {
            const allowed = await api.workspace({ ...binding, action: 'enableEditor' })
            if (now !== epoch.current || allowed.error) return
          }
          if (action === 'enableEditor') setSettings(false)
          if (useTabStore.getState().activeTabId === tabId)
            showCustomizer({ ...binding, custom: true, preview: show })
        }
      } catch {
        if (now === epoch.current) set({ ...latest.current, error: '空间暂不可用，请重新打开。' })
      } finally {
        if (now === epoch.current) {
          wait(false)
          start(false)
        }
      }
    },
    [binding, root, leave, show, tabId],
  )
  const started = useRef(false)
  useEffect(() => {
    if (visible && !started.current) {
      started.current = true
      void run(initialAction)
    }
  }, [initialAction, run, visible])
  useEffect(() => {
    return () => {
      started.current = false
      epoch.current++
      hideCustomizer(binding.instance)
      if (useCustomNavigation.getState().current?.instance === binding.instance)
        useCustomNavigation.setState({ current: undefined })
      void window.cclinkStudio.personalApp
        .workspace({ ...binding, action: 'close' })
        .catch(() => {})
    }
  }, [binding])
  useEffect(() => {
    if (!starting) return
    let cancelled = false
    const timer = setInterval(() => {
      void window.cclinkStudio.personalApp
        .workspace({ ...binding, action: 'serviceProgress' })
        .then((next) => {
          if (!cancelled && next.service?.phase)
            set((current) => ({ ...current, service: next.service }))
        })
        .catch(() => {})
    }, 250)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [starting, binding])
  useEffect(() => {
    if (!state || busy || (!state.mode && state.error)) return
    const timer = setTimeout(() => void run('check'), 550)
    return () => clearTimeout(timer)
  }, [state, busy, run])
  useEffect(() => {
    if (!state?.mode) return
    const store = useTabStore.getState()
    if (!!store.tabs.find((tab) => tab.id === tabId)?.dirty !== !!state.dirty)
      store.updateTabDirty(tabId, !!state.dirty)
  }, [tabId, state?.mode, state?.dirty])
  useEffect(() => {
    if (state)
      useCustomNavigation.setState({
        current: {
          root,
          instance: binding.instance,
          generation,
          busy,
          serviceAction: run,
          state,
          go: (page) => void run('route', page),
        },
      })
  }, [state, root, run, binding.instance, generation, busy])
  useEffect(() => {
    if (!visible) hideCustomizer(binding.instance)
  }, [visible, binding.instance])
  if (!visible) return null
  if (!state)
    return (
      <div className="personal-app-panel">
        {!settings && <WorkspaceHomeToolbar root={root} busy reread={() => run('refresh')} />}
        正在打开项目自定义应用…
      </div>
    )
  const name = root.split('/').at(-1)
  const preview = state.mode === 'preview'
  const source = () =>
    useTabStore.getState().openTab({
      type: 'editor',
      title: 'App.tsx',
      icon: '</>',
      filePath: root + '/应用/App.tsx',
      workspaceRef: ref,
    })
  const action = (label: string, k: Action, primary = false, disabled = false) => (
    <button
      type="button"
      disabled={busy || disabled}
      className={primary ? 'primary' : ''}
      onClick={() => void run(k)}
    >
      {label}
    </button>
  )
  const svc = state.service
  const pending =
    starting && svc?.phase ? (
      <>
        <span role="status">
          {
            {
              download: '正在下载运行包 ' + Math.floor((svc.received * 100) / svc.size) + '%',
              verify: '正在校验运行包',
              start: '正在启动服务',
            }[svc.phase]
          }
        </span>
        <button
          onClick={() =>
            void window.cclinkStudio.personalApp.workspace({ ...binding, action: 'cancelService' })
          }
        >
          取消启动
        </button>
      </>
    ) : null
  const serviceRow = svc ? (
    <div className="space-row">
      <div>
        <strong>
          发版测试清单 · {svc.running ? '运行中' : svc.cached ? '已缓存' : '首次启动自动下载'}
        </strong>
        <p>
          {svc.publisher} · v1.0.0 · {Math.ceil(svc.size / 1048576)} MiB · 发布签名有效
        </p>
        <p>
          {svc.granted
            ? '已授权此版本只读 · 停止后撤销'
            : svc.running
              ? '页面未授权，仅可申请读取编号、测试项名称和模块。'
              : '仅使用空间独立数据库，禁止联网。关闭空间自动停止。'}
        </p>
        {svc.error && <p role="alert">{svc.error}</p>}
      </div>
      <div className="space-buttons">
        {pending ??
          (svc.running ? (
            <>
              {svc.granted
                ? action('撤销页面访问', 'denyService')
                : action(
                    '允许读取本地清单',
                    'grantService',
                    true,
                    !!state.changed || !!state.requested?.length || preview,
                  )}
              {action('停止服务', 'stopService')}
            </>
          ) : (
            action(
              preview ? '启用空间并启动' : '启动服务',
              'startService',
              true,
              !!state.changed || !!state.requested?.length || (!preview && state.mode !== 'live'),
            )
          ))}
      </div>
    </div>
  ) : state.serviceError ? (
    <p role="alert">{state.serviceError}</p>
  ) : null
  const openSettings = () => setSettings(true)
  const git = (
    <div className="custom-origin">
      <span>
        {state.git ? '本地 Git · ' + (state.branch || 'main') : '请恢复本地 Git'}{' '}
        {state.head?.slice(0, 9) || (state.origin ? '空仓库 · 尚无本地提交' : '')}
      </span>
      {state.origin ? (
        <>
          <span>origin　{state.origin}</span>
          <button onClick={() => void navigator.clipboard.writeText(state.origin!)}>
            复制地址
          </button>
        </>
      ) : (
        <span>未连接远端</span>
      )}
    </div>
  )
  return (
    <section
      className={'personal-app-panel custom-home' + (settings ? ' space-settings' : '')}
      aria-label={settings ? '个性化设置' : '项目自定义应用'}
    >
      {!settings && (
        <WorkspaceHomeToolbar
          root={root}
          busy={busy}
          dirty={state.dirty}
          reread={() => run('refresh')}
          status={
            state.mode === 'live' && (
              <span className="custom-status">
                <span>
                  {state.changed
                    ? '源码有变化，当前仍使用上一版'
                    : state.dirty
                      ? '有未保存的表单'
                      : svc?.running
                        ? svc.granted
                          ? '清单运行中 · 只读'
                          : '清单运行中 · 页面未授权'
                        : (svc?.error ?? '正在使用本地 Git 代码')}
                </span>
                {state.changed && action('预览修改', 'preview', true)}
              </span>
            )
          }
          service={
            state.mode === 'live' &&
            svc &&
            (pending ??
              (svc.running
                ? svc.granted
                  ? action('撤销页面访问', 'denyService')
                  : action(
                      '允许读取本地清单',
                      'grantService',
                      true,
                      !!state.changed || !!state.requested?.length,
                    )
                : action(
                    '启动服务',
                    'startService',
                    false,
                    !!state.changed || !!state.requested?.length,
                  )))
          }
          more={
            state.mode === 'live' && (
              <>
                {state.origin && (
                  <button
                    title={state.origin}
                    onClick={() => void navigator.clipboard.writeText(state.origin!)}
                  >
                    复制远端地址
                  </button>
                )}
                {action('停用项目应用', 'default')}
                <button onClick={openSettings}>个性化设置</button>
              </>
            )
          }
        />
      )}
      {state.error && <div role="alert">{state.error}</div>}
      {!settings && state.mode === 'live' && (
        <div className="custom-app-pages" role="group" aria-label="应用内导航">
          {state.layout?.pages.map((page) => (
            <button
              key={page.id}
              aria-pressed={state.page === page.id}
              disabled={busy}
              onClick={() => void run('route', page.id)}
            >
              {page.label}
            </button>
          ))}
          <button onClick={openSettings}>个性化设置</button>
          <button onClick={() => openHosting(root, 'apps', { autoOpen: false })}>返回应用</button>
        </div>
      )}
      {settings ? (
        <>
          <h1>个性化设置</h1>
          {serviceRow}
          {git}
          <div className="space-row">
            <div>
              <strong>{state.enabled ? '使用我的 Git 代码' : '尚未启用应用'}</strong>
              <p>切换会保留文件、资料和 Git 历史。</p>
            </div>
            {state.enabled
              ? action('停用项目应用', 'default')
              : state.exists
                ? action('预览自定义应用', 'preview', true)
                : action('添加空白页面模板', 'seed', true, !state.git || !!state.error)}
          </div>
          <div className="space-row">
            <div>
              <strong>空间定制 Agent</strong>
              <p>只有定制会话能修改本空间的页面源码。</p>
            </div>
            {action(
              '打开定制 Agent',
              'enableEditor',
              true,
              !state.git ||
                !state.exists ||
                !state.enabled ||
                (!!state.project && state.mode !== 'live'),
            )}
          </div>
          {state.exists && (
            <div className="space-row">
              <strong>{state.changed ? '有待确认的修改' : '应用/App.tsx'}</strong>
              <div className="space-buttons">
                <button onClick={source}>打开源码</button>
                {action('预览修改', 'preview', false, !state.git)}
              </div>
            </div>
          )}
          {!!state.requested?.length && (
            <div className="space-row">
              <div>
                {state.requested.map((p) => (
                  <p key={p.path}>
                    {p.path} · {p.write ? '读写' : '只读'}
                  </p>
                ))}
              </div>
              {state.enabled && action('撤销授权并停用', 'revoke')}
            </div>
          )}
          <button onClick={show}>返回应用页面</button>
        </>
      ) : (
        <>
          {preview ? (
            <div className="custom-app-review">
              <strong>隔离预览 · 示例资料</strong>
              {state.project && (
                <p>
                  {root} · 启用后保护 应用/ 源码。仅你和本项目的定制 Agent 可修改，停用后保护保留。
                </p>
              )}
              {serviceRow}
              {git}
              {state.requested?.map((p) => (
                <div key={p.path}>
                  申请{p.write ? '读写' : '只读'}　{p.path}
                </div>
              ))}
              <div className="space-buttons">
                <select
                  value={state.page}
                  aria-label="预览页面"
                  onChange={(e) => void run('route', e.target.value)}
                >
                  {state.layout?.pages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                {action(state.project && !state.enabled ? '仅打开项目' : '暂不启用', 'cancel')}
                {state.changed
                  ? action('重新预览', 'preview', true)
                  : action(
                      state.requested?.length
                        ? '授权并启用'
                        : svc
                          ? '仅启用页面'
                          : '确认启用此版本',
                      'apply',
                      !svc,
                      !!state.error,
                    )}
              </div>
            </div>
          ) : state.mode === 'live' ? null : (
            <div className="custom-empty">
              <h1>{name}</h1>
              {git}
              <p>
                {state.exists
                  ? '请核对当前版本，预览后再启用应用。'
                  : state.error
                    ? '请核对目录和源码。'
                    : '仓库暂无空间应用。添加模板会保留原有文件与提交历史。'}
              </p>
              <div className="space-buttons">
                {state.git &&
                  (state.exists
                    ? action('预览修改', 'preview', true)
                    : !state.project && !state.error && action('添加空白页面模板', 'seed', true))}
                {state.project && state.enabled && action('停用项目应用', 'default')}
                <button onClick={openSettings}>个性化设置</button>
                <button onClick={() => openHosting(root, 'apps', { autoOpen: false })}>
                  返回应用
                </button>
              </div>
            </div>
          )}
          {(preview || state.mode === 'live') && <GuestSlot custom binding={binding} />}
        </>
      )}
    </section>
  )
}
