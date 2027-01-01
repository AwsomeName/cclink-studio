import { useEffect, useState } from 'react'
import { cloudSize, connectionInput, type ConnectionInput } from '@shared/cloud-storage'
import {
  refreshDrive,
  useDriveStatus,
  driveConnectionLabel,
} from '../../features/cloud-storage/cloud-storage-store'
export function GoogleDriveSettings({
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
  const status = useDriveStatus('account')
  const [draft, edit] = useState<{ alias?: string; rootName?: string }>({})
  const [clientId, id] = useState(''),
    [clientSecret, secret] = useState('')
  const [message, notify] = useState(''),
    [files, preview] = useState<string[]>([])
  const alias = draft.alias ?? status?.alias ?? 'Google Drive',
    rootName = draft.rootName ?? status?.rootName ?? 'CCLink Studio'
  const dirty = !!(
    clientId ||
    clientSecret ||
    (status && (alias !== status.alias || rootName !== status.rootName))
  )
  const valid =
    status &&
    connectionInput.safeParse({
      action: 'authorize',
      connectionId: status.connectionId,
      revision: status.revision,
      alias,
      rootName,
      client: clientId || clientSecret ? { clientId, clientSecret } : undefined,
    }).success &&
    (!!clientId || status.configured)
  useEffect(() => {
    setDirty(dirty)
    return () => setDirty(false)
  }, [dirty, setDirty])
  useEffect(() => {
    preview([])
  }, [status?.revision])
  async function run(action: ConnectionInput['action']) {
    if (!status) return
    const target = { connectionId: status.connectionId, revision: status.revision }
    if (action === 'cancelAuth') {
      const response = await window.cclinkStudio.cloudStorage
        .connection({ ...target, action })
        .catch(() => undefined)
      if (!response?.ok) notify(response?.safeMessage ?? '取消失败，请重试')
      return
    }
    const input: ConnectionInput =
      action === 'authorize' || action === 'configure'
        ? {
            action,
            ...target,
            alias,
            rootName,
            client: clientId ? { clientId, clientSecret } : undefined,
          }
        : { action, ...target }
    id('')
    secret('')
    notify('')
    preview([])
    setBusy(true)
    try {
      const result = await window.cclinkStudio.cloudStorage.connection(input)
      if (!result.ok) {
        notify(result.safeMessage)
        return
      }
      edit({})
      notify(
        action === 'disconnect'
          ? '已断开本机连接，已清除本机令牌，保留客户端配置、云端文件与项目绑定。'
          : action === 'configure'
            ? '配置已保存。'
            : '已核验全盘访问。',
      )
      if (result.status.connected && action !== 'configure') {
        const page = await window.cclinkStudio.cloudStorage.query({
          action: 'list',
          surface: 'settings',
        })
        if (page.ok && page.status.revision === result.status.revision)
          preview(page.files?.slice(0, 6).map((f) => f.name) ?? [])
        else if (!page.ok) notify(page.safeMessage)
      }
    } catch {
      notify('连接操作失败，请重试')
    } finally {
      setBusy(false)
      void refreshDrive()
      void refresh()
    }
  }
  const disabled = busy || !writable || !status
  return (
    <div className="connections-detail mc-card connections-card">
      <div className="connections-detail-heading">
        <h2>Google Drive</h2>
        <span
          className={'connections-status ' + (status?.connected && !status.reason ? 'success' : '')}
        >
          {driveConnectionLabel(status)}
        </span>
      </div>
      <div className="connections-card-body">
        <p className="connections-description">
          使用个人 Desktop OAuth 客户端，通过系统默认浏览器授权。无需安装 Drive 桌面端或 rclone。
          多台 Mac 可共用客户端 ID 和密钥，每台需独立授权。核验后点「返回工作台」回到来源项目。
        </p>
        {!writable ? (
          <p role="alert">请在「服务商与密钥」检查本地凭证存储状态。</p>
        ) : (
          !status && (
            <p role="alert">
              尚未读取到云盘状态。<button onClick={() => void refreshDrive()}>重新读取</button>
            </p>
          )
        )}
        {dirty && !valid && (
          <p role="alert">别名、根目录名不能为空或含斜杠。请同时填写桌面客户端 ID 和密钥。</p>
        )}
        {status?.hasToken && (clientId || clientSecret) && valid && (
          <p>更换客户端请点「重新授权」，核验通过后才会替换原连接。</p>
        )}
        {status?.reason && <p role="alert">{status.reason}</p>}
        {status?.connected && (
          <p>
            {status.email} · 已用 {cloudSize(status.usage)} / {cloudSize(status.limit)}
          </p>
        )}
        {files.length > 0 && <p>我的云端硬盘 · {files.join('、')}</p>}
        <fieldset className="connections-form" disabled={disabled}>
          <label>
            连接别名
            <input
              maxLength={128}
              value={alias}
              onChange={(e) => edit({ ...draft, alias: e.target.value })}
            />
          </label>
          <label>
            默认根目录
            <input
              maxLength={128}
              value={rootName}
              onChange={(e) => edit({ ...draft, rootName: e.target.value })}
            />
          </label>
          <label>
            Client ID
            <input
              data-studio-credential="true"
              spellCheck={false}
              autoComplete="off"
              value={clientId}
              placeholder={status?.configured ? '已配置，留空沿用' : '桌面客户端 ID'}
              onChange={(e) => id(e.target.value)}
            />
          </label>
          <label>
            Client Secret
            <input
              data-studio-credential="true"
              spellCheck={false}
              autoComplete="new-password"
              type="password"
              value={clientSecret}
              placeholder={status?.configured ? '已配置，留空沿用' : '桌面客户端密钥'}
              onChange={(e) => secret(e.target.value)}
            />
          </label>
        </fieldset>
        <p className="connections-usage">
          申请受限的 drive 全盘读写范围，以访问网页和 Colab 新增的文件。drive.file
          仅能访问部分文件。External + Testing 下刷新令牌通常在 7 天后到期，届时请重新授权。
        </p>
        <details>
          <summary>3 分钟指引 · 创建个人 OAuth 客户端（无需绑卡）</summary>
          <ol>
            <li>在 Google Cloud Console 创建个人项目，启用 Google Drive API，无需启用计费。</li>
            <li>
              配置同意屏幕和受众，选择 External 时添加自己的测试账号。发布和验证以 Google
              实际要求为准。
            </li>
            <li>
              在「凭据 → 创建 OAuth 客户端 ID」选择桌面应用（Desktop app），复制 Client ID 和 Client
              Secret，填入上方后点「连接 Google Drive」。
            </li>
          </ol>
        </details>
        <p className="connections-field-note">
          NO_SYSTEM_KEYCHAIN ·
          不使用系统钥匙串。客户端凭证、刷新令牌及续传地址仅存于本机受限明文凭证文件，不进项目或
          Git。短期访问令牌只在主进程内存中。
          断开只清除本机令牌与续传授权，保留云端文件和项目绑定。二期预留 NAS / S3 / WebDAV。
        </p>
        {message && (
          <p role="status" className="connections-feedback">
            {message}
          </p>
        )}
      </div>
      <div className="connections-card-foot">
        {status?.authorizing ? (
          <button onClick={() => void run('cancelAuth')}>取消授权</button>
        ) : (
          <>
            <button
              className="mc-remove mc-btn-sm"
              disabled={disabled || dirty || !status?.hasToken}
              onClick={() => void run('disconnect')}
            >
              断开本机连接
            </button>
            <div className="mc-inline">
              <button
                className="mc-btn-sm"
                disabled={disabled || !dirty || !valid || !!(status?.hasToken && clientId)}
                onClick={() => void run('configure')}
              >
                保存配置
              </button>
              <button
                className="mc-btn-sm"
                disabled={disabled || dirty || !status?.authorized}
                onClick={() => void run('verify')}
              >
                重新核验
              </button>
              <button
                className="mc-primary mc-btn-sm"
                disabled={disabled || !valid}
                onClick={() => void run('authorize')}
              >
                {status?.hasToken ? '重新授权' : '连接 Google Drive'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
