import { useState, type ReactNode } from 'react'
import { utcMonth, type MemoryView, type Note, type Folder } from '@shared/personal-memory'
import { connectionName } from '../../components/settings/CloudflareSettings'
import type { ConnectionProps } from './DeploymentPanel'
import { SearchTest } from './SearchTest'

export function KnowledgeStatus({
  data,
  note,
  folder,
}: {
  data: MemoryView
  note: Note
  folder: Folder
}) {
  const items = data.knowledgeItems?.filter((i) => i.id === note.id)
  const current = items?.find((i) => i.version === note.version && i.state !== 'removing')
  const text = !data.knowledge.instance
    ? '未启用'
    : !data.knowledge.ready
      ? '启用未完成'
      : !note.enabled
        ? '条目已停用'
        : !folder.search
          ? '未允许搜索'
          : !folder.knowledge
            ? '文件夹未加入'
            : !current
              ? '未能确认'
              : { indexed: '已索引', failed: '失败', processing: '处理中', removing: '待撤回' }[
                  current.state
                ] +
                ' · v' +
                note.version
  return (
    <span>
      {items
        ?.filter((i) => i.state === 'removing')
        .map((i) => (
          <span key={i.version} className="warn">
            待撤回 v{i.version} ·{' '}
          </span>
        ))}
      <span className={current?.state === 'indexed' ? 'good' : ''}>{text}</span>
    </span>
  )
}
export function KnowledgePanel({
  data,
  run,
  accounts,
  account,
  choose,
  configure,
  children,
}: ConnectionProps & { children: ReactNode }) {
  const k = data.knowledge
  const [submitting, setSubmitting] = useState(false)
  const busy = submitting || data.running.includes('knowledge')
  const used = k.usage?.month === utcMonth() ? k.usage.queries : 0
  const valid = accounts.some((a) => a.account === account && a.configured && a.verified)
  return (
    <>
      <div className="pm-row">
        <strong>Agent 知识库 · Cloudflare AI Search</strong>
        <span className="spacer" />
        {k.account &&
        accounts.some((a) => a.account !== k.account && a.configured && a.verified) ? (
          <select
            aria-label="知识库账号"
            value={account}
            disabled={busy || data.folders.some((f) => f.knowledge) || k.removing > 0}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">请选择账号</option>
            {k.account && !accounts.some((a) => a.account === k.account) && (
              <option value={k.account} disabled>
                …{k.account.slice(-6)} · 已断开
              </option>
            )}
            {accounts.map((a) => (
              <option key={a.account} value={a.account} disabled={!a.configured || !a.verified}>
                {connectionName(a)}
              </option>
            ))}
          </select>
        ) : null}
        <button
          className="primary"
          disabled={busy || !valid}
          onClick={async () => {
            setSubmitting(true)
            try {
              await run({ op: 'knowledge', account, revision: data.revision })
            } finally {
              setSubmitting(false)
            }
          }}
        >
          {busy
            ? '处理中'
            : account === k.account
              ? '重试知识库'
              : k.instance
                ? '切换并启用知识库'
                : '一键启用知识库'}
        </button>
      </div>
      <p>
        {k.instance ? (
          <span className={k.ready ? 'good' : ''}>
            {k.ready ? '已就绪' : '启用未完成'} · {k.instance}
          </span>
        ) : (
          '创建时关闭公开端点'
        )}{' '}
        · 无需 R2、Access 或邮箱。需 AI Search:Edit 和 AI Search:Run。
      </p>
      {!valid && (
        <div className="pm-row warn">
          先选择已验证的 Cloudflare 连接。
          <button onClick={() => configure(account)}>配置知识库账号与权限</button>
        </div>
      )}
      <div className="pm-metrics">
        {Object.entries({
          已索引: k.indexed,
          处理中: k.processing,
          失败: k.failed,
          待撤回: k.removing,
        }).map(([label, n]) => (
          <div key={label}>
            <small>{label} </small>
            <b className={n ? (label === '已索引' ? 'good' : 'warn') : ''}>{n}</b>
          </div>
        ))}
      </div>
      <div className="pm-row">
        <small>本月查询（UTC） {used} / 900</small>
        <progress aria-label="本月云端查询次数" max={900} value={used} />
        <small>本机软上限 · 超额后仅在本机检索</small>
      </div>
      {k.removing > 0 && <p className="warn">撤回尚未核实，云端旧副本可能仍可见。</p>}
      {k.warning && <p className="warn">{k.warning}</p>}
      {k.error && <p role="alert">{k.error}</p>}
      {k.permissionDenied && <p role="alert">请核对 AI Search:Run 权限后重试。</p>}
      {k.blockedMonth === utcMonth() && <p>本月云端查询额度已用完。</p>}
      {k.writeBlockedMonth === utcMonth() && <p>本月云端写入已暂停。</p>}
      {children}
      <SearchTest data={data} run={run} />
    </>
  )
}
