import { useBackendTitle } from '../hosting/backend-title'
import { useState, useEffect } from 'react'
import { backendDraft, stateLabels, type BackendItem } from '@shared/local-backends'
import { useTabStore } from '../../stores/tab-store'
import { environment } from '../cloud-services/AddService'
import { prefillHostingAgent } from '../cloud-services/CloudProposal'
import { openHosting } from '../personal-app/hosting-navigation'
import { openWebAccountDraftTab } from '../web-resources/open-default-browser-tab'
import { request, useBackendList, refresh } from './local-backend-store'
import { LocalBackendOverview } from './LocalBackendOverview'
import { LocalBackendSettings } from './LocalBackendSettings'
import { LocalBackendLogs } from './LocalBackendLogs'
import { AddLocalBackend } from './AddLocalBackend'
import '../cloud-services/cloud-services.css'
import './local.css'
const tabs = ['概览与运行', '日志', '配置']
export function LocalBackendPage({ root, id }: { root: string; id?: string }) {
  const { items, error } = useBackendList(root)
  const item = items.find((i) => i.id === id)
  useBackendTitle(root, id ? item?.name : '添加本地服务')
  const [tab, select] = useState(0)
  const [notice, show] = useState('')
  const [more, menu] = useState(false)
  const [removing, confirmRemoval] = useState(false)
  const [keys, setKeys] = useState<string[]>()
  const [pending, setPending] = useState<{ fingerprint: string; command: string }>()
  useEffect(() => {
    if (!id) return
    const timer = setInterval(() => {
      if (!document.hidden) void refresh(root)
    }, 3000)
    return () => clearInterval(timer)
  }, [root, id])
  useEffect(() => {
    if (!id || tab !== 2) return
    let live = true
    void request(root, { action: 'status', id })
      .then((r) => {
        if (live) setKeys(r.items[0]?.keys)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [tab, id, root, item?.revision])
  if (!id) return <AddLocalBackend root={root} />
  if (!item)
    return (
      <div className="studio-cloud">
        <main>{error || '正在核对服务，请从侧栏选择已登记的服务。'}</main>
      </div>
    )
  const i: BackendItem = item
  const ask = () =>
    prefillHostingAgent(
      root,
      '请用 local_backend 查询当前项目服务 ' +
        i.id +
        ' 的状态和脱敏日志，分析异常并给出建议。仅分析，不执行变更。',
    )
  async function action(
    action: 'remove' | 'start' | 'stop' | 'restart' | 'open',
    acceptFingerprint?: string,
  ) {
    show('')
    menu(false)
    setPending(undefined)
    const sourceTabId = useTabStore.getState().activeTabId
    try {
      const r = await request(root, {
        action,
        id: i.id,
        ...(acceptFingerprint ? { acceptFingerprint } : {}),
      })
      if (action === 'remove') openHosting(root, { platform: 'local-service' })
      if (r.url) {
        const result = await openWebAccountDraftTab(
          { kind: 'local', path: root },
          { sourceTabId, initialUrl: r.url, title: i.name },
        )
        if (!result.success) show(result.error || '打开失败，请重新核对监听进程')
      }
    } catch (e) {
      const err = e as Error & { command?: string; fingerprint?: string }
      if (err.command && err.fingerprint)
        setPending({ command: err.command, fingerprint: err.fingerprint })
      show(err.message)
    } finally {
      void refresh(root)
    }
  }
  async function toggle(autoStart: boolean) {
    try {
      const draft = backendDraft.strip().parse({ ...i, autoStart })
      await request(root, {
        action: 'configure',
        id: i.id,
        revision: i.revision,
        draft,
        acceptFingerprint: i.approved?.fingerprint,
      })
      await refresh(root)
    } catch (e) {
      show((e as Error).message + '，请在配置页核对并保存')
    }
  }
  const busy = i.code === 'PORT_BUSY'
  const active = !!i.pid || ['starting', 'queued', 'backoff'].includes(i.state)
  return (
    <div className="studio-cloud local-host">
      <header>
        <h2>{i.name}</h2>
        <span className="local-chip">{environment[i.environment]}</span>
        <span className="local-chip">随项目运行</span>
        <span className="local-indicator">
          <i className="hosting-dot" data-state={i.state} />
          {stateLabels[i.state]}
          {i.pid ? ' · PID ' + i.pid : ''}
        </span>
        <div className="spacer" />
        {busy ? (
          <>
            <button onClick={() => void action('start')}>重新检查</button>
            <button onClick={() => select(2)}>修改配置</button>
          </>
        ) : (
          <>
            <button
              disabled={!i.address || i.state !== 'running'}
              className={active ? 'primary' : ''}
              onClick={() => void action('open')}
            >
              打开页面
            </button>
            {active ? (
              <>
                <button onClick={() => void action('restart')}>重启</button>
                <button onClick={() => void action('stop')}>停止</button>
              </>
            ) : (
              <button className="primary" onClick={() => void action('start')}>
                {i.code === 'LEFTOVER_UNVERIFIED'
                  ? '重新核实并启动'
                  : i.state === 'failed'
                    ? '重新启动'
                    : '启动'}
              </button>
            )}
            <button onClick={() => void refresh(root)}>刷新</button>
          </>
        )}
        <button aria-label="更多操作" onClick={() => menu(!more)}>
          ···
        </button>
        {more && (
          <>
            <button
              disabled={!i.address}
              onClick={() => void navigator.clipboard.writeText(i.address!)}
            >
              复制地址
            </button>
            <button onClick={() => confirmRemoval(true)}>移除托管</button>
          </>
        )}
      </header>
      <div className="local-note">关闭项目或退出 Studio 后停止。切换项目和隐藏窗口时继续运行。</div>
      <nav>
        {tabs.map((name, n) => (
          <button key={name} aria-pressed={tab === n} onClick={() => select(n)}>
            {name}
          </button>
        ))}
      </nav>
      <main>
        {removing && (
          <section>
            先停止服务，再删除配置、进程记录和日志。不删除项目文件。
            <button onClick={() => void action('remove')}>确认移除托管</button>
            <button onClick={() => confirmRemoval(false)}>取消</button>
          </section>
        )}
        {(notice || i.reason) && <div role="alert">{notice || i.reason}</div>}
        {i.pending && <p>配置已保存，重启后生效。</p>}
        {(pending || i.code === 'COMMAND_CHANGED') && (
          <section>
            上次确认<pre>{i.approved?.command}</pre>新命令<pre>{pending?.command ?? i.command}</pre>
            <button
              onClick={() =>
                void action(i.pid ? 'restart' : 'start', pending?.fingerprint ?? i.fingerprint)
              }
            >
              {i.pid ? '确认新命令并重启' : '确认新命令并启动'}
            </button>
          </section>
        )}
        {tab === 0 && <LocalBackendOverview root={root} item={i} ask={ask} toggle={toggle} />}
        {tab === 1 && <LocalBackendLogs root={root} id={id} ask={ask} />}
        {tab === 2 && (
          <LocalBackendSettings
            key={i.revision}
            root={root}
            initial={backendDraft.strip().parse(i)}
            item={i}
            keys={keys}
            remove={() => confirmRemoval(true)}
          />
        )}
      </main>
    </div>
  )
}
