import { useEffect, useState } from 'react'
import type {
  CloudAccount,
  CloudSettingsInput,
  CloudChecks,
  CloudSnapshot,
} from '@shared/ipc/cloud-services'
import { useAppPageStore } from '../../stores/app-page-store'

import './cloudflare-connection.css'
const labels = {
  AISearch: 'AI Search',
  D1: 'D1',
  Worker: 'Workers',
  accessOrg: 'Access 组织',
  accessApps: 'Access 应用',
  Pages: 'Pages',
}
export function connectionName(a: CloudAccount) {
  return (a.alias === a.account ? '' : a.alias + ' · ') + '…' + a.account.slice(-6)
}
export function connectionChecks(snapshot?: CloudSnapshot, account?: CloudAccount) {
  const checks = snapshot?.checks
  if (!checks || !account?.configured || checks.account !== account.account) return
  const previous = snapshot.accounts.find((a) => a.account === account.account)
  return previous?.configured && previous.verified === account.verified ? checks : undefined
}
export function CloudChecksRow({
  account,
  checks,
}: {
  account?: CloudAccount
  checks?: CloudChecks
}) {
  return (
    <div
      className="cf-checks"
      title="仅核对列表和组织读取。写入、部署与搜索运行权限由实际操作核验。"
    >
      {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => {
        const state =
          checks?.[key] ??
          (account?.verified && account.configured && account.access.includes(key)
            ? 'readable'
            : 'unknown')
        return (
          <span key={key} className={state}>
            {labels[key]} {{ readable: '可读', denied: '读取被拒', unknown: '未能确认' }[state]}
          </span>
        )
      })}
    </div>
  )
}
interface SettingsProps {
  busy: boolean
  writable: boolean
  setBusy: (value: boolean) => void
  setDirty: (value: boolean) => void
  refresh: () => Promise<void>
}
export function CloudflareSettings(props: SettingsProps) {
  return <CloudflareConnectionForm {...props} />
}
export function CloudflareConnectionForm({
  busy,
  writable,
  setBusy,
  setDirty,
  refresh,
  memory,
}: SettingsProps & {
  memory?: {
    requested: string
    snapshot?: CloudSnapshot
    saved: (value: CloudSnapshot, account: string) => void
    rechecked: (checks: CloudChecks, verified?: string) => void
  }
}) {
  const [checks, setChecks] = useState<CloudChecks>()
  const [failed, setFailed] = useState(false)
  const [accounts, setAccounts] = useState<CloudAccount[]>([])
  const [selected, select] = useState('')
  const [account, setAccount] = useState('')
  const [alias, setAlias] = useState('')
  const [token, setToken] = useState('')
  const [message, notify] = useState('')
  const [confirm, ask] = useState(false)
  const [loaded, ready] = useState(false)
  const current = accounts.find((a) => a.account === selected)
  const evidence =
    checks ?? (!failed && !token ? connectionChecks(memory?.snapshot, current) : undefined)
  const dirty = !!token || alias !== (current?.alias ?? '') || account !== selected
  const valid =
    !!alias.trim() &&
    /^[a-f0-9]{32}$/.test(account) &&
    (!!token.trim() || current?.configured) &&
    (selected || !accounts.some((a) => a.account === account))
  function clearEvidence() {
    setChecks(undefined)
    setFailed(false)
    notify('')
  }
  function choose(a?: CloudAccount) {
    clearEvidence()
    select(a?.account ?? '')
    setAccount(a?.account ?? '')
    setAlias(a?.alias ?? '')
    setToken('')
    ask(false)
  }
  useEffect(() => {
    setDirty(dirty)
    return () => setDirty(false)
  }, [dirty, setDirty])
  useEffect(() => {
    let alive = true
    void window.cclinkStudio.cloudServices
      .settings({ action: 'list' })
      .then((r) => {
        if (!alive) return
        if (!r.ok) {
          notify(r.error)
          return
        }
        setAccounts(r.value.accounts)
        const requested =
          memory?.requested ?? useAppPageStore.getState().settingsSection?.split(':')[2]
        const match = r.value.accounts.find((a) => a.account === requested)
        choose(match ?? (memory ? undefined : r.value.accounts[0]))
        if (memory && requested && !match) setAccount(requested)
        ready(true)
      })
      .catch(() => {
        if (alive) notify('读取连接失败，请重新打开设置')
      })
    return () => {
      alive = false
    }
  }, [])
  async function run(input: CloudSettingsInput) {
    const request = useAppPageStore.getState().settingsRequest
    setBusy(true)
    notify('')
    try {
      const result = await window.cclinkStudio.cloudServices.settings(input)
      if (!result.ok) {
        setFailed(true)
        const evidence = result.checks?.account === account ? result.checks : undefined
        setChecks(evidence)
        if (
          input.action === 'save' &&
          input.verify &&
          !input.token &&
          current?.configured &&
          evidence
        )
          memory?.rechecked(evidence, current.verified)
        notify('未保存。' + (current?.configured ? '原连接保留。' : '') + result.error)
        return
      }
      const { accounts, warnings } = result.value
      setAccounts(accounts)
      choose(accounts.find((a) => a.account === account))
      const evidence = result.value.checks?.account === account ? result.value.checks : undefined
      setChecks(evidence)
      memory?.saved({ ...result.value, checks: evidence }, account)
      notify(
        [
          input.action === 'disconnect'
            ? '密钥已删除，原关联保留。'
            : input.action === 'save' && input.verify
              ? '验证通过'
              : '已保存，验证后可用。',
          ...(!result.value.checks ? (warnings ?? []) : []),
        ].join(' · '),
      )
      await refresh()
      const state = useAppPageStore.getState()
      if (
        input.action === 'save' &&
        input.verify &&
        !memory &&
        request === state.settingsRequest &&
        state.page === 'settings'
      )
        state.onCloudVerified?.(account)
    } catch {
      notify('连接操作异常，请重新读取连接状态')
    } finally {
      setToken('')
      setBusy(false)
    }
  }
  const save = (verify: boolean) =>
    void run({ action: 'save', alias, account, token: token.trim() || undefined, verify })
  const disabled = busy || !loaded || !writable
  return (
    <div className="connections-detail mc-card connections-card">
      <div className="connections-detail-heading">
        {!memory && <h2>Cloudflare</h2>}
        <span className={'connections-status ' + (current?.verified ? 'success' : '')}>
          {busy
            ? '处理中…'
            : current?.verified
              ? '已验证'
              : current?.configured
                ? '待验证'
                : current
                  ? '已断开'
                  : '未配置'}
        </span>
      </div>
      <div className="connections-card-body">
        <p className="connections-description">
          同账号共用一个 API
          Token。更换后影响关联项目、知识库和阅读页。凭证保存在本机受限明文文件，验证和调用直连
          Cloudflare。
        </p>
        <div className="cf-guide">
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              try {
                const result = await window.cclinkStudio.cloudServices.settings({
                  action: 'openTokenPage',
                })
                if (!result.ok) notify(result.error)
              } catch {
                notify('未能打开 Cloudflare 创建页')
              }
            }}
          >
            打开 Cloudflare 创建页 ↗
          </button>
          <strong>创建单个全权限 Token</strong>
          <p>
            Create token → Start from scratch，仅选目标账号。Account policy → Bulk Select → Select
            all（Add all Read &amp; Write permissions）→ No expiration。
          </p>
          <p>长期全权令牌泄露风险高，也可按需授权。请勿填写 Global API Key。</p>
        </div>
        <fieldset className="connections-form" disabled={disabled || confirm}>
          {accounts.length > 0 && (
            <label>
              连接
              <select
                disabled={dirty}
                value={selected}
                onChange={(e) => choose(accounts.find((a) => a.account === e.target.value))}
              >
                {accounts.map((a) => (
                  <option key={a.account} value={a.account}>
                    {connectionName(a)}
                  </option>
                ))}
                <option value="">＋ 添加账户</option>
              </select>
            </label>
          )}
          <label>
            连接别名
            <input
              maxLength={80}
              placeholder="例如，星河团队"
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
            />
          </label>
          <label>
            Cloudflare 账户 ID
            <input
              disabled={!!selected}
              maxLength={32}
              autoComplete="off"
              placeholder="控制台中的 32 位 Account ID"
              value={account}
              onChange={(e) => {
                clearEvidence()
                setAccount(e.target.value.trim().toLowerCase())
              }}
            />
          </label>
          {!selected && accounts.some((a) => a.account === account) && (
            <p role="alert">该账户已存在，请撤销输入后选择已有连接。</p>
          )}
          <label>
            API Token
            <input
              type="password"
              autoComplete="off"
              maxLength={512}
              value={token}
              onChange={(e) => {
                clearEvidence()
                setToken(e.target.value)
              }}
              placeholder={
                current?.configured ? '已保存 · 填写新 Token 可更换' : '输入 Cloudflare API Token'
              }
            />
          </label>
        </fieldset>
        {failed && checks && <strong>本次验证失败 · 未替换已有凭证</strong>}
        {(current || checks) && (
          <CloudChecksRow account={failed ? undefined : current} checks={evidence} />
        )}
        <p className="connections-usage">
          按需授予 Workers Scripts、Pages 或 D1 读取权限。记忆知识库需 AI Search:Edit 和 AI
          Search:Run。列表验证仅确认可读，首次搜索时核验 Run 权限。部署使用项目 GitHub
          Actions，云端写入密钥由项目流水线管理。
        </p>
        {current && (
          <p className="connections-description">
            {current.projects} 个项目使用
            {current.verified && ' · 上次验证 ' + new Date(current.verified).toLocaleString()}
          </p>
        )}
        {!writable && <p role="alert">本机凭证存储暂不可写</p>}
        {message && (
          <p role="status" className="connections-feedback">
            {message}
          </p>
        )}
      </div>
      {confirm && (
        <div className="mc-confirm-bar" role="alert">
          <div className="mc-confirm-text">
            <strong>确认删除 Cloudflare 密钥？</strong>
            <small>
              将暂停 {current?.projects}{' '}
              个项目的访问，保留项目关联和云端资源。若已同步记忆，请先在顶栏「记忆」中撤回。
            </small>
          </div>
          <div className="mc-inline">
            <button
              type="button"
              disabled={disabled}
              className="mc-danger-solid mc-btn-sm"
              onClick={() => void run({ action: 'disconnect', account })}
            >
              确认删除密钥
            </button>
            <button type="button" className="mc-btn-sm" disabled={busy} onClick={() => ask(false)}>
              取消
            </button>
          </div>
        </div>
      )}
      <div className="connections-card-foot">
        <div>
          {!memory && current?.configured && (
            <button
              type="button"
              disabled={disabled || dirty || confirm}
              className="mc-remove mc-btn-sm"
              onClick={() => ask(true)}
            >
              删除密钥
            </button>
          )}
        </div>
        <div className="mc-inline">
          {dirty && (
            <button
              type="button"
              className="mc-btn-sm"
              disabled={busy || confirm}
              onClick={() => choose(current)}
            >
              撤销输入
            </button>
          )}
          {!memory && !current?.verified && (
            <button
              type="button"
              className="mc-btn-sm"
              disabled={disabled || !valid || !dirty || confirm}
              onClick={() => save(false)}
            >
              仅保存
            </button>
          )}
          <button
            type="button"
            className="mc-primary mc-btn-sm"
            disabled={disabled || !valid || confirm}
            onClick={() => save(true)}
          >
            {current?.configured && !dirty ? '验证连接' : '保存并验证'}
          </button>
        </div>
      </div>
    </div>
  )
}
