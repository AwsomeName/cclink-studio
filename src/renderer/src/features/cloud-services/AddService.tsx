import { useEffect, useState, type ReactNode } from 'react'
import type {
  CloudDraft,
  CloudResource,
  CloudSnapshot,
  CloudWorkspaceInput,
} from '@shared/ipc/cloud-services'

export const environment = { staging: '测试', production: '生产' }
export function TargetDetails({
  root,
  alias,
  target: t,
}: { target: CloudDraft } & ({ root: string; alias?: never } | { alias: string; root?: never })) {
  return (
    <dl>
      {root !== undefined ? (
        <>
          <dt>项目</dt>
          <dd>{root}</dd>
          <dt>账户 ID</dt>
          <dd>{t.account}</dd>
        </>
      ) : (
        <>
          <dt>托管账号</dt>
          <dd>{alias}</dd>
        </>
      )}
      <dt>资源</dt>
      <dd>
        {t.kind} · {t.name}
        {t.name !== t.key && ' · ' + t.key}
      </dd>
      <dt>环境</dt>
      <dd>
        {environment[t.environment]} · {t.alias}
      </dd>
      <dt>用途</dt>
      <dd>{t.pipeline ? '允许单次部署' : '仅查看'}</dd>
      {t.pipeline && (
        <>
          <dt>GitHub</dt>
          <dd>{t.pipeline.repository} · main</dd>
          <dt>工作流</dt>
          <dd>{t.pipeline.workflow}</dd>
          <dt>健康检查</dt>
          <dd>{t.pipeline.health}</dd>
        </>
      )}
    </dl>
  )
}
const steps = ['选择连接', '选择资源', '配置环境', '核对并保存']
export function AddService({
  data,
  root,
  busy,
  settings,
  resume,
  cancel,
  saved,
  feedback,
  call,
}: {
  data: CloudSnapshot
  root: string
  busy: boolean
  settings: () => void
  resume: string
  cancel: () => void
  saved: (id: string) => void
  feedback: ReactNode
  call: (input: CloudWorkspaceInput) => Promise<CloudSnapshot | undefined>
}) {
  const [step, go] = useState(0)
  const [account, pick] = useState(data.accounts.find((a) => a.verified)?.account ?? '')
  const [options, setOptions] = useState<CloudResource[]>([])
  const [query, search] = useState('')
  const [filter, filterBy] = useState('全部')
  const [target, set] = useState<CloudDraft>()
  const [deploy, enable] = useState(false)
  async function discover(account: string) {
    const result = await call({ action: 'discover', account })
    if (!result?.resources) return
    setOptions(result.resources)
    go(1)
    set(undefined)
    enable(false)
    search('')
    filterBy('全部')
  }
  useEffect(() => {
    if (resume) {
      pick(resume)
      void discover(resume)
    }
  }, [resume])
  const matches = options.filter(
    (r) =>
      (filter === '全部' || r.kind === filter) &&
      (r.name + ' ' + r.key).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const valid = [
    data.accounts.some((a) => a.account === account && a.verified),
    !!target,
    !!target?.alias.trim() && (!deploy || !!target?.pipeline),
    !!target,
  ][step]
  async function next() {
    if (!step) return discover(account)
    if (step !== 3) return go(step + 1)
    if (!target) return
    const result = await call({ action: 'bind', target })
    if (result) saved(result.items[result.items.length - 1].id)
  }
  async function match() {
    if (!target) return
    enable(true)
    const result = await call({ action: 'pipeline', target })
    set({ ...target, pipeline: result?.pipeline })
  }
  return (
    <>
      <header>
        <h2>添加云服务</h2>
        {steps.map((title, i) => (
          <small key={i} className={step === i ? 'active' : ''}>
            {i + 1} · {title}
          </small>
        ))}
      </header>
      <main>
        <fieldset disabled={busy}>
          <h2>{steps[step]}</h2>
          {step === 0 && (
            <>
              {data.accounts.map((a) => (
                <label key={a.account} className="cloud-choice">
                  <input
                    type="radio"
                    checked={account === a.account}
                    disabled={!a.verified}
                    onChange={() => pick(a.account)}
                  />
                  <b>{a.alias}</b> · {a.account} · {a.verified ? a.access.join(' / ') : '待连接'}
                </label>
              ))}
              {!data.accounts.length && (
                <p>先在 Studio 设置验证 Cloudflare 账户，验证后自动返回这里。</p>
              )}
              <button onClick={settings}>前往 Studio 设置配置</button>
            </>
          )}
          {step === 1 && (
            <>
              <header>
                <input
                  type="search"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                  placeholder="资源名或 ID"
                />
                {['全部', 'Worker', 'Pages', 'D1'].map((kind) => (
                  <button key={kind} aria-pressed={filter === kind} onClick={() => filterBy(kind)}>
                    {kind}
                  </button>
                ))}
              </header>
              {!matches.length && <p>没有匹配的可见资源。请核对筛选和账户权限。</p>}
              {matches.map((r) => {
                const added = data.items.some(
                  (i) => i.account === account && i.key === r.key && i.kind === r.kind,
                )
                return (
                  <label className="cloud-choice" key={r.kind + r.key}>
                    <input
                      type="radio"
                      checked={target?.key === r.key && target.kind === r.kind}
                      disabled={added}
                      onChange={() => {
                        set({ ...r, alias: r.name.slice(0, 80), environment: 'staging' })
                        enable(false)
                      }}
                    />
                    <b>{r.name}</b> · {r.kind} {r.name !== r.key && r.key}{' '}
                    {added ? ' · 已添加' : ''}
                  </label>
                )
              })}
            </>
          )}
          {step === 2 && target && (
            <>
              <p>
                Cloudflare · {target.kind} · {target.name}
              </p>
              <label>
                项目内名称
                <input
                  value={target.alias}
                  maxLength={80}
                  onChange={(e) => set({ ...target, alias: e.target.value })}
                />
              </label>
              <label>
                环境
                <select
                  value={target.environment}
                  onChange={(e) => {
                    set({
                      ...target,
                      environment: e.target.value as CloudDraft['environment'],
                      pipeline: undefined,
                    })
                    enable(false)
                  }}
                >
                  <option value="staging">测试</option>
                  <option value="production">生产</option>
                </select>
              </label>
              <label className="cloud-choice">
                <input
                  type="radio"
                  checked={!deploy}
                  onChange={() => {
                    enable(false)
                    set({ ...target, pipeline: undefined })
                  }}
                />
                仅查看
              </label>
              {target.kind === 'Worker' ? (
                <>
                  <label className="cloud-choice">
                    <input type="radio" checked={deploy} onChange={() => void match()} />
                    启用单次部署 · GitHub Actions
                  </label>
                  {deploy && (
                    <section>
                      <h3>项目 origin · main</h3>
                      <p>
                        .github/workflows/cclink-{target.environment}-{target.key}.yml
                      </p>
                      {target.pipeline ? (
                        <p>
                          {target.pipeline.repository} · {target.pipeline.health}
                        </p>
                      ) : (
                        <p>请配置 GitHub 连接并按云服务文档适配工作流，或选择仅查看。</p>
                      )}
                      <button onClick={() => void match()}>重新匹配</button>
                    </section>
                  )}
                </>
              ) : (
                <p>{target.kind} 当前仅支持查看。</p>
              )}
            </>
          )}
          {step === 3 && target && (
            <section>
              <TargetDetails target={target} root={root} />
              <p>保存只在当前项目添加关联，不会创建资源或触发部署。</p>
            </section>
          )}
        </fieldset>
        {feedback}
      </main>
      <footer>
        <button disabled={busy} onClick={cancel}>
          取消
        </button>
        <span className="spacer" />
        {step > 0 && (
          <button disabled={busy} onClick={() => go(step - 1)}>
            上一步
          </button>
        )}
        <button disabled={busy || !valid} className="primary" onClick={() => void next()}>
          {step === 3 ? '保存关联（不发布）' : '下一步'}
        </button>
      </footer>
    </>
  )
}
