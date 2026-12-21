import { useCallback, useEffect, useRef, useState } from 'react'
import type { FrontendStatus, FrontendRequest, WorkspaceFrontend } from '@shared/ipc/personal-app'
import { observeNativeSlot } from '../../components/workbench/native-slot'
import { useWorkspaceStore, isWorkspaceTargetCurrent } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useFsStore } from '../../stores/fs-store'
import { useToastStore } from '../../components/common/Toast'
import { IconCube, IconRefresh, IconList } from '../../components/common/Icons'
import { useCustomNavigation } from './custom-navigation'
import { projectRequest } from './ProjectAppControls'
import { useRegisteredSite, openRegisteredSite } from './RegisteredApplication'
import { hideCustomizer, showCustomizer } from './SpaceAgentPanel'
import { openWebAccountDraftTab } from '../web-resources/open-default-browser-tab'
import { isRegisteredSite } from '@shared/registered-application'
import { legacyApp, openHosting } from './hosting-navigation'
import { ProjectTasksPanel } from './ProjectTasksPanel'
import './hosting.css'

function useCatalog(root: string) {
  const generation = useWorkspaceStore((s) => s.generation)
  const [state, set] = useState<FrontendStatus>()
  const [busy, wait] = useState(false)
  const sequence = useRef(0)
  const send = useCallback(
    async (
      input:
        | { action: 'list' }
        | { action: 'setSiteKeepAlive'; revision: string; generation: number; keepAlive: boolean }
        | { action: 'pin'; target: string | null }
        | { action: 'add'; name: string; pin: boolean; dashboard?: boolean },
    ) => {
      const epoch = ++sequence.current
      const valid = () =>
        epoch === sequence.current &&
        isWorkspaceTargetCurrent({ ref: { kind: 'local', path: root }, generation })
      if (!valid()) return
      wait(true)
      try {
        const data = await window.cclinkStudio.personalApp.frontend({
          ...input,
          instance: crypto.randomUUID(),
          workspacePath: root,
        })
        if (!valid()) return
        set((prev) => (data.error ? { ...prev, error: data.error } : data))
        if (data.created) void useFsStore.getState().refreshWorkspace()
        return data
      } catch {
        if (valid()) set({ error: '无法读取项目应用，请重试。' })
      } finally {
        if (valid()) wait(false)
      }
    },
    [root, generation],
  )
  useEffect(() => {
    void send({ action: 'list' })
    return () => {
      sequence.current++
    }
  }, [send])
  return { state, send, busy, generation }
}

function useLauncher(root: string, state?: FrontendStatus) {
  const site = useRegisteredSite()
  const registered = useWorkspaceStore(
    (s) => s.settingsSnapshot?.workspacePath === root && !!s.settingsSnapshot.customSpace,
  )
  const generation = useWorkspaceStore((s) => s.generation)
  const ref = { kind: 'local' as const, path: root }
  const legacy = () => openHosting(root, legacyApp)
  const entries: WorkspaceFrontend[] = []
  if (state?.managed && !site) entries.push({ id: 'managed', name: state.managed.name })
  if (site) entries.push({ id: 'registered', name: site.application.name })
  if (registered || state?.legacy) entries.push(legacyApp)
  entries.push(...(state?.frontends ?? []))
  function launch(item: WorkspaceFrontend) {
    if (!isWorkspaceTargetCurrent({ ref, generation })) return
    if (item.id === 'managed') openHosting(root, 'apps')
    else if (item.id === 'legacy') legacy()
    else if (item.id === 'registered') {
      if (site) openRegisteredSite(site)
    } else openHosting(root, item)
  }
  return { entries, site, launch, legacy }
}
export function HostingHomeEntry({ root }: { root: string }) {
  const { state, generation } = useCatalog(root)
  const { entries, launch } = useLauncher(root, state)
  const [opening, setOpening] = useState(false)
  const item = entries.find((f) => f.id === state?.pinned)
  return (
    <button
      title={item?.name || '项目应用'}
      disabled={opening}
      onClick={async () => {
        if (item?.id !== 'managed' || !state?.managed?.running)
          return item ? launch(item) : openHosting(root, 'apps')
        setOpening(true)
        try {
          await openManaged(root, generation, state.managed)
        } catch (error) {
          useToastStore
            .getState()
            .show(error instanceof Error ? error.message : '无法打开管理端', 'error')
        } finally {
          setOpening(false)
        }
      }}
    >
      {item ? '打开应用' : entries.length ? '选择应用' : '添加前端'}
    </button>
  )
}

type Managed = NonNullable<FrontendStatus['managed']>
const siteTabs = new Map<string, string>()
function currentSiteTab(root: string, generation: number, site: Managed) {
  const id = siteTabs.get(root + '|' + generation + '|' + site.revision)
  return (
    site.running &&
    useTabStore
      .getState()
      .tabs.find(
        (t) =>
          t.id === id &&
          t.type === 'browser' &&
          t.workspaceRef?.kind === 'local' &&
          t.workspaceRef.path === root &&
          isRegisteredSite(t.initialUrl),
      )
  )
}
async function openManaged(root: string, generation: number, managed: Managed) {
  const ref = { kind: 'local' as const, path: root }
  const sourceTabId = useTabStore.getState().activeTabId
  const current = () => isWorkspaceTargetCurrent({ ref, generation })
  const atSource = () => current() && useTabStore.getState().activeTabId === sourceTabId
  if (!atSource()) return
  const tab = currentSiteTab(root, generation, managed)
  if (tab) {
    useTabStore.getState().activateTab(tab.id)
    return
  }
  const result = await window.cclinkStudio.personalApp.frontend({
    workspacePath: root,
    instance: crypto.randomUUID(),
    action: 'startSite',
    revision: managed.revision,
    generation: managed.generation,
  })
  if (!atSource()) return
  if (result.error) throw new Error(result.error)
  if (!result.location || !isRegisteredSite(result.location)) throw new Error('管理端未就绪')
  const opened = await openWebAccountDraftTab(ref, {
    initialUrl: result.location,
    title: managed.name,
    sourceTabId,
  })
  if (!current() || (!opened.success && !atSource())) return
  if (!opened.success || !opened.tabId) throw new Error('未能打开管理端页面')
  siteTabs.set(root + '|' + generation + '|' + managed.revision, opened.tabId)
}

export function HostingPage({ root, services }: { root: string; services: boolean }) {
  const { state, send, busy, generation } = useCatalog(root)
  const { entries, site, launch, legacy } = useLauncher(root, state)
  const managed = state?.managed
  const [taskRefresh, refreshTasks] = useState(0)
  const [standalone, setStandalone] = useState(false)
  const [working, work] = useState(false)
  const control = async (operation: 'open' | 'start' | 'stop') => {
    if (!managed || working || busy) return
    const current = () => isWorkspaceTargetCurrent({ ref, generation })
    work(true)
    message('')
    try {
      if (operation === 'open') return await openManaged(root, generation, managed)
      const stop = operation === 'stop'
      const tab = currentSiteTab(root, generation, managed)
      if (stop) {
        const fresh = await send({ action: 'list' })
        if (!current() || !fresh?.managed || fresh.managed.revision !== managed.revision) return
        if (
          !window.confirm(
            '停止管理端？本机数据库保留。\n将断开原版管理端，撤销看板授权并中止关联任务。\n影响范围　' +
              ['原版管理端', ...fresh.managed.dependents].join('、'),
          )
        )
          return
      }
      const result = await window.cclinkStudio.personalApp.frontend({
        workspacePath: root,
        instance: crypto.randomUUID(),
        action: stop ? 'stopSite' : 'startServiceOnly',
        revision: managed.revision,
        generation: managed.generation,
      })
      if (!current()) return
      if (result.error) return message(result.error)
      if (stop) {
        siteTabs.delete(root + '|' + generation + '|' + managed.revision)
        if (tab) useTabStore.getState().closeTab(tab.id)
      }
    } catch (error) {
      if (current())
        message(error instanceof Error ? error.message : '操作失败，请重新检查本机服务')
    } finally {
      work(false)
      if (current()) void send({ action: 'list' })
    }
  }
  const [adding, toggle] = useState(false)
  const [name, rename] = useState('')
  const [pin, setPin] = useState(false)
  const [notice, message] = useState('')
  const [details, expand] = useState(false)
  const ref = { kind: 'local' as const, path: root }
  const nav = useCustomNavigation((s) => s.current)
  const active = nav?.root === root && nav.generation === generation ? nav : undefined
  const svc = active?.state.service
  const enabled = active ? active.state.mode === 'live' : state?.legacyEnabled
  const custom = entries.filter((item) => item.id !== 'registered' && item.id !== 'managed')
  const pinButton = (id: string) => (
    <button
      disabled={busy || working}
      onClick={() => void send({ action: 'pin', target: id === state?.pinned ? null : id })}
    >
      {id === state?.pinned ? '取消默认' : '设为默认'}
    </button>
  )
  const connected = useTabStore(
    (s) =>
      !!site?.tabId &&
      s.tabs.some(
        (t) =>
          t.id === site.tabId && t.workspaceRef?.kind === 'local' && t.workspaceRef.path === root,
      ),
  )
  const init = async () => {
    try {
      message('')
      const result = await projectRequest(root, 'projectInit')
      if (!isWorkspaceTargetCurrent({ ref, generation })) return
      if (result.error) message(result.error)
      else await send({ action: 'list' })
    } catch {
      message('初始化失败，请在项目设置检查 Git')
    }
  }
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
  const add = async () => {
    if (!name.trim() || busy || !state?.git) return
    const result = await send({
      action: 'add',
      name: name.trim(),
      pin,
      dashboard: !!managed && !standalone,
    })
    if (result?.created) {
      toggle(false)
      rename('')
      setPin(false)
      launch(result.created)
    }
  }
  return (
    <section className="hosting-page" aria-label={services ? '后台管理' : '项目应用'}>
      <div>
        <small>
          {root.split('/').at(-1)}　/　{services ? '后台' : '应用'}
        </small>
        <header>
          <h1>{services ? '后台管理' : '项目应用'}</h1>
          <button
            disabled={busy || working}
            onClick={() => {
              refreshTasks((n) => n + 1)
              void send({ action: 'list' })
            }}
          >
            <IconRefresh size={14} />
            重新检查
          </button>
          {!services && (
            <button className="primary" onClick={() => toggle(!adding)}>
              {adding ? '取消添加' : '＋ 添加前端'}
            </button>
          )}
        </header>
        <p>
          {services
            ? '只显示当前项目的服务和任务。'
            : '每个前端使用独立标签。自定义源码保存在本项目 Git 工作树。'}
        </p>
        {state?.siteError && <p role="alert">{state.siteError}</p>}
        <h2>{services ? '后台服务' : '项目原版前端'}</h2>
        {managed && !site && (
          <article className="hosting-managed">
            <IconCube size={20} />
            <div>
              <strong>{services ? '管理后台 API' : managed.name}</strong>
              {!services && state?.pinned === 'managed' && <em>默认</em>}{' '}
              <em>{managed.running ? '运行中' : managed.cached ? '已安装' : '待安装'}</em>
              <p>
                {managed.publisher} · v{managed.version} · {Math.ceil(managed.bytes / 1048576)} MiB
                · Node 22 + SQLite
              </p>
              <p>仅限本机，禁用邮箱和云端。首次启动创建独立数据库和管理员。</p>
              <p>数据目录　{managed.dataPath}</p>
              {services ? (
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
              ) : (
                <p>
                  项目原版前端 · 管理后台 API ·{' '}
                  {managed.keepAlive ? '切换项目后保留' : '随项目停止'}
                </p>
              )}
              {services && (
                <p>
                  {managed.keepAlive
                    ? '切走后仍占用本机资源，需切回本项目管理。'
                    : '默认随项目停止。开启后切走仍占用本机资源，需切回本项目管理。'}
                  切走时清除登录和看板授权，关闭项目或退出 Studio 时停止。
                </p>
              )}
            </div>
            {services ? (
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
            ) : (
              <>
                {pinButton('managed')}
                <button
                  className="primary"
                  disabled={working || busy}
                  onClick={() => void control('open')}
                >
                  {working
                    ? '处理中…'
                    : managed.running
                      ? '打开原版管理端'
                      : managed.cached
                        ? '启动并打开'
                        : '安装、启动并打开'}
                </button>
              </>
            )}
          </article>
        )}
        {working && <p role="status">正在处理管理端，请稍候。首次下载需要一些时间。</p>}
        {(notice || state?.error) && <p role="alert">{notice || state?.error}</p>}
        {site && (
          <article>
            <IconCube size={20} />
            <div>
              <strong>{site.application.name}</strong>
              {!services && state?.pinned === 'registered' && <em>默认</em>}
              <p>v{site.application.version} · 系统管理 · 仅连接</p>
            </div>
            <span>{connected ? '已打开' : '待核验'}</span>
            {services ? (
              <button onClick={() => openHosting(root, 'apps')}>前往应用</button>
            ) : (
              <>
                {pinButton('registered')}
                <button className="primary" onClick={() => openRegisteredSite(site)}>
                  {connected ? '返回应用' : '打开'}
                </button>
              </>
            )}
          </article>
        )}
        {!services && !site && !managed && state && !state.siteError && (
          <p>未发现可用的原版前端。</p>
        )}
        {!services && !!state?.invalid && (
          <p role="alert">
            已跳过 {state.invalid} 个异常前端，请检查「应用/前端」下的 frontend.json 和目录。
          </p>
        )}
        {!services && adding && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void add()
            }}
          >
            <h2>添加自定义前端</h2>
            {state?.git ? (
              <>
                <input
                  aria-label="前端名称"
                  placeholder="前端名称，例如运营看板"
                  maxLength={32}
                  autoFocus
                  value={name}
                  onChange={(e) => rename(e.target.value)}
                />
                <label>
                  <input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} />{' '}
                  设为默认应用
                </label>
                {managed && (
                  <label>
                    <input
                      type="checkbox"
                      checked={!standalone}
                      onChange={(e) => setStandalone(!e.target.checked)}
                    />{' '}
                    关联管理后台 API · 测试统计
                  </label>
                )}
                <p>
                  {managed && !standalone
                    ? '先显示示例。需管理端批准和本机授权后，才可读取最新批次汇总。'
                    : '独立 React 页面 · 隔离预览。'}
                  源码写入应用/前端/，不会自动提交。
                </p>
                <button className="primary" disabled={busy || !name.trim()}>
                  创建并预览
                </button>
              </>
            ) : (
              <>
                <p>自定义前端需要独立的本地 Git 仓库。</p>
                <button type="button" disabled={busy} onClick={() => void init()}>
                  初始化本地 Git
                </button>
              </>
            )}
          </form>
        )}
        {services && (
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
                    {svc.running
                      ? '运行中'
                      : svc.phase
                        ? '准备中'
                        : svc.cached
                          ? '已停止'
                          : '未安装'}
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
              !site && !managed && <p>{state ? '暂无可用的托管服务。' : '正在核对项目…'}</p>
            )}
            <ProjectTasksPanel
              key={root + generation}
              root={root}
              generation={generation}
              refresh={taskRefresh}
            />
          </>
        )}
        {!services && (
          <>
            <h2>自定义前端 · {custom.length}</h2>
            {custom.map((item) => (
              <article key={item.id}>
                <IconList size={19} />
                <div>
                  <strong>{item.name}</strong>
                  {item.id === state?.pinned && <em>默认</em>}
                  <p>
                    {item.id === legacyApp.id
                      ? state?.legacy
                        ? '应用/App.tsx · ' + (enabled ? '已启用' : '待预览')
                        : '未检测到入口 · 可检查源码或添加模板'
                      : '自定义前端 · 本地 Git'}
                  </p>
                </div>
                {pinButton(item.id)}
                <button className="primary" disabled={busy} onClick={() => launch(item)}>
                  {item.id === legacyApp.id && !enabled && state?.legacy ? '预览' : '打开'}
                </button>
              </article>
            ))}
            {!custom.length && state && <p>还没有自定义前端。点击「添加前端」创建独立页面。</p>}
          </>
        )}
      </div>
    </section>
  )
}

export function FrontendTab({
  root,
  tabId,
  frontendId,
  title,
  visible,
}: {
  root: string
  tabId: string
  frontendId: string
  title: string
  visible: boolean
}) {
  const [binding] = useState(() => ({
    workspacePath: root,
    instance: crypto.randomUUID(),
    frontendId,
  }))
  const [dashboard, showDashboard] = useState(false)
  const [grant, updateGrant] = useState<FrontendStatus['grant']>('preview')
  const [authorizing, setAuthorizing] = useState(false)
  const [digest, set] = useState('')
  const [problem, fail] = useState('')
  const [busy, wait] = useState(false)
  const slot = useRef<HTMLDivElement>(null)
  const request = useCallback(
    (
      action: Extract<FrontendRequest, { frontendId: string }>['action'] &
        ('inspect' | 'preview' | 'editor' | 'close'),
    ) => window.cclinkStudio.personalApp.frontend({ ...binding, action }),
    [binding],
  )
  const mounted = useRef(false)
  const load = useCallback(
    async (expectedDigest?: string) => {
      wait(true)
      try {
        const result = await window.cclinkStudio.personalApp.frontend({
          ...binding,
          action: 'preview',
          expectedDigest,
        })
        if (!mounted.current) return
        fail(
          result.error ||
            (expectedDigest ? '授权已失效，已恢复示例。请核对管理端授权和源码版本。' : ''),
        )
        set(result.digest ?? '')
        showDashboard(!!result.dashboard)
        updateGrant(result.grant ?? 'preview')
      } catch {
        fail('前端加载失败，请重新检查。')
      } finally {
        wait(false)
      }
    },
    [binding],
  )
  const started = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      started.current = false
      hideCustomizer(binding.instance)
      void request('close').catch(() => {})
    }
  }, [binding, request])
  useEffect(() => {
    if (!visible) {
      hideCustomizer(binding.instance)
      return
    }
    if (!started.current) {
      started.current = true
      void load()
    }
  }, [binding, visible, load])
  useEffect(() => {
    if (!visible || !digest || !slot.current || busy) return
    const off = observeNativeSlot(slot.current, (rect) =>
      window.cclinkStudio.personalApp.frontend({ ...binding, action: 'bounds', rect }),
    )
    let active = true
    const timer = setInterval(
      () =>
        void request('inspect')
          .then((result) => {
            if (!active || authorizing) return
            if (result.grant === 'revoked') {
              updateGrant('revoked')
              if (grant !== 'revoked') {
                active = false
                void load(digest)
              }
              return
            }
            if (result.error) fail(result.error)
            const store = useTabStore.getState()
            if (!!store.tabs.find((t) => t.id === tabId)?.dirty !== !!result.dirty)
              store.updateTabDirty(tabId, !!result.dirty)
          })
          .catch(() => {}),
      750,
    )
    return () => {
      active = false
      clearInterval(timer)
      off()
    }
  }, [binding, visible, digest, request, tabId, busy, grant, load, authorizing])
  const authorize = async (action: 'requestSummary' | 'allowSummary' | 'revokeSummary') => {
    if (
      action === 'allowSummary' &&
      !window.confirm(
        '允许「' +
          title +
          '」读取最新批次的待测试、通过和待修复数量？仅限此版本和本次运行，最长 8 小时。',
      )
    )
      return
    fail('')
    setAuthorizing(true)
    try {
      const result = await window.cclinkStudio.personalApp.frontend({ ...binding, action, digest })
      if (!mounted.current) return
      if (result.error) return fail(result.error)
      if (action === 'revokeSummary') {
        await load(digest)
      } else updateGrant(result.grant)
    } catch {
      fail('授权操作失败，请重新预览。')
    } finally {
      setAuthorizing(false)
    }
  }
  const edit = async () => {
    const result = await request('editor')
    if (!mounted.current || useTabStore.getState().activeTabId !== tabId) return
    if (result.error) return fail(result.error)
    showCustomizer({
      ...binding,
      frontendName: title,
      custom: true,
      preview: () => {
        useTabStore.getState().activateTab(tabId)
        void load()
      },
    })
  }
  if (!visible) return null
  return (
    <div className="hosting-preview">
      <header>
        <strong>{title}</strong>
        <small>
          {grant === 'live'
            ? '本机管理端 · 已授权读取测试统计'
            : grant === 'waiting'
              ? '等待双重确认'
              : '隔离预览 · 无数据授权'}
        </small>
        {dashboard && (
          <>
            <button onClick={() => openHosting(root, 'services')}>前往后台</button>
            {grant !== 'waiting' && grant !== 'live' && (
              <button
                disabled={busy || authorizing}
                onClick={() => void authorize('requestSummary')}
              >
                申请读取统计
              </button>
            )}
            {grant === 'waiting' && (
              <button disabled={busy || authorizing} onClick={() => void authorize('allowSummary')}>
                允许读取统计
              </button>
            )}
            {(grant === 'waiting' || grant === 'live') && (
              <button
                disabled={busy || authorizing}
                onClick={() => void authorize('revokeSummary')}
              >
                撤销授权
              </button>
            )}
          </>
        )}
        <button disabled={busy || authorizing} onClick={() => void load()}>
          重新预览
        </button>
        <button
          disabled={!digest || busy || authorizing}
          onClick={() => void edit().catch(() => fail('请重新打开前端。'))}
        >
          专用 Agent
        </button>
      </header>
      {grant === 'waiting' && (
        <p style={{ padding: '8px 14px', overflowWrap: 'anywhere' }}>
          请在原版管理端的「前端授权」中刷新申请，核对名称和版本后批准，再回到这里允许读取。
          <br />
          版本摘要　{digest}
        </p>
      )}
      {problem && <p role="alert">{problem}</p>}
      {busy && <p>正在编译本机源码…</p>}
      <div ref={slot} className="personal-guest-slot" />
    </div>
  )
}
