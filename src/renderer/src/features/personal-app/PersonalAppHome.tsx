import { useCallback, useEffect, useRef, useState } from 'react'
import type { PersonalAppRequest, PersonalAppStatus } from '@shared/ipc/personal-app'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useFsStore } from '../../stores/fs-store'
import {
  defaultSpace,
  standaloneSpace,
  useDiaryNavigation,
} from '../workspace-open/personal-diary-navigation'
import { DiarySyncPage } from '../workspace-open/DiarySyncStatus'
import {
  ensureBuiltInDiaryTasks,
  ensurePlanTask,
  defaultBuiltInChoice,
} from '../workspace-open/diary-builtin-tasks'
import { importDiaryTasks } from '../space-views/DiaryTasksView'
import { PersonalDiaryHome } from '../space-views/PersonalDiaryHome'
import { Space } from '../../../../../resources/personal-app/template/App'
import { SpaceElements } from '../space-host/space-elements'
import { SpaceActionSlot } from '../space-host/space-actions'
import { useDiaryCalendar } from '../workspace-open/diary-calendar-store'
import { useTechDailyCalendar } from '../techdaily/techdaily-calendar-store'
import { createScheduledTaskTab } from '../scheduled-tasks/scheduled-task-view-model'
import { showWorkspaceHome } from '../workspace-open/workspace-home-navigation'
import { askAi } from '../workspace-open/diary-ai'
import './personal-app.css'

type Action = Exclude<PersonalAppRequest['action'], 'bounds' | 'close' | 'route'>
type Request = Pick<PersonalAppRequest, 'workspacePath' | 'instance'>
const dark = () => !document.querySelector('[data-theme="light"]')
const control = (request: PersonalAppRequest) => window.cclinkStudio.personalApp.control(request)

// A native guest must yield its entire slot to workbench overlays and hidden panes.
function GuestSlot({ binding, compact = false }: { binding: Request; compact?: boolean }) {
  const slot = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = slot.current!
    let previous = ''
    const measure = () => {
      const r = el.getBoundingClientRect()
      const x = Math.max(0, Math.ceil(r.left)),
        y = Math.max(0, Math.ceil(r.top))
      const width = Math.floor(Math.min(r.right, window.innerWidth)) - x
      const height = Math.floor(Math.min(r.bottom, window.innerHeight)) - y
      const clear =
        width > 16 &&
        height > 16 &&
        !document.hidden &&
        [
          [0.5, 0.5],
          [0.1, 0.1],
          [0.9, 0.1],
          [0.1, 0.9],
          [0.9, 0.9],
        ].every(([i, j]) => document.elementFromPoint(x + width * i, y + height * j) === el)
      const rect = clear ? { x, y, width, height } : null
      const key = JSON.stringify(rect)
      if (previous === key) return
      previous = key
      void control({ ...binding, action: 'bounds', rect }).catch(() => {})
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    const interval = window.setInterval(measure, 120)
    measure()
    return () => {
      observer.disconnect()
      window.clearInterval(interval)
      void control({ ...binding, action: 'bounds', rect: null }).catch(() => {})
    }
  }, [binding])
  return <div ref={slot} className={compact ? 'personal-action-slot' : 'personal-guest-slot'} />
}

export function PersonalAppHome({ workspacePath }: { workspacePath: string }) {
  const page = useDiaryNavigation((s) => s.page)
  const active = useDiaryNavigation((s) =>
    s.personal?.path === workspacePath ? s.personal.layout : defaultSpace,
  )
  const [binding] = useState(() => ({ workspacePath, instance: crypto.randomUUID() }))
  const [state, setState] = useState<PersonalAppStatus>()
  const [permission, allow] = useState('')
  const [sample, setSample] = useState('')
  const [sync, setSync] = useState(false)
  const [notice, setNotice] = useState('')
  const selected = useDiaryCalendar((s) => s.selected)
  const report = useTechDailyCalendar((s) => (s.workspacePath === workspacePath ? s.selected : ''))
  const [busy, setBusy] = useState(false)
  const inflight = useRef<Action | undefined>(undefined)
  const latest = useRef<PersonalAppStatus | undefined>(undefined)
  const epoch = useRef(0)
  const run = useCallback(
    async (action: Action, records = false) => {
      // Main serializes requests and verifies the preview digest at apply time.
      // A background poll must neither swallow a click nor replace its result.
      if (inflight.current && (action === 'check' || inflight.current !== 'check')) return
      const pending = ++epoch.current
      const previous = latest.current
      inflight.current = action
      if (action !== 'check') setBusy(true)
      try {
        const common = { ...binding, dark: dark() }
        const result = await control(
          action === 'apply'
            ? { ...common, action, records, digest: previous?.digest ?? '' }
            : { ...common, action },
        )
        if (epoch.current !== pending) return
        if (
          action === 'check' &&
          previous?.error &&
          !result.error &&
          result.digest === previous.digest
        )
          result.error = previous.error
        latest.current = result
        setState(result)
        const nav = useDiaryNavigation.getState()
        if (action !== 'check' || result.digest !== previous?.digest) {
          allow('')
          setSample('')
          setSync(false)
          setNotice('')
        }
        if (
          action === 'check' &&
          result.mode === 'preview' &&
          result.intent?.op === 'navigate' &&
          result.pages?.includes(result.intent.page)
        )
          setSample(result.intent.page)
        if (action === 'check' && result.mode === 'live' && result.intent) {
          if (
            result.layout &&
            !result.isolatedPages?.includes(nav.page) &&
            !result.actionPages?.includes(nav.page)
          )
            return
          const req = result.intent
          const ref = { kind: 'local' as const, path: workspacePath }
          if (req.op === 'calendar') {
            if (nav.personal?.path !== workspacePath) return
            const cal = useDiaryCalendar.getState()
            useDiaryCalendar.setState({
              today: req.today,
              month: cal.month || req.today.slice(0, 7),
              selected: cal.selected || req.today,
            })
            useDiaryNavigation.setState({
              personal: {
                ...nav.personal,
                calendar: Object.fromEntries(req.dates.map((d) => [d, true])),
              },
            })
          } else if (req.op === 'navigate') {
            if (!result.pages?.includes(req.page)) return
            if (req.date)
              (req.page === '科技日报' ? useTechDailyCalendar : useDiaryCalendar)
                .getState()
                .select(req.date)
            nav.setPage(req.page)
          } else if (req.op === 'ask') askAi(req.text)
          else if (req.op === 'sync' && nav.page === 'Git') setSync(true)
          else if (req.op === 'setupTasks') {
            const config = useWorkspaceStore.getState().settingsSnapshot
            const diary =
              config?.workspacePath === workspacePath ? config.settings.diary : undefined
            if (!diary || epoch.current !== pending) return
            try {
              const choice = {
                ...defaultBuiltInChoice,
                daily: { ...defaultBuiltInChoice.daily, enable: false },
                weekly: { ...defaultBuiltInChoice.weekly, enable: false },
              }
              if (req.kind === 'import') {
                const listed = await window.cclinkStudio.scheduledTasks.list(workspacePath)
                if (!listed.success || epoch.current !== pending) return
                setNotice(await importDiaryTasks(workspacePath, listed.tasks))
              } else {
                if (req.kind === 'all')
                  await ensureBuiltInDiaryTasks(
                    workspacePath,
                    diary.directory,
                    diary.timezone,
                    choice,
                  )
                else
                  await ensurePlanTask(
                    workspacePath,
                    diary.directory,
                    diary.timezone,
                    req.kind,
                    choice.weekly,
                  )
                setNotice('任务已检查。请在定时整理中检查并启用新增任务。')
              }
            } catch {
              setNotice('任务设置未完成，请检查当前空间及任务状态。')
            }
          } else if (req.op === 'settings') showWorkspaceHome(ref, 'user', 'workspace')
          else if (req.op === 'open')
            useTabStore.getState().openTab({
              type: 'editor',
              title: req.path.split('/').pop()!,
              filePath: workspacePath + '/' + req.path,
              workspaceRef: ref,
              icon: '📄',
            })
          else if (req.op === 'task') {
            const list = await window.cclinkStudio.scheduledTasks.list(workspacePath)
            const task = list.tasks.find((t) => t.definition.id === req.id)
            if (task && epoch.current === pending)
              useTabStore.getState().openTab(createScheduledTaskTab(workspacePath, task))
          }
        }
        if (result.mode === 'live' && (action === 'open' || action === 'apply')) {
          const layout = result.layout ?? standaloneSpace
          useDiaryNavigation.setState({ personal: { path: workspacePath, layout } })
          if (
            action === 'apply' ||
            nav.page === '今天' ||
            (nav.page !== '个性化' && !layout.pages.some((item) => item.id === nav.page))
          )
            nav.setPage(layout.home === '文件' ? '今天' : layout.home)
        } else if (result.mode === 'default' || !result.enabled) {
          useDiaryNavigation.setState({ personal: undefined })
          if (nav.page === '应用' || nav.page.startsWith('custom:')) nav.setPage('今天')
        }
        if (
          result.mode === 'preview' &&
          (action === 'start' || action === 'preview') &&
          nav.page !== '应用'
        )
          nav.setPage('个性化')
        if (action === 'start' || action === 'addViews')
          void useFsStore.getState().refreshWorkspace()
        if (action === 'default' && result.mode === 'default' && !result.error)
          useDiaryNavigation.getState().setPage('今天')
      } catch {
        if (epoch.current === pending)
          setState({
            git: false,
            enabled: false,
            exists: false,
            canInit: false,
            mode: 'default',
            error: '无法连接个人应用，请重新打开我的空间',
          })
      } finally {
        if (epoch.current === pending) {
          inflight.current = undefined
          setBusy(false)
        }
      }
    },
    [binding, workspacePath],
  )

  useEffect(() => {
    void run('open')
    return () => {
      epoch.current++
      inflight.current = undefined
      latest.current = undefined
      setState(undefined)
      void control({ ...binding, action: 'close' }).catch(() => {})
    }
  }, [binding, run])
  useEffect(() => {
    if (page === '个性化' && state?.mode === 'default' && !state.enabled) void run('status')
  }, [page, state?.mode, state?.enabled, run])
  const loaded = state?.mode === 'preview' || state?.mode === 'live'
  const business = !!state?.folders
  const preview = state?.mode === 'preview'
  const isolated = state?.isolatedPages ?? []
  const actionPages = state?.actionPages ?? []
  const styled = Object.keys(state?.pageStyles ?? {})
  const patched = Object.keys(state?.componentPages ?? {})
  const patch = state?.mode === 'live' ? state.componentPages?.[page] : undefined
  const toolbarPages = actionPages.filter((id) => !state?.componentPages?.[id]?.part)
  const routed = preview ? !!state.pages?.length : isolated.length + actionPages.length > 0
  const actionOnly = !preview && actionPages.includes(page)
  const customPage = !preview && isolated.includes(page)
  const guest = loaded && (!state.layout || (routed && preview))
  const route = preview
    ? state?.pages?.includes(sample)
      ? sample
      : (state?.layout?.home ?? '应用')
    : (customPage || actionOnly) && !sync
      ? page
      : ''
  useEffect(() => {
    setNotice('')
    setSync(false)
    if (!customPage) {
      const { personal } = useDiaryNavigation.getState()
      if (personal?.path === workspacePath && personal.calendar)
        useDiaryNavigation.setState({ personal: { ...personal, calendar: undefined } })
    }
    if (page === '科技日报' && business && customPage)
      void useTechDailyCalendar.getState().load(workspacePath)
  }, [page, business, workspacePath, customPage])
  useEffect(() => {
    if (!routed) return
    const date = preview
      ? undefined
      : route === '日记'
        ? selected || undefined
        : route === '科技日报'
          ? report || undefined
          : undefined
    void control({ ...binding, action: 'route', page: route, date }).catch(() => {})
  }, [binding, routed, preview, route, selected, report, state?.digest])

  useEffect(() => {
    if (!loaded) return
    const timer = window.setInterval(() => void run('check'), business && routed ? 350 : 900)
    return () => window.clearInterval(timer)
  }, [run, loaded, business, routed])
  if (!state) return <div className="personal-app-panel">正在打开我的空间…</div>
  const labels = (ids: string[]) =>
    state.layout?.pages
      .filter((p) => ids.includes(p.id))
      .map((p) => p.label ?? p.id)
      .join('、')
  const description =
    state.build === 'bundled'
      ? '使用与项目源码一致的随包版本'
      : [
          isolated.length ? '定制页面 · ' + labels(isolated) : '业务页面沿用原版',
          styled.length ? '局部布局 · ' + labels(styled) : '',
          patched.length ? '局部组件 · ' + labels(patched) : '',
          toolbarPages.length ? '新增控件 · ' + labels(toolbarPages) : '',
        ]
          .filter(Boolean)
          .join('。')
  const needsReview = state.mode === 'default' && state.enabled
  if (
    page !== '个性化' &&
    (page !== '应用' || (state.layout && state.mode === 'live')) &&
    !needsReview &&
    !preview
  ) {
    const note = active.pages.find((p) => p.id === page)?.note
    if (state.mode === 'live' && state.layout && customPage)
      return (
        <div className="personal-app-panel">
          {note && <p>{note}</p>}
          {notice && (
            <p role="status">
              {notice}
              <button onClick={() => setNotice('')}>关闭</button>
            </p>
          )}
          {sync && page === 'Git' ? (
            <div className="workspace-home personal-workspace-home">
              <button onClick={() => setSync(false)}>返回个性化页面</button>
              <DiarySyncPage path={workspacePath} />
            </div>
          ) : state.error || !route ? (
            <div role="alert">
              {state.error ?? '该页面未在应用中启用'}
              <button onClick={() => useDiaryNavigation.getState().setPage('个性化')}>
                打开个性化
              </button>
              <button onClick={() => void run('default')}>切回默认</button>
            </div>
          ) : (
            <GuestSlot binding={binding} />
          )}
        </div>
      )
    // Both modes use the very same cclink-space entry, editor sessions and services.
    // This import always points to the reviewed build, never to the project.
    const slot = actionOnly && !state.error ? <GuestSlot binding={binding} compact /> : null
    const toolbarSlot = patch?.part ? null : slot
    return (
      <SpaceElements.Provider value={patch ? { patch, slot } : null}>
        <SpaceActionSlot.Provider value={page === '主页' ? toolbarSlot : null}>
          {note && <p className="space-page-note">{note}</p>}
          {actionOnly && state.error && <p role="alert">{state.error}</p>}
          {page !== '主页' && toolbarSlot}
          <Space page={page} Page={PersonalDiaryHome} studio={undefined} />
          {state.mode === 'live' && state.pageStyles?.[page] && (
            <style>{state.pageStyles[page]}</style>
          )}
        </SpaceActionSlot.Provider>
      </SpaceElements.Provider>
    )
  }
  const source = () =>
    useTabStore.getState().openTab({
      type: 'editor',
      filePath: workspacePath + '/应用/App.tsx',
      title: 'App.tsx',
      icon: '</>',
      workspaceRef: { kind: 'local', path: workspacePath },
    })
  const ai = () =>
    askAi(
      '请先读「应用/README.md」，只修改「应用/」内目标页对应的 TSX、TS 或 CSS。只改布局、间距、宽度、顺序或排版时，只编辑“应用/页面id-布局.css”（如 应用/日记-布局.css），使用原组件的类名，如 .tiptap { max-width: 640px; margin-inline: auto; }。仅用类选择器、常规尺寸、间距、flex 或 grid 布局属性，不能用 !important、函数、定位或全局选择器。不要为改布局改 TSX、整页或共享样式。直接修改 React 业务组件时，在目标 TSX 原位置改文字、调整元素顺序或添加独立小组件。新增交互优先在同一文件定义一个无参数大写命名的 function 组件，状态放在该组件内，直接插入 <组件名 />，不引用原页面的局部变量，不改原有逻辑、不另写 actions。仅要求在工具栏新增小控件时优先在 App.tsx 的 export const actions 对象中按页面 id 注册 React 组件（主页工具栏，其余页顶部，高 32px），保留原页。改现有业务时优先改专用文件。App.tsx 的 actions 和 pages 直接用对象的键指定范围，不要加范围注释。其他共享文件的局部改动须在首行用 /* @space-pages 财务 */ 这样的注释列出实际影响的页面 id（空格分隔，保留已有页面），并在组件或样式里限定作用范围。不要改动无关页面、已有资料和 Git。我的需求是：',
    )
  return (
    <section className="personal-app-panel" aria-label="空间个性化">
      <header>
        <strong>
          {preview
            ? guest
              ? '预览 · 临时数据'
              : '预览空间布局'
            : state.mode === 'live'
              ? '我的应用'
              : '空间个性化'}
        </strong>
        {state.exists && (
          <>
            <button
              onClick={source}
              disabled={state.dirty && !state.error}
              title={state.dirty ? '请先保存填写的内容' : undefined}
            >
              打开源码
            </button>
            <button onClick={ai}>让 AI 修改</button>
          </>
        )}
        {loaded && state.needsViews && (
          <button disabled={busy} onClick={() => void run('addViews')}>
            补齐业务页源码
          </button>
        )}
        {loaded && (
          <button disabled={busy} onClick={() => void run('preview')}>
            {preview ? '刷新预览' : '预览修改'}
          </button>
        )}
        {preview && (
          <button
            className="primary"
            disabled={
              busy ||
              state.needsViews ||
              !!state.error ||
              state.changed ||
              (business && permission !== state.digest)
            }
            onClick={() => void run('apply', permission === state.digest)}
          >
            确认应用
          </button>
        )}
        {(loaded || state.enabled) && (
          <button disabled={busy} onClick={() => void run('default')}>
            切回默认
          </button>
        )}
      </header>
      {state.error && <div role="alert">{state.error}</div>}
      {preview && routed && (
        <>
          {business && (
            <label className="space-permission">
              <input
                type="checkbox"
                checked={permission === state.digest}
                onChange={(event) => allow(event.target.checked ? (state.digest ?? '') : '')}
              />
              {state.build === 'bundled' ? (
                '项目源码与随包版本一致。确认沿用当前空间的资料、编辑器和自动任务设置。预览只用示例资料。'
              ) : !isolated.length && actionPages.length ? (
                <>
                  {description}
                  。保留原编辑器和保存流程。新增控件只能读写应用数据，不能读写日记、计划或手记。预览只用示例资料。
                </>
              ) : !isolated.length && (styled.length || patched.length) ? (
                <>
                  {description}
                  。保留原编辑器和保存流程。局部改动不授予资料访问权限。预览只用示例资料。
                </>
              ) : !isolated.length ? (
                '确认应用导航设置。业务页面沿用原版，保留现有资料和操作。'
              ) : (
                <>
                  {description}。定制页面会整页替换，编辑器和保存流程可能变化。只想改局部时，请先让
                  AI 缩小改动再预览。允许定制代码读写「
                  {state.folders?.join('」「')}
                  」、日报、财务、健康、饮食、采购、心理和应用数据，读取任务状态与日记草稿。保存到可同步文件前还会确认。预览只用示例资料。
                </>
              )}
            </label>
          )}
          <div className="personal-app-actions">
            {(state.pages ?? []).map((name) => (
              <button
                key={name}
                className={name === route ? 'primary' : ''}
                onClick={() => setSample(name)}
              >
                {state.layout?.pages.find((item) => item.id === name)?.label ?? name}
              </button>
            ))}
          </div>
        </>
      )}
      {preview && guest && !business && (
        <p>预览不写入项目。确认后，此版本可读写「应用数据/个人应用.json」，无法访问其他资料。</p>
      )}
      {state.changed && !state.error && (
        <p>源码已修改。{state.dirty ? '请先处理未保存的内容。' : '预览后再确认使用。'}</p>
      )}
      {loaded && state.layout && (
        <div className={guest ? 'personal-layout-summary' : 'personal-app-intro'}>
          {state.needsViews && <p>旧版项目只有导航。请点击「补齐业务页源码」，再预览并确认。</p>}
          {!guest && <h2>{preview ? '确认空间布局' : '已启用个性化'}</h2>}
          {state.hasViews && !preview && (
            <p>
              {description} · 应用/space-views/
              {business
                ? '　页面 ' +
                  state.layout.pages
                    .filter((p) => p.id !== '文件')
                    .map((p) => p.label ?? p.id)
                    .join('、')
                : ''}
            </p>
          )}
          <p>
            首页 ·{' '}
            {state.layout.pages.find((p) => p.id === state.layout?.home)?.label ??
              state.layout.home}
            　日历 · {state.layout.calendar ? '显示' : '隐藏'}
          </p>
          <div className="space-preview-nav">
            {state.layout.pages.map((p) => (
              <span key={p.id}>{p.short ?? p.label ?? p.id}</span>
            ))}
          </div>
          {state.layout.pages
            .filter((p) => p.note)
            .map((p) => (
              <p key={p.id}>
                {p.label ?? p.id} · {p.note}
              </p>
            ))}
          {!guest && (
            <p>
              {preview
                ? '确认后将回到首页。原有页面继续使用同一份资料，预览不会启动任务。'
                : '导航在「应用/App.tsx」，业务页面在「应用/space-views/」。修改后点击「预览修改」。切回默认会保留源码和资料。'}
            </p>
          )}
        </div>
      )}
      {guest ? (
        <GuestSlot binding={binding} />
      ) : !loaded ? (
        <div className="personal-app-intro">
          <small>我的空间 / 个性化</small>
          <h2>定制我的空间</h2>
          <p>
            开启后保留现在的首页、导航和资料。可以让 AI 调整布局、增加页面，也可以随时切回默认。
          </p>
          <dl>
            <dt>本地 Git</dt>
            <dd>{state.git ? '已启用' : '未就绪'}</dd>
            <dt>应用源码</dt>
            <dd>{state.exists ? '应用/App.tsx' : '首次开启时创建在「应用/」'}</dd>
            <dt>版本管理</dt>
            <dd>由你自行提交，Studio 不备份源码。</dd>
          </dl>
          <div className="personal-app-actions">
            {state.canInit && (
              <button className="primary" disabled={busy} onClick={() => void run('initGit')}>
                启用本地 Git
              </button>
            )}
            {!state.git && (
              <button disabled={busy} onClick={() => void run('status')}>
                重新检查
              </button>
            )}
            <button
              className={state.git ? 'primary' : ''}
              disabled={!state.git || busy}
              onClick={() => void run(state.exists ? 'preview' : 'start')}
            >
              {state.exists ? '预览我的应用' : '开启个性化'}
            </button>
          </div>
          {!state.git && <p>启用本地 Git 不会上传资料，也不需要 GitHub 账号。</p>}
        </div>
      ) : null}
    </section>
  )
}
