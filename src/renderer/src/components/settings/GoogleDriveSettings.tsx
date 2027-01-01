import { useEffect, useState } from 'react'
import { cloudSize, type ConnectionInput } from '@shared/cloud-storage'
import { refreshDrive, useDriveStatus } from '../../features/cloud-storage/cloud-storage-store'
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
  const status = useDriveStatus()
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
    !!alias.trim() &&
    !!rootName.trim() &&
    (clientId || clientSecret ? !!clientId.trim() && !!clientSecret.trim() : status?.configured)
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
      await window.cclinkStudio.cloudStorage
        .connection({ ...target, action })
        .catch(() => notify('取消失败，请重试'))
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
          ? '已断开本机连接，云端文件保留。'
          : action === 'configure'
            ? '配置已保存。'
            : '已核验全盘访问。',
      )
      if (result.status.connected && action !== 'configure') {
        const page = await window.cclinkStudio.cloudStorage.query({ action: 'list' })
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
        <span className={'connections-status ' + (status?.connected ? 'success' : '')}>
          {status?.authorizing
            ? '等待浏览器授权'
            : status?.connected
              ? '已连接'
              : status?.authorized
                ? '待核验'
                : status?.configured
                  ? '已保存 · 未连接'
                  : '未配置'}
        </span>
      </div>
      <div className="connections-card-body">
        <p className="connections-description">
          使用个人 Desktop OAuth 客户端，无需安装 Drive 客户端。凭证保存在本机，另一台 Mac
          须独立授权。
        </p>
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
              autoComplete="off"
              value={clientId}
              placeholder={status?.configured ? '已配置，留空沿用' : '桌面客户端 ID'}
              onChange={(e) => id(e.target.value)}
            />
          </label>
          <label>
            Client Secret
            <input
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
          <summary>如何创建个人 OAuth 客户端（无需绑卡）</summary>
          <ol>
            <li>在 Google Cloud Console 创建个人项目，启用 Google Drive API，无需启用计费。</li>
            <li>
              配置同意屏幕和受众，选择 External 时添加自己的测试账号。发布和验证以 Google
              实际要求为准。
            </li>
            <li>在客户端页面创建 Desktop app，填写上方两项凭证，在系统浏览器确认授权。</li>
          </ol>
          NAS、S3、WebDAV 仅预留接口。
        </details>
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
              disabled={disabled || dirty || !status?.configured}
              onClick={() => void run('disconnect')}
            >
              断开本机连接
            </button>
            <div className="mc-inline">
              <button
                className="mc-btn-sm"
                disabled={disabled || !dirty || !valid || !!(status?.authorized && clientId)}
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
                {status?.configured ? '重新授权' : '连接 Google Drive'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
