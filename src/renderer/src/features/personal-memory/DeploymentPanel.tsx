import { type ReactNode, useEffect, useState, useRef } from 'react'
import type { CloudAccount } from '@shared/ipc/cloud-services'
import { utcMonth, address, type MemoryRequest, type MemoryView } from '@shared/personal-memory'
import { useAppPageStore } from '../../stores/app-page-store'

export type Run = (input: MemoryRequest) => Promise<boolean>
export function DeploymentPanel({
  data,
  run,
  reading,
  knowledge,
}: {
  data: MemoryView
  run: Run
  reading: ReactNode
  knowledge: ReactNode
}) {
  const k = data.knowledge
  const [selected, select] = useState(k.account ?? '')
  const d = data.deploy
  const [accounts, set] = useState<CloudAccount[]>([])
  const [account, choose] = useState(d?.account ?? '')
  const [email, owner] = useState(d?.email ?? '')
  const [existing, reuse] = useState(false)
  const [service, target] = useState('')
  const [change, edit] = useState(false)
  const busy = data.running.includes('deploy')
  const launch = useRef(false)
  useEffect(() => {
    if (!launch.current || !d?.challenge || d.error || change) return
    launch.current = false
    void run({ op: 'open' })
  }, [d, change, run])
  const page = useAppPageStore((s) => s.page)
  useEffect(() => {
    void window.cclinkStudio.cloudServices.settings({ action: 'list' }).then((r) => {
      if (!r.ok) return
      set(r.value.accounts)
      select(
        (old) =>
          old ||
          r.value.accounts.find((a) => a.verified && a.configured && a.access.includes('AISearch'))
            ?.account ||
          '',
      )
      choose(
        (a) => a || r.value.accounts.find((acc) => acc.verified && acc.configured)?.account || '',
      )
    })
  }, [page])
  const configure = (id?: string) =>
    useAppPageStore.getState().openSettings('connections:cloudflare' + (id ? ':' + id : ''))
  const valid = accounts.some((a) => a.account === account && a.configured && a.verified)
  return (
    <>
      <section>
        <h3>Cloudflare · 手机阅读页</h3>
        <p>仅本人可读。部署不上传记忆，另行选择文件夹后生效。</p>
        {(!d || change) && (
          <>
            <div className="pm-row">
              <button aria-pressed={!existing} onClick={() => reuse(false)}>
                一键部署
              </button>
              <button aria-pressed={existing} onClick={() => reuse(true)}>
                复用已有服务
              </button>
            </div>
            <label>
              Studio 连接
              <select value={account} onChange={(e) => choose(e.target.value)}>
                <option value="">请选择账号</option>
                {accounts.map((a) => (
                  <option value={a.account} key={a.account}>
                    {a.alias} · {a.account.slice(-6)}
                    {a.verified ? '' : ' · 待验证'}
                  </option>
                ))}
              </select>
            </label>
            <label>
              本人 Access 登录邮箱
              <input
                type="email"
                value={email}
                placeholder="you@example.com"
                onChange={(e) => owner(e.target.value.trim())}
              />
            </label>
            {existing && (
              <label>
                已有 Studio 服务名（仅限已撤回全部副本）
                <input
                  value={service}
                  onChange={(e) => target(e.target.value.trim())}
                  placeholder="studio-memory-…"
                />
              </label>
            )}
            <p>
              需开通 Cloudflare One 并允许本人登录。授权 D1 和 Workers Scripts 编辑、Access
              组织读取及应用和策略编辑。
              {existing
                ? '核对已有的专用服务。'
                : '自动创建 D1、Worker 和本人访问策略，若未设置 workers.dev 子域名将自动注册。'}
              用量可能产生费用。就绪前会打开浏览器，请本人登录验证。
            </p>
            <button
              className="primary"
              disabled={busy || !valid || !email || (existing && !service)}
              onClick={async () => {
                if (
                  await run({
                    op: 'deploy',
                    account,
                    email,
                    existing: existing ? service : undefined,
                  })
                ) {
                  launch.current = true
                  edit(false)
                }
              }}
            >
              {existing ? '核验并连接' : '一键部署私人阅读服务'}
            </button>
          </>
        )}
        <button onClick={() => configure(d?.account ?? account)}>配置手机阅读页账号与权限</button>
        {d && !change && (
          <>
            <p>
              {accounts.find((a) => a.account === d.account)?.alias ?? d.account} · {d.email}
              <br />
              {d.name}
            </p>
            {d.step < 5 && (
              <ol>
                {[
                  '账号和权限',
                  '专用 D1',
                  'Worker 发布和绑定',
                  '仅本人访问',
                  '登录、只读与撤回验证',
                ].map((s, i) => (
                  <li key={s} className={d.step > i ? 'good' : ''}>
                    {s} ·{' '}
                    {d.step > i
                      ? '已核实'
                      : i === d.step
                        ? d.error
                          ? '失败'
                          : d.challenge
                            ? '等待本人登录'
                            : busy
                              ? '进行中'
                              : '中断'
                        : '等待'}
                  </li>
                ))}
              </ol>
            )}
            {d.db && <small>D1 · {d.db}</small>}
            {d.error && <p role="alert">{d.error}</p>}
            {d.challenge && !d.error && (
              <>
                <p>在浏览器使用上方邮箱登录。Studio 将自动核实测试记录并清理。</p>
                <button className="primary" onClick={() => void run({ op: 'open' })}>
                  登录验证本人身份
                </button>
              </>
            )}
            {d.step < 5 && !busy && (!d.challenge || d.error) && (
              <button
                className="primary"
                onClick={async () => {
                  launch.current = await run({ op: 'retry' })
                }}
              >
                核对资源并继续
              </button>
            )}
            {d.step === 5 && (
              <>
                <p className="good">服务就绪 · 已核实 {data.cloudflare.copies.length} 条</p>
                <p>{address(d)}</p>
                <button onClick={() => void run({ op: 'open' })}>打开私人阅读页</button>
              </>
            )}
            <button
              disabled={
                busy ||
                data.folders.some((f) => f.cloudflare) ||
                !!data.cloudflare.pending.length ||
                !!data.cloudflare.copies.length
              }
              onClick={() => edit(true)}
            >
              更换目标
            </button>
          </>
        )}
        {change && <button onClick={() => edit(false)}>保留原目标</button>}
      </section>
      {reading}
      <section>
        <h3>Agent 知识库</h3>
        <p>
          只需已验证的 Cloudflare 连接，无需 Access 或邮箱。选定正文与搜索词会发往 Cloudflare；900
          次为本机软上限，付费账号超额可能产生费用。
        </p>
        <label>
          知识库账号
          <select
            value={selected}
            onChange={(e) => select(e.target.value)}
            disabled={
              data.running.includes('knowledge') ||
              data.folders.some((f) => f.knowledge) ||
              k.removing > 0
            }
          >
            <option value="">请选择账号</option>
            {accounts.map((a) => (
              <option key={a.account} value={a.account} disabled={!a.verified || !a.configured}>
                {a.alias} · {a.account.slice(-6)}
              </option>
            ))}
          </select>
        </label>
        <p>
          {k.ready ? '已就绪' : '未就绪'} · {k.instance} · 已索引 {k.indexed} · 处理中{' '}
          {k.processing} · 失败 {k.failed} · 待撤回 {k.removing}
        </p>
        <p>本月用量（UTC） {k.usage?.month === utcMonth() ? k.usage.queries : 0} / 900</p>
        {k.removing > 0 && <p className="warn">撤回尚未核实，云端旧副本可能仍可见。</p>}
        <button onClick={() => configure(k.account ?? selected)}>配置知识库账号与权限</button>
        {k.warning && <p className="warn">{k.warning}</p>}
        {k.error && <p role="alert">{k.error}</p>}
        {k.permissionDenied && <p role="alert">请核对 AI Search:Run 权限后重试。</p>}
        {k.blockedMonth === utcMonth() && <p>本月云端查询额度已用完。</p>}
        <button
          disabled={
            !accounts.some((a) => a.verified && a.configured && a.account === selected) ||
            data.running.includes('knowledge')
          }
          onClick={() => void run({ op: 'knowledge', account: selected, revision: data.revision })}
        >
          {data.running.includes('knowledge')
            ? '处理中'
            : selected === k.account
              ? '重试知识库'
              : '启用知识库'}
        </button>
      </section>
      {knowledge}
    </>
  )
}
