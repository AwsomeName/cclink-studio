import { useState, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useWorkspaceOpenStore } from '../workspace-open/workspace-open-store'
import { IconPlus } from '../../components/common/Icons'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { showWorkspaceHome } from '../workspace-open/workspace-home-navigation'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { legacyApp, openHosting } from './hosting-navigation'
import { useCustomNavigation } from './custom-navigation'
import './custom-space.css'

const kinds = { local: '仅本机', import: '导入 Git 地址', remote: '新建远端仓库' }
export function CustomSpaceDialog({ disabled }: { disabled: boolean }) {
  const modal = useRef<HTMLDialogElement>(null)
  const [source, choose] = useState<keyof typeof kinds>('local')
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [repo, setRepo] = useState('')
  const [account, setAccount] = useState('')
  const [key, setKey] = useState('')
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const ssh = /^(git@|ssh:)/.test(url.trim())
  const api = window.cclinkStudio
  async function select(kind: keyof typeof kinds) {
    choose(kind)
    fail('')
    if (kind === 'remote') {
      const status = await api.gitBackup.getAccountStatus().catch(() => null)
      setAccount(status?.tokenConfigured ? status.username : '')
    }
  }
  async function submit(form: HTMLFormElement) {
    if (busy) return
    const data = new FormData(form)
    setBusy(true)
    fail('')
    try {
      const result = await api.personalApp.workspace({
        action: 'create',
        name: name.trim(),
        source:
          source === 'local'
            ? { kind: 'local' }
            : source === 'remote'
              ? { kind: 'remote', account, repo: repo.trim() }
              : {
                  kind: 'import',
                  url: url.trim(),
                  ...(ssh
                    ? { sshKeyPath: key }
                    : {
                        username: String(data.get('username') ?? ''),
                        token: String(data.get('token') ?? ''),
                      }),
                },
      })
      if (result.error || !result.root) {
        fail(result.error || '未创建空间')
        return
      }
      const ref = { kind: 'local' as const, path: result.root }
      useCustomNavigation.setState({ first: result.root })
      useAppPageStore.getState().showWorkbench()
      await openWorkspaceRef(ref)
      await useWorkspaceStore.getState().refreshSettings()
      if (showWorkspaceHome(ref)) openHosting(ref.path, legacyApp)
      modal.current?.close()
      useWorkspaceOpenStore.getState().close()
      setName('')
      setUrl('')
      setRepo('')
      setKey('')
    } catch {
      fail('请核对空间名称、Git 地址与本机目录权限。')
    } finally {
      setBusy(false)
      form.reset()
    }
  }
  return (
    <>
      <button
        type="button"
        disabled={disabled || busy}
        className="wo-link"
        aria-label="新建自定义空间"
        title="新建自定义空间"
        onClick={() => {
          void select('local')
          modal.current?.showModal()
        }}
      >
        <IconPlus size={16} />
        <span>
          新建自定义空间<small>原有受保护目录 · 支持导入和新建 GitHub 私有仓库</small>
        </span>
      </button>
      {createPortal(
        <dialog
          className="custom-new personal-app-panel"
          ref={modal}
          onCancel={(e) => {
            if (busy) e.preventDefault()
          }}
          onClose={() => {
            modal.current?.querySelector('form')?.reset()
            setKey('')
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void submit(e.currentTarget)
            }}
          >
            <h2>新建自定义空间</h2>
            <fieldset disabled={busy}>
              <div className="custom-choices">
                {(Object.keys(kinds) as (keyof typeof kinds)[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={source === k}
                    onClick={() => void select(k)}
                  >
                    {kinds[k]}
                  </button>
                ))}
              </div>
              {source === 'import' && (
                <>
                  <label>
                    Git 仓库地址
                    <input
                      required
                      value={url}
                      onChange={(e) => {
                        const u = e.target.value
                        setUrl(u)
                        setName(
                          u
                            .trim()
                            .replace(/\/$/, '')
                            .split(/[/:]/)
                            .at(-1)
                            ?.replace(/\.git$/i, '') ?? '',
                        )
                      }}
                      placeholder="https://github.com/owner/repo.git"
                    />
                  </label>
                  <small>支持 HTTPS 和 SSH。地址中请勿填写密码或令牌。</small>
                  {ssh ? (
                    <button
                      type="button"
                      onClick={async () => {
                        const r = await api.dialog.showOpenDialog({
                          title: '选择 SSH 私钥',
                          selectDirectory: false,
                        })
                        if (!r.canceled) setKey(r.filePaths[0] ?? '')
                      }}
                    >
                      {key ? key.split('/').at(-1) : '选择 SSH 私钥'}
                    </button>
                  ) : (
                    <details>
                      <summary>本次认证（可选）</summary>
                      <small>
                        仅用于此次克隆和同仓库的服务包下载，最多保留 10 分钟，不写入磁盘。
                      </small>
                      <input
                        aria-label="HTTPS 用户名"
                        name="username"
                        autoComplete="off"
                        placeholder="用户名"
                      />
                      <input
                        type="password"
                        name="token"
                        aria-label="本次访问令牌"
                        placeholder="本次访问令牌"
                        autoComplete="off"
                      />
                    </details>
                  )}
                </>
              )}
              {source === 'remote' && (
                <>
                  {account ? (
                    <small>GitHub　/　{account}　·　私有仓库</small>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        modal.current?.close()
                        useAppPageStore.getState().openSettings('connections')
                      }}
                    >
                      前往设置配置 GitHub 账号
                    </button>
                  )}
                  <label>
                    GitHub 仓库名
                    <input
                      required
                      maxLength={100}
                      pattern="[A-Za-z0-9._\\-]+"
                      value={repo}
                      onChange={(e) => {
                        setRepo(e.target.value)
                        if (!name || name === repo) setName(e.target.value)
                      }}
                    />
                  </label>
                  <small>
                    {account && repo
                      ? 'https://github.com/' + account + '/' + repo + '.git'
                      : '使用英文字母、数字、点、下划线或短横线'}
                  </small>
                </>
              )}
              <label>
                空间名称
                <input
                  required
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如，研究组"
                />
              </label>
              <small>~/CCLink Studio/自定义空间/{name.trim()}/</small>
              <p className="custom-hint">
                {source === 'local'
                  ? '初始化本地 Git，创建空白应用并打开空间定制 Agent。'
                  : source === 'remote'
                    ? '新建空的 GitHub 私有仓库。源码和资料留在本机，首次提交和推送由你操作。'
                    : '下载到新目录，保留仓库历史。已有页面先预览，确认后再启用。不会自动推送，向公开仓库推送可能公开资料。'}
              </p>
              {error && <p role="alert">{error}</p>}
              <div className="space-buttons">
                <button type="button" onClick={() => modal.current?.close()}>
                  取消
                </button>
                <button
                  className="primary"
                  disabled={
                    !name.trim() ||
                    (source === 'remote' && !account) ||
                    (source === 'import' && ssh && !key)
                  }
                >
                  {busy
                    ? '正在处理…'
                    : source === 'import'
                      ? '下载并检查'
                      : source === 'remote'
                        ? '创建私有仓库并打开'
                        : '创建并打开'}
                </button>
              </div>
            </fieldset>
          </form>
        </dialog>,
        document.body,
      )}
    </>
  )
}
