import { useEffect, useState, useRef } from 'react'
import { create } from 'zustand'
import { isRegisteredSite, type RegisteredApplication } from '@shared/registered-application'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { showWorkspaceHome } from '../workspace-open/workspace-home-navigation'
import { openWebAccountDraftTab } from '../web-resources/open-default-browser-tab'
import { useCustomNavigation } from './custom-navigation'
import { IconCube } from '../../components/common/Icons'
import './registered-application.css'

type Site = {
  root: string
  generation: number
  application: RegisteredApplication
  page: 'home' | 'review' | 'custom'
  tabId?: string
}
const useSite = create<{ site?: Site }>(() => ({}))

export function useRegisteredSite() {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const generation = useWorkspaceStore((s) => s.generation)
  const site = useSite((s) => s.site)
  return site && site.generation === generation && ref.kind === 'local' && site.root === ref.path
    ? site
    : undefined
}

export function useDetectRegisteredSite() {
  const root = useWorkspaceStore((s) =>
    s.activeWorkspaceRef.kind === 'local' &&
    s.settingsSnapshot?.workspacePath === s.activeWorkspaceRef.path
      ? s.activeWorkspaceRef.path
      : undefined,
  )
  const generation = useWorkspaceStore((s) => s.generation)
  useEffect(() => {
    let disposed = false
    if (!root || !window.cclinkStudio?.personalApp?.workspace) return
    let retry: ReturnType<typeof setTimeout> | undefined
    const detect = (attempt: number) => {
      if (disposed) return
      void window.cclinkStudio.personalApp
        .workspace({
          action: 'applicationInfo',
          instance: crypto.randomUUID(),
          workspacePath: root,
        })
        .then(({ application }) => {
          if (disposed) return
          const last = useSite.getState().site
          if (
            last?.root === root &&
            last.generation === generation &&
            last.application.revision === application?.revision
          )
            return
          useSite.setState({
            site: application ? { application, root, generation, page: 'home' } : undefined,
          })
        })
        .catch(() => {
          if (!disposed && attempt === 0) retry = setTimeout(() => detect(1), 1000)
        })
    }
    detect(0)
    return () => {
      disposed = true
      clearTimeout(retry)
    }
  }, [root, generation])
}

export function visitProjectPage(site: Site, page: Site['page']) {
  if (useCustomNavigation.getState().review?.root === site.root)
    useCustomNavigation.setState({ review: undefined })
  const ref = { kind: 'local' as const, path: site.root }
  if (page === 'review' && site.tabId) {
    const store = useTabStore.getState()
    const tab = store.tabs.find(
      (t) =>
        t.id === site.tabId &&
        t.type === 'browser' &&
        t.workspaceRef?.kind === 'local' &&
        t.workspaceRef.path === site.root &&
        isRegisteredSite(t.initialUrl),
    )
    if (tab) {
      if (useUIStore.getState().agentPanelMode === 'center')
        useUIStore.getState().setAgentPanelMode('right', 'user')
      store.activateTab(tab.id)
      return
    }
  }
  useSite.setState({ site: { ...site, page } })
  showWorkspaceHome(ref)
}

export function ApplicationConfirmation({ site }: { site: Site }) {
  const [instance] = useState(() => crypto.randomUUID())
  const [verified, setVerified] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(0)
  useEffect(
    () => () => {
      request.current++
    },
    [],
  )
  const app = site.application
  const current = (epoch: number) =>
    epoch === request.current &&
    useSite.getState().site === site &&
    useWorkspaceStore.getState().generation === site.generation
  async function proceed() {
    if (busy) return
    setBusy(true)
    setError('')
    const epoch = ++request.current
    try {
      const result = await window.cclinkStudio.personalApp.workspace({
        action: verified ? 'applicationConnect' : 'applicationCheck',
        workspacePath: site.root,
        instance,
        revision: app.revision,
      })
      if (!current(epoch)) return
      const reply = result.application
      if (!reply || reply.revision !== app.revision) {
        setError(result.error || '无法核验原后台，请重新检查。')
        setVerified(false)
        return
      }
      if (!verified && reply.stage === 'verified') {
        setVerified(true)
        return
      }
      if (reply.stage !== 'connected' || !isRegisteredSite(reply.location)) throw Error()
      const opened = await openWebAccountDraftTab(
        { kind: 'local', path: site.root },
        { initialUrl: reply.location, title: app.name },
      )
      if (!opened.success) throw Error()
      if (useSite.getState().site === site) {
        useSite.setState({ site: { ...site, page: 'home', tabId: opened.tabId } })
      }
    } catch {
      if (current(epoch)) {
        setError('未能打开后台。请检查本机服务和浏览器后重试。')
        setVerified(false)
      }
    } finally {
      if (current(epoch)) setBusy(false)
    }
  }
  return (
    <div className="registered-application">
      <div>
        <div className="registered-label">CCLink Studio　/　项目应用</div>
        <section>
          <div className="registered-title">
            <IconCube size={32} />
            <div>
              <small>
                {verified ? '本机检查完成' : '项目应用 · ' + app.source.split('/').pop()}
              </small>
              <h2>{verified ? '连接正在运行的后台？' : '首次打开管理后台'}</h2>
            </div>
          </div>
          <p>
            {verified
              ? '将打开原来的登录页，继续使用本机已有的账号和数据。'
              : '确认应用来源后，Studio 将检查这台 Mac 上登记的后台。'}
          </p>
          <dl>
            <dt>应用</dt>
            <dd>{app.name}</dd>
            <dt>项目来源</dt>
            <dd>{app.source}</dd>
            <dt>本机登记版本</dt>
            <dd>v{app.version}</dd>
            {verified && (
              <>
                <dt>连接目标</dt>
                <dd>这台 Mac · 本机后台</dd>
                <dt>运行状态</dt>
                <dd className="registered-ready">身份已核验，正在运行</dd>
              </>
            )}
          </dl>
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            <p className="registered-tip">
              {verified
                ? '请在原后台登录。切回首页或关闭 Studio 后，后台仍会运行。'
                : '检查不会启动服务、安装软件或读取业务数据。'}
            </p>
          )}
          <div className="registered-actions">
            <button onClick={() => visitProjectPage(site, 'home')}>
              {verified ? '暂不连接' : '返回首页'}
            </button>
            <button disabled={busy} className="primary" onClick={() => void proceed()}>
              {busy ? '正在核验…' : verified ? '连接并打开' : error ? '重新检查' : '确认并检查'}
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
