import { phases } from './deployment-phases'
import { useBackendTitle } from '../hosting/backend-title'
import { publishCloud, useCloudChanges, useCloudSnapshot } from './cloud-store'
import type { HostingTarget } from '@shared/backend-hosting'
import { openHosting } from '../personal-app/hosting-navigation'
import { CloudInsights } from './CloudInsights'
import { askCloudAgent, useCloudLink } from './CloudProposal'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useEffect, useState, useRef, useCallback } from 'react'
import {
  pending,
  type CloudWorkspaceInput,
  type Review,
  type CloudItem,
} from '@shared/ipc/cloud-services'
import { waitForSettingsNavigationIdle, useAppPageStore } from '../../stores/app-page-store'
import { IconCloud } from '../../components/common/Icons'
import { AddService, TargetDetails, environment } from './AddService'
import './cloud-services.css'

function History({ item }: { item: CloudItem }) {
  return (
    <section>
      <h3>版本与发布</h3>
      {item.history.length === 0
        ? '暂无通过 Studio 发起的部署'
        : item.history.map((op) => (
            <div key={op.operation} className="cloud-run">
              <b>
                {op.rollback ? '回滚' : '部署'} · {phases[op.phase]}
              </b>
              {op.rollback && (
                <div>
                  目标版本 <code>{op.rollback}</code>
                </div>
              )}{' '}
              · {new Date(op.started).toLocaleString()} · {op.result}
              <div>
                {op.rollback ? '流水线提交' : '提交'} <code>{op.sha}</code>
              </div>
              {op.version && (
                <div>
                  流量版本 <code>{op.version}</code>
                </div>
              )}
              <div>
                操作 <code>{op.operation}</code>
              </div>
              {op.run && (
                <div>
                  GitHub Actions ·{' '}
                  <code>
                    https://github.com/{item.pipeline?.repository}/actions/runs/{op.run}
                  </code>
                </div>
              )}
            </div>
          ))}
    </section>
  )
}
export function CloudPage({ root, target }: { root: string; target?: HostingTarget }) {
  useCloudChanges(root)
  const page = useAppPageStore((s) => s.page)
  const data = useCloudSnapshot(root)
  const generation = useWorkspaceStore((s) => s.generation)
  const cloud = target?.platform === 'cloudflare' ? target : undefined
  const selected = cloud?.id
  const select = (id?: string) => openHosting(root, { platform: 'cloudflare', id })
  const [view, show] = useState<
    'list' | 'add' | 'remove' | 'history' | 'logs' | 'usage' | 'versions'
  >(cloud?.add ? 'add' : 'list')
  const [review, setReview] = useState<Review>()
  const dispatched = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!review) return
    return () => {
      if (dispatched.current !== review.ticket)
        void window.cclinkStudio.cloudServices
          .workspace(root, { action: 'cancel', ticket: review.ticket })
          .catch(() => {})
    }
  }, [review, root])
  const [busy, setBusy] = useState(false)
  const [message, notify] = useState('')
  const [loaded, ready] = useState(false)
  const [verified, mark] = useState('')
  const [resume, resumeAt] = useState('')
  const epoch = useRef(0)
  const verifiedAccount = useCloudLink((s) =>
    s.resume?.root === root && s.resume.generation === generation ? s.resume : undefined,
  )
  useEffect(() => {
    if (!verifiedAccount || !loaded || busy || page !== 'workbench') return
    useCloudLink.setState({ resume: undefined })
    show('add')
    resumeAt(verifiedAccount.account)
  }, [verifiedAccount, loaded, busy, page])
  const item = selected ? data.items.find((i) => i.id === selected) : data.items[0]
  useBackendTitle(root, cloud?.add ? '添加云服务' : item?.alias)
  const account = data.accounts.find((a) => a.account === item?.account)
  const connected = !!account?.verified
  const operation = item?.history[0]
  const waiting = pending(operation)
  const blocked =
    busy || !connected || !!waiting || verified !== item?.id || item?.last?.traffic !== 100
  const call = useCallback(
    async (input: CloudWorkspaceInput) => {
      const n = ++epoch.current
      setBusy(true)
      notify('')
      try {
        const result = await window.cclinkStudio.cloudServices.workspace(root, input)
        if (epoch.current !== n) {
          if (input.action === 'review' && result.ok && result.value.review)
            void window.cclinkStudio.cloudServices
              .workspace(root, { action: 'cancel', ticket: result.value.review.ticket })
              .catch(() => {})
          return
        }
        if (!result.ok) {
          notify(result.error)
          mark('')
          return
        }
        publishCloud(root, generation, result.value)
        ready(true)
        notify(result.value.warnings?.join(' · ') ?? '')
        if (input.action === 'status') mark(input.id)
        return result.value
      } catch {
        if (epoch.current === n) {
          notify('操作中断，请刷新原记录核对状态。')
          mark('')
        }
      } finally {
        if (epoch.current === n) setBusy(false)
      }
    },
    [root, generation],
  )
  useEffect(() => {
    if (page === 'workbench') void call({ action: 'list' })
    return () => {
      epoch.current++
      mark('')
      setReview(undefined)
    }
  }, [call, page])
  const id = item?.id
  const details = view !== 'remove' && view !== 'add'
  const link = useCloudLink((s) =>
    s.request?.root === root && s.request.generation === generation ? s.request : undefined,
  )
  useEffect(() => {
    if (!link || page !== 'workbench' || busy || !loaded) return
    useCloudLink.setState({ request: undefined })
    if (link.generation !== useWorkspaceStore.getState().generation) return
    if (!details || review) {
      notify('请先完成当前操作，再让 Agent 重新提案')
      return
    }
    const token = ++epoch.current
    setBusy(true)
    void window.cclinkStudio.cloudServices
      .workspace(root, { action: 'proposal', conversation: link.conversation, run: link.run })
      .then(
        (response) => {
          if (token !== epoch.current) return
          setBusy(false)
          const found = response.ok ? response.value.review : undefined
          if (
            !found ||
            found.ticket !== link.ticket ||
            (selected && found.binding.id !== selected)
          ) {
            notify('Agent 提案已失效，请重新发起')
            return
          }
          setReview(found)
          notify('')
        },
        () => {
          if (token === epoch.current) {
            setBusy(false)
            notify('提案读取失败')
          }
        },
      )
    // The request is consumed once. Dispatch still rechecks workspace generation and binding.
  }, [link, root, page, busy, loaded, details, review, selected])
  useEffect(() => {
    if (
      page === 'workbench' &&
      id &&
      connected &&
      details &&
      !review &&
      !link &&
      verified !== id &&
      !message &&
      !busy
    )
      void call({ action: 'status', id })
  }, [id, connected, details, page, call, review, busy, message, verified, link])
  useEffect(() => {
    if (
      link ||
      review ||
      page !== 'workbench' ||
      !waiting ||
      busy ||
      !id ||
      !connected ||
      !details ||
      message
    )
      return
    const timer = setInterval(() => {
      if (!document.hidden) void call({ action: 'status', id })
    }, 8000)
    return () => clearInterval(timer)
  }, [waiting, busy, id, connected, details, message, page, call, link, review])
  function back() {
    if (cloud?.add) select()
    show('list')
    setReview(undefined)
    resumeAt('')
    notify('')
  }
  useEffect(() => {
    if (page !== 'workbench' || busy || (view === 'list' && !review)) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        back()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [page, busy, view, review])
  function settings(fromAdd = false) {
    resumeAt('')
    useAppPageStore.getState().openSettings(
      'connections:cloudflare' + (!fromAdd && account ? ':' + account.account : ''),
      fromAdd
        ? async (account) => {
            // Settings owns a fixed workspace. The originating page can unmount while it is open.
            const app = useAppPageStore.getState()
            app.showWorkbench()
            await waitForSettingsNavigationIdle()
            const state = useWorkspaceStore.getState()
            const ref = state.activeWorkspaceRef
            if (
              useAppPageStore.getState().page !== 'workbench' ||
              state.committing ||
              app.settingsRequest !== useAppPageStore.getState().settingsRequest
            )
              return
            if (ref.kind !== 'local' || ref.path !== root) return
            openHosting(root, { platform: 'cloudflare', add: true })
            useCloudLink.setState({ resume: { root, generation: state.generation, account } })
          }
        : undefined,
    )
  }
  const feedback = (
    <>
      {busy && <span role="status">正在处理…</span>}
      {message && <div role="alert">{message}</div>}
    </>
  )
  if (view === 'add')
    return (
      <div className="studio-cloud">
        <AddService
          root={root}
          data={data}
          call={call}
          busy={busy}
          settings={() => settings(true)}
          resume={resume}
          feedback={feedback}
          cancel={back}
          saved={(key) => {
            show('list')
            select(key)
          }}
        />
      </div>
    )
  if (review)
    return (
      <div className="studio-cloud">
        <header>
          <h2>
            {review.proposedBy ? 'Agent 提案 · ' : ''}审查{review.rollback ? '回滚' : '部署'} ·{' '}
            {environment[review.binding.environment]}
          </h2>
        </header>
        <main>
          <section>
            <h3>确认本次发布目标</h3>
            <TargetDetails root={root} target={review.binding} />
            <dl>
              <dt>当前流量版本</dt>
              <dd>{review.version}</dd>
              {review.rollback && (
                <>
                  <dt>回滚目标版本</dt>
                  <dd>{review.rollback}</dd>
                </>
              )}
              <dt>{review.rollback ? '工作流提交' : '目标提交'} · main</dt>
              <dd>{review.sha}</dd>
            </dl>
          </section>
          {review.rollback ? (
            <div role="alert">
              将通过项目工作流把 100%
              流量切换到历史版本，并恢复对应配置。请核对绑定、资源和数据兼容性。D1、KV、R2
              数据不会回滚。
            </div>
          ) : (
            <p>
              将触发一次 GitHub Actions，目标为该 Worker
              的全部流量。只发布上方已推送的提交，不包含本机改动。请核对项目流水线和审批规则。
            </p>
          )}
          {feedback}
        </main>
        <footer>
          <button disabled={busy} onClick={back}>
            取消
          </button>
          <button
            className="primary"
            disabled={busy}
            onClick={async () => {
              if (dispatched.current === review.ticket) return
              dispatched.current = review.ticket
              const result = await call({ action: 'deploy', ticket: review.ticket })
              setReview(undefined)
              show('history')
              if (!result) mark('')
            }}
          >
            确认{review.rollback ? '回滚' : '部署'}到{environment[review.binding.environment]}
          </button>
        </footer>
      </div>
    )
  return (
    <div className="studio-cloud">
      <main>
        {feedback}
        {!loaded && !busy && (
          <button onClick={() => void call({ action: 'list' })}>重新读取</button>
        )}
        {loaded && !item && (
          <div className="cloud-empty">
            <IconCloud size={34} />
            <h2>{selected ? '该服务已移除，请从左侧选择' : '添加这个项目使用的云服务'}</h2>
            {!selected && <p>关联已有的 Cloudflare Worker、Pages 或 D1。仅在当前项目展示。</p>}
            <button
              disabled={busy}
              className="primary"
              onClick={() => openHosting(root, { platform: 'cloudflare', add: true })}
            >
              添加云服务
            </button>
          </div>
        )}
        {item && (
          <>
            <header>
              <h2>{item.alias}</h2>
              <small>
                {environment[item.environment]} · Cloudflare {item.kind}
              </small>
              <span className="spacer" />
              <button
                disabled={busy || !connected}
                onClick={() => void call({ action: 'status', id: item.id })}
              >
                {waiting ? '重查原部署' : '刷新状态'}
              </button>
              {item.pipeline && (
                <button
                  className="primary"
                  disabled={blocked}
                  onClick={async () =>
                    setReview((await call({ action: 'review', id: item.id }))?.review)
                  }
                >
                  部署更新
                </button>
              )}
              {item.pipeline && (
                <button disabled={blocked} onClick={() => show('versions')}>
                  回滚
                </button>
              )}
              <details
                className="cloud-more"
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false
                }}
              >
                <summary aria-label="更多服务操作">···</summary>
                <div>
                  <button disabled={busy} onClick={() => settings()}>
                    连接设置
                  </button>
                  <button
                    disabled={busy || !!waiting}
                    onClick={(e) => {
                      e.currentTarget.closest('details')!.open = false
                      show('remove')
                    }}
                  >
                    移除关联
                  </button>
                </div>
              </details>
            </header>
            {!connected && <div role="alert">连接未验证或已断开，请在连接设置中恢复。</div>}
            {view === 'remove' && (
              <section>
                仅从当前项目移除「{item.alias}」及本地发布记录，不删除云端资源。
                <footer>
                  <button onClick={back} disabled={busy}>
                    取消
                  </button>
                  <button
                    disabled={busy}
                    onClick={async () => {
                      if (await call({ action: 'unbind', id: item.id })) {
                        back()
                        select()
                      }
                    }}
                  >
                    确认移除
                  </button>
                </footer>
              </section>
            )}
            {operation && (
              <p>
                <b>{phases[operation.phase]}</b> · {operation.sha.slice(0, 10)} {operation.result}
              </p>
            )}
            <nav>
              <button aria-pressed={view === 'list'} onClick={() => show('list')}>
                概览与运行
              </button>
              <button
                aria-pressed={view === 'history' || view === 'versions'}
                onClick={() => show('history')}
              >
                部署与版本
              </button>
              <button
                aria-pressed={view === 'logs' || view === 'usage'}
                onClick={() => show('usage')}
              >
                日志与用量
              </button>
              <span className="spacer" />
              <button
                disabled={!connected}
                onClick={() =>
                  askCloudAgent(
                    root,
                    item,
                    view === 'usage' || view === 'logs' || view === 'versions' ? view : 'status',
                  )
                }
              >
                请 Agent 分析
              </button>
            </nav>
            {(view === 'logs' || view === 'usage') && (
              <nav>
                <button aria-pressed={view === 'usage'} onClick={() => show('usage')}>
                  用量
                </button>
                <button aria-pressed={view === 'logs'} onClick={() => show('logs')}>
                  日志
                </button>
              </nav>
            )}
            {(view === 'history' || view === 'versions') && item.kind === 'Worker' && (
              <nav>
                <button aria-pressed={view === 'history'} onClick={() => show('history')}>
                  发布记录
                </button>
                <button
                  disabled={!connected}
                  aria-pressed={view === 'versions'}
                  onClick={() => show('versions')}
                >
                  历史全量版本
                </button>
              </nav>
            )}
            {view === 'logs' || view === 'usage' || view === 'versions' ? (
              connected && (
                <CloudInsights
                  key={item.id + view}
                  root={root}
                  item={item}
                  action={view}
                  blocked={blocked || !item.pipeline}
                  rollback={async (rollback) =>
                    setReview((await call({ action: 'review', id: item.id, rollback }))?.review)
                  }
                />
              )
            ) : view === 'history' ? (
              <>
                {item.pipeline && (
                  <button disabled={blocked} onClick={() => askCloudAgent(root, item, 'deploy')}>
                    请 Agent 提议部署
                  </button>
                )}
                <History item={item} />
              </>
            ) : (
              <div className="cloud-grid">
                <section>
                  <h3>
                    Cloudflare · {verified === item.id && connected ? '已回读' : '上次记录，非实时'}
                  </h3>
                  <dl>
                    <dt>状态</dt>
                    <dd>{item.last?.summary ?? '尚未查询'}</dd>
                    {item.pipeline && (
                      <>
                        <dt>上次发布的健康检查</dt>
                        <dd>
                          {operation?.phase === 'verified'
                            ? '已通过 · 发布于 ' + new Date(operation.started).toLocaleString()
                            : '无通过证据'}
                        </dd>
                      </>
                    )}
                    <dt>查询时间</dt>
                    <dd>{item.last && new Date(item.last.checked).toLocaleString()}</dd>
                    {item.last?.version && (
                      <>
                        <dt>版本 / 部署 ID</dt>
                        <dd>{item.last.version}</dd>
                      </>
                    )}
                    {item.last?.traffic !== undefined && (
                      <>
                        <dt>流量</dt>
                        <dd>{item.last.traffic}%</dd>
                      </>
                    )}
                    {item.last?.bytes !== undefined && (
                      <>
                        <dt>数据库大小</dt>
                        <dd>{item.last.bytes.toLocaleString()} B</dd>
                      </>
                    )}
                    {item.last?.updated && (
                      <>
                        <dt>更新时间</dt>
                        <dd>{new Date(item.last.updated).toLocaleString()}</dd>
                      </>
                    )}
                  </dl>
                  {item.pipeline && item.last?.traffic !== 100 && (
                    <p>仅在单一版本接收全部流量时开放部署。</p>
                  )}
                </section>
                <section>
                  <h3>项目关联 · {item.pipeline ? '可部署' : '仅查看'}</h3>
                  <TargetDetails target={item} alias={account?.alias || '未连接'} />
                </section>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  )
}
