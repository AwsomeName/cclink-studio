import { useEffect, useState } from 'react'
import type { CloudAccount, CloudSettingsInput } from '@shared/ipc/cloud-services'
import { useAppPageStore } from '../../stores/app-page-store'

export function CloudflareSettings({
  busy,
  writable,
  setBusy,
  setDirty,
  refresh,
}: {
  busy: boolean
  writable: boolean
  setBusy: (value: boolean) => void
  setDirty: (value: boolean) => void
  refresh: () => Promise<void>
}) {
  const [accounts, setAccounts] = useState<CloudAccount[]>([])
  const [selected, select] = useState('')
  const [account, setAccount] = useState('')
  const [alias, setAlias] = useState('')
  const [token, setToken] = useState('')
  const [message, notify] = useState('')
  const [confirm, ask] = useState(false)
  const [loaded, ready] = useState(false)
  const current = accounts.find((a) => a.account === selected)
  const dirty = !!token || alias !== (current?.alias ?? '') || account !== selected
  const valid =
    !!alias.trim() &&
    /^[a-f0-9]{32}$/.test(account) &&
    (!!token.trim() || current?.configured) &&
    (selected || !accounts.some((a) => a.account === account))
  function choose(a?: CloudAccount) {
    select(a?.account ?? '')
    setAccount(a?.account ?? '')
    setAlias(a?.alias ?? '')
    setToken('')
    ask(false)
    notify('')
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
        const requested = useAppPageStore.getState().settingsSection?.split(':')[2]
        choose(r.value.accounts.find((a) => a.account === requested) ?? r.value.accounts[0])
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
        notify(result.error)
        return
      }
      const { accounts, warnings } = result.value
      setAccounts(accounts)
      choose(accounts.find((a) => a.account === account))
      notify(
        [
          input.action === 'disconnect'
            ? '密钥已删除，原关联保留。'
            : input.action === 'save' && input.verify
              ? '验证通过'
              : '已保存，验证后可用。',
          ...(warnings ?? []),
        ].join(' · '),
      )
      await refresh()
      const state = useAppPageStore.getState()
      if (
        input.action === 'save' &&
        input.verify &&
        request === state.settingsRequest &&
        state.page === 'settings'
      )
        state.onCloudVerified?.(account)
    } catch {
      notify('连接操作异常，请重新读取连接状态')
    } finally {
      setBusy(false)
    }
  }
  const save = (verify: boolean) =>
    void run({ action: 'save', alias, account, token: token.trim() || undefined, verify })
  const disabled = busy || !loaded || !writable
  return (
    <div className="connections-detail mc-card connections-card">
      <div className="connections-detail-heading">
        <h2>Cloudflare</h2>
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
          在本机管理连接。在项目的「全部 → 云服务」中关联资源、查看状态和部署。
        </p>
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
                    {a.alias} · {a.account.slice(-8)}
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
              onChange={(e) => setAccount(e.target.value.trim().toLowerCase())}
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
              onChange={(e) => setToken(e.target.value)}
              placeholder={
                current?.configured ? '已保存 · 填写新 Token 可更换' : '输入 Cloudflare API Token'
              }
            />
          </label>
        </fieldset>
        <p className="connections-usage">
          按需授予 Workers Scripts、Pages 或 D1 读取权限。记忆知识库需 AI Search:Edit 和 AI
          Search:Run。列表验证仅确认可读，首次搜索时核验 Run 权限。部署使用项目 GitHub
          Actions，云端写入密钥由项目流水线管理。
        </p>
        {current && (
          <p className="connections-description">
            {current.projects} 个项目使用
            {current.verified &&
              ' · 可读取 ' +
                current.access.join('、') +
                ' · 上次验证 ' +
                new Date(current.verified).toLocaleString()}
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
          {current?.configured && (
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
          {!current?.verified && (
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
