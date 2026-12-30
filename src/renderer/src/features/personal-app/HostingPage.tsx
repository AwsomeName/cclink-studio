import { useCallback, useEffect, useRef, useState } from 'react'
import type { FrontendStatus, FrontendRequest, WorkspaceFrontend } from '@shared/ipc/personal-app'
import { observeNativeSlot } from '../../components/workbench/native-slot'
import { useWorkspaceStore, isWorkspaceTargetCurrent } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useCatalog } from './hosting-catalog'
export { useCatalog } from './hosting-catalog'
import { useToastStore } from '../../components/common/Toast'
import { useRegisteredSite, openRegisteredSite } from './RegisteredApplication'
import { hideCustomizer, showCustomizer } from './SpaceAgentPanel'
import { openWebAccountDraftTab } from '../web-resources/open-default-browser-tab'
import { isRegisteredSite } from '@shared/registered-application'
import { legacyApp, openHosting } from './hosting-navigation'
import './hosting.css'

export function useLauncher(
  root: string,
  state: FrontendStatus | undefined,
  open: () => Promise<void>,
) {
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
    if (item.id === 'managed') return open()
    else if (item.id === 'legacy') legacy()
    else if (item.id === 'registered') {
      if (site) openRegisteredSite(site)
    } else openHosting(root, item)
  }
  return { entries, site, launch, legacy }
}
export function HostingHomeEntry({ root }: { root: string }) {
  const { state, entries, launch, working } = useHostingCatalog(root)
  const item = entries.find((f) => f.id === state?.pinned)
  return (
    <button
      title={item?.name || '项目应用'}
      disabled={working}
      onClick={() => (item ? void launch(item) : openHosting(root, 'apps'))}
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
    onlyRunning: managed.running,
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

export function useHostingCatalog(root: string) {
  const { state, send, busy, generation } = useCatalog(root)
  const managed = state?.managed
  const [notice, message] = useState('')
  const ref = { kind: 'local' as const, path: root }
  const [working, work] = useState(false)
  const control = async (operation: 'open' | 'start' | 'stop') => {
    if (!managed || working || (busy && operation !== 'open')) return
    if (
      operation !== 'stop' &&
      !managed.running &&
      !managed.cached &&
      !window.confirm(
        '首次安装将下载 ' +
          Math.ceil(managed.bytes / 1048576) +
          ' MiB 运行包，并将创建独立数据库和管理员。继续吗？',
      )
    )
      return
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
      if (current()) {
        const reason = error instanceof Error ? error.message : '操作失败，请重新检查本机服务'
        message(reason)
        if (operation === 'open') useToastStore.getState().show(reason, 'error')
      }
    } finally {
      work(false)
      if (current()) void send({ action: 'list' })
    }
  }
  const { entries, site, launch } = useLauncher(root, state, () => control('open'))
  const connected = useTabStore(
    (s) =>
      !!site?.tabId &&
      s.tabs.some(
        (t) =>
          t.id === site.tabId && t.workspaceRef?.kind === 'local' && t.workspaceRef.path === root,
      ),
  )

  return {
    root,
    ref,
    generation,
    state,
    managed,
    site,
    entries,
    launch,
    connected,
    send,
    busy,
    working,
    control,
    message,
    notice,
  }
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
            <button
              onClick={() => openHosting(root, { platform: 'local-service', service: 'managed' })}
            >
              前往后台
            </button>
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
