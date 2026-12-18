import { useEditorStore } from '../../stores/editor-store'
import { showCustomizer, hideCustomizer, useSpacePanel } from './SpaceAgentPanel'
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

type Action = Exclude<
  PersonalAppRequest['action'],
  'bounds' | 'close' | 'route' | 'customize' | 'stopEdit'
>
type Request = Pick<PersonalAppRequest, 'workspacePath' | 'instance'>
const dark = () => !document.querySelector('[data-theme="light"]')
const control = (request: PersonalAppRequest) => window.cclinkStudio.personalApp.control(request)

// A native guest must yield its entire slot to workbench overlays and hidden panes.
export function GuestSlot({
  binding,
  compact = false,
  custom = false,
}: {
  binding: Request
  compact?: boolean
  custom?: boolean
}) {
  const slot = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const bounds = (rect: { x: number; y: number; width: number; height: number } | null) =>
      custom
        ? window.cclinkStudio.personalApp.workspace({ ...binding, action: 'bounds', rect })
        : control({ ...binding, action: 'bounds', rect })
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
      void bounds(rect).catch(() => {})
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    const interval = window.setInterval(measure, 120)
    measure()
    return () => {
      observer.disconnect()
      window.clearInterval(interval)
      void bounds(null).catch(() => {})
    }
  }, [binding, custom])
  return <div ref={slot} className={compact ? 'personal-action-slot' : 'personal-guest-slot'} />
}

export function PersonalAppHome({
  workspacePath,
  settings = false,
  active: visible = true,
}: {
  workspacePath: string
  settings?: boolean
  active?: boolean
}) {
  const page = useDiaryNavigation((s) => s.page)
  const active = useDiaryNavigation((s) =>
    s.personal?.path === workspacePath ? s.personal.layout : defaultSpace,
  )
  const [binding] = useState(() => ({ workspacePath, instance: crypto.randomUUID() }))
  const panelOpen = useSpacePanel((s) => s.panel?.instance === binding.instance)
  useEffect(() => {
    if (settings) return () => hideCustomizer(binding.instance)
  }, [settings, binding, visible])
  const [state, setState] = useState<PersonalAppStatus>()
  const [permission, allow] = useState('')
  const [previewRevision, setPreviewRevision] = useState(0)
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
      if (
        settings &&
        (action === 'default' || action === 'apply') &&
        Object.entries(useEditorStore.getState().files).some(
          ([path, file]) => path.startsWith(workspacePath + '/') && file.dirty,
        )
      ) {
        setNotice('请先保存我的空间中未保存的修改，再切换代码。')
        return
      }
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
          if (action !== 'compare' && action !== 'preview') setSample('')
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
        if (settings) {
          // Refresh and compare may recreate the guest with a byte-identical source tree.
          if (action !== 'check' && result.mode === 'preview') setPreviewRevision((n) => n + 1)
          if ((action === 'default' && !result.enabled) || (action === 'apply' && !result.error)) {
            useSpacePanel.setState((s) => ({ revision: s.revision + 1 }))
            setNotice(action === 'default' ? '已切回默认。自定义源码和资料已保留。' : '')
          }
          if (action === 'start' || action === 'addViews')
            void useFsStore.getState().refreshWorkspace()
          return
        }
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
    [binding, workspacePath, settings],
  )

  useEffect(() => {
    void run(settings ? 'settings' : 'open')
    return () => {
      epoch.current++
      inflight.current = undefined
      latest.current = undefined
      setState(undefined)
      void control({ ...binding, action: 'close' }).catch(() => {})
    }
  }, [binding, run, settings])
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
    if (settings) return
    setNotice('')
    setSync(false)
    if (!customPage) {
      const { personal } = useDiaryNavigation.getState()
      if (personal?.path === workspacePath && personal.calendar)
        useDiaryNavigation.setState({ personal: { ...personal, calendar: undefined } })
    }
    if (page === '科技日报' && business && customPage)
      void useTechDailyCalendar.getState().load(workspacePath)
  }, [page, business, workspacePath, customPage, settings])
  useEffect(() => {
    if (!routed || (settings && !preview)) return
    const date = preview
      ? undefined
      : route === '日记'
        ? selected || undefined
        : route === '科技日报'
          ? report || undefined
          : undefined
    void control({ ...binding, action: 'route', page: route, date }).catch(() => {})
  }, [binding, routed, preview, route, selected, report, state?.digest, settings, previewRevision])

  useEffect(() => {
    if (!loaded && (!settings || !visible || !state?.git)) return
    const timer = window.setInterval(() => void run('check'), business && routed ? 350 : 900)
    return () => window.clearInterval(timer)
  }, [run, loaded, business, routed, settings, visible, state?.git])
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
  if (!settings) {
    if (state.mode === 'live' && !state.layout && page === '应用')
      return (
        <div className="personal-app-panel">
          {state.error ? (
            <div role="alert">
              {state.error}
              <button
                onClick={() =>
                  showWorkspaceHome(
                    { kind: 'local', path: workspacePath },
                    'user',
                    'personalization',
                  )
                }
              >
                打开个性化
              </button>
            </div>
          ) : (
            <GuestSlot binding={binding} />
          )}
        </div>
      )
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
              <button
                onClick={() =>
                  showWorkspaceHome(
                    { kind: 'local', path: workspacePath },
                    'user',
                    'personalization',
                  )
                }
              >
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
  const live = !!state.usingSource
  return (
    <section className="personal-app-panel space-settings" aria-label="个性化设置">
      <h1>个性化设置</h1>
      <div className={'space-row space-toggle' + (live ? ' live' : '')}>
        <div>
          <strong>使用我的 Git 代码</strong>
          <p>
            当前使用 <b>{live ? '我的 Git 代码' : 'Studio 默认代码'}</b>
            {live ? '。' : '，预览并确认后才会切换。'}
          </p>
        </div>
        <div className="space-buttons">
          {live ? '已开启' : '已关闭'}
          <button
            role="switch"
            aria-label="使用我的 Git 代码"
            aria-checked={live}
            disabled={busy || (!live && !state.git)}
            onClick={() => void run(live ? 'default' : state.exists ? 'preview' : 'start')}
          />
        </div>
      </div>
      {state.error && <div role="alert">{state.error}</div>}
      {notice && <p role="status">{notice}</p>}
      <div className="space-row space-title">
        <strong>空间源码</strong>
        <span className={state.git ? 'git-ready' : ''}>
          {state.git ? '本地 Git 已启用' : '本地 Git 未启用'}
        </span>
      </div>
      <div className="space-row">
        <div>
          <strong>我的空间 / 应用/</strong>
          <p>
            {!state.git
              ? '启用本地 Git 无需登录或上传资料。'
              : state.exists
                ? '源码由你自行提交，Studio 不自动备份。'
                : '首次打开开关时会在这里创建默认源码。'}
          </p>
        </div>
        <div className="space-buttons">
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
          {state.exists && <button onClick={source}>打开源码</button>}
          {state.needsViews && (
            <button disabled={busy} onClick={() => void run('addViews')}>
              补齐业务页源码
            </button>
          )}
        </div>
      </div>
      <div className="space-row">
        <div>
          <strong>空间定制 Agent</strong>
          <p>
            {!state.exists
              ? '创建源码后即可使用。'
              : '只有这个 Agent 能修改页面源码。修改后由你确认应用。'}
          </p>
        </div>
        <button
          className="primary"
          disabled={!state.git || !state.exists || busy}
          onClick={() => showCustomizer({ ...binding, preview: () => void run('preview') })}
        >
          {panelOpen ? '继续对话' : '打开定制 Agent'}
        </button>
      </div>
      {state.enabled && !live && (
        <button className="space-forget" disabled={busy} onClick={() => void run('default')}>
          切回默认
        </button>
      )}
      {!preview ? (
        <>
          {state.exists && (
            <div className="space-row">
              <div>
                <strong>预览与应用</strong>
                <p>
                  {state.changed
                    ? '源码已修改。预览并确认后才会生效。'
                    : '用示例资料对比页面效果，不会修改你的真实资料。'}
                </p>
              </div>
              <button disabled={!state.git || busy} onClick={() => void run('preview')}>
                预览修改
              </button>
            </div>
          )}
          <p className="space-hint">关闭个性化只切回默认代码，保留源码、资料和 Git 历史。</p>
        </>
      ) : (
        <>
          <div className="space-row space-toolbar">
            <div className="space-buttons">
              {routed && (
                <select
                  aria-label="预览页面"
                  value={route}
                  onChange={(e) => setSample(e.target.value)}
                >
                  {state.pages?.map((id) => (
                    <option key={id} value={id}>
                      {state.layout?.pages.find((item) => item.id === id)?.label ?? id}
                    </option>
                  ))}
                </select>
              )}{' '}
              示例资料
            </div>
            <div className="space-buttons">
              <button
                disabled={busy}
                aria-pressed={!!state.comparing}
                onClick={() => void run('compare')}
              >
                Studio 默认
              </button>
              <button
                disabled={busy}
                aria-pressed={!state.comparing}
                onClick={() => void run('preview')}
              >
                我的代码
              </button>
              <button disabled={busy} onClick={() => void run('preview')}>
                刷新预览
              </button>
            </div>
          </div>
          {guest ? (
            <GuestSlot binding={binding} />
          ) : (
            <p>
              首页 · {state.layout?.home}　日历 · {state.layout?.calendar ? '显示' : '隐藏'}　
              {state.layout?.pages.map((p) => p.short ?? p.label ?? p.id).join('、')}
            </p>
          )}
          {state.comparing ? (
            <p>正在查看 Studio 默认效果。请切换到「我的代码」再确认。</p>
          ) : (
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
                      {description}
                      。定制页面会整页替换，编辑器和保存流程可能变化。只想改局部时，请先让 AI
                      缩小改动再预览。允许定制代码读写「
                      {state.folders?.join('」「')}
                      」、日报、财务、健康、饮食、采购、心理和应用数据，读取任务状态与日记草稿。保存到可同步文件前还会确认。预览只用示例资料。
                    </>
                  )}
                </label>
              )}
              {guest && !business && (
                <p>确认后，此版本可读写「应用数据/个人应用.json」，无法访问其他资料。</p>
              )}
            </>
          )}
          <div className="space-buttons space-confirm">
            <button disabled={busy} onClick={() => void run('cancel')}>
              取消
            </button>
            <button
              className="primary"
              disabled={
                busy ||
                state.comparing ||
                state.needsViews ||
                !!state.error ||
                state.changed ||
                (business && permission !== state.digest)
              }
              onClick={() => void run('apply', permission === state.digest)}
            >
              {live ? '确认应用' : '确认开启'}
            </button>
          </div>
        </>
      )}
    </section>
  )
}
