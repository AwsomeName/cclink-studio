import { useEffect, useState } from 'react'
import { parseGitHubHttpsRepository } from '@shared/git'
import {
  createWorkspaceSchema,
  workspaceTypeLabels,
  type WorkspaceType,
} from '@shared/workspace-settings'
import type { WorkspaceDestination } from '@shared/ipc/workspace-state'
import { useToastStore } from '../../components/common/Toast'
import {
  IconFolder,
  IconChevronRight,
  IconLock,
  IconBuilding,
  IconCube,
  IconBookmark,
} from '../../components/common/Icons'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useTabStore } from '../../stores/tab-store'
import { addProjectTemplate } from '../personal-app/ProjectAppControls'
import { defaultRepositoryName } from '../project-sync/ProjectSyncSettings'
import { deferProjectSync, setupProjectSync } from '../project-sync/project-sync-view-state'
import { beginLocalWorkspaceOpen } from './local-workspace-open'
import { showWorkspaceHome } from './workspace-home-navigation'
import { useDiaryNavigation } from './personal-diary-navigation'
import './workspace-picker.css'

const descriptions = {
  general: '项目说明、常用资料和会话',
  electronics: '设计文件、生产资料和生产检查',
  diary: '日记与计划，独立于「我的空间」',
  company: '公司经营与账目，打开后再启用公司视图',
}
export const typeIcons = {
  general: IconFolder,
  electronics: IconCube,
  diary: IconBookmark,
  company: IconBuilding,
}

function useDestination(parent: string, name: string, revision: number) {
  const [result, set] = useState<{ key: string; target?: WorkspaceDestination; error?: string }>()
  const key = JSON.stringify([parent, name, revision])
  const valid =
    !!parent &&
    !!name &&
    name.length <= 80 &&
    createWorkspaceSchema.shape.directoryName.safeParse(name).success
  useEffect(() => {
    if (!valid) return
    let current = true
    const timer = setTimeout(() => {
      void window.cclinkStudio.workspaceState
        .previewWorkspaceDestination(parent, name)
        .then((target) => {
          if (current) set({ key, target })
        })
        .catch(() => {
          if (current) set({ key, error: '保存位置不可用或授权已过期，请重新选择。' })
        })
    }, 160)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [parent, name, key, valid])
  return valid && result?.key === key ? result : undefined
}

function usePrivateRepository(url: string) {
  const [check, set] = useState<{ url: string; verified: boolean; message: string }>()
  const valid = !!parseGitHubHttpsRepository(url)
  useEffect(() => {
    if (!valid) return
    let current = true
    set(undefined)
    const timer = setTimeout(() => {
      void window.cclinkStudio.gitBackup
        .checkPrivateRepository(url)
        .then(({ fullName }) => {
          if (current) set({ url, verified: true, message: fullName + ' · 私有且可写' })
        })
        .catch((e) => {
          if (current) set({ url, verified: false, message: String(e) })
        })
    }, 450)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [url, valid])
  return check?.url === url
    ? check
    : {
        verified: false,
        message: valid ? '正在核验私有仓库和写入权限…' : '请输入 GitHub 私有仓库的 HTTPS 地址。',
      }
}

interface CreationProps {
  onOpened: () => void
  initialType?: WorkspaceType
  onCreated?: (path: string) => Promise<void>
  syncPage?: boolean
  onSyncPage?: (value: boolean) => void
  onBusy?: (value: boolean) => void
}

export function WorkspaceCreationForm({
  onOpened,
  initialType = 'general',
  onCreated,
  syncPage,
  onSyncPage,
  onBusy,
}: CreationProps): React.ReactElement {
  const [privateRepo, choosePrivate] = useState(false)
  const [withApp, setWithApp] = useState(false)
  const [type, setType] = useState(initialType)
  const [name, setName] = useState('')
  const [parent, setParent] = useState(() => useOpenProjectsStore.getState().lastCreationParent)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  const [account, setAccount] = useState('')
  const [localSync, setLocalSync] = useState(false)
  const sync = syncPage ?? localSync
  const changePage = onSyncPage ?? setLocalSync
  const [existing, setExisting] = useState(false)
  const [repo, setRepo] = useState<string>()
  const [url, setUrl] = useState('')
  const title = name.trim()
  const repoName = repo ?? defaultRepositoryName(title)
  const check = usePrivateRepository(sync && existing && account ? url.trim() : '')
  const destination = useDestination(parent, title, revision)
  const target = destination?.target
  const displayDestination = target ? target.displayParent + '/' + title : ''
  const valid = target?.status === 'available'
  const ready =
    account &&
    (existing
      ? check.verified
      : /^[A-Za-z0-9._-]{1,100}$/.test(repoName.trim()) && !['.', '..'].includes(repoName.trim()))
  useEffect(() => {
    let alive = true
    const load = () =>
      void window.cclinkStudio.gitBackup
        .getAccountStatus()
        .then((status) => {
          if (alive) setAccount(status.tokenConfigured ? status.username.trim() : '')
        })
        .catch(() => {
          if (alive) setAccount('')
        })
    load()
    window.addEventListener('focus', load)
    return () => {
      alive = false
      window.removeEventListener('focus', load)
    }
  }, [])
  const select = async () => {
    const result = await window.cclinkStudio.dialog.showOpenDialog({
      selectDirectory: true,
      title: '选择新项目的父目录',
    })
    if (!result.canceled && result.filePaths[0]) {
      setParent(result.filePaths[0])
      refresh((n) => n + 1)
      setError('')
    }
  }
  const run = async (reuse: boolean, withSync = false) => {
    if (!target || busy || (reuse ? target.status !== 'directory' : !valid) || (withSync && !ready))
      return
    setBusy(true)
    onBusy?.(true)
    setError('')
    const request = beginLocalWorkspaceOpen()
    let created = ''
    try {
      let path = target.path
      if (!reuse) {
        const result = await window.cclinkStudio.workspaceState.createWorkspace({
          parentPath: parent,
          directoryName: title,
          settings: { version: 1, name: title, type },
        })
        path = created = result.workspacePath
        useOpenProjectsStore.setState({ lastCreationParent: parent })
        request.assertPending()
        await onCreated?.(path)
      }
      const { ref, assertCurrent } = await request.open(path, !reuse)
      if (!reuse) {
        if (withApp || privateRepo)
          await addProjectTemplate(
            path,
            true,
            privateRepo ? { account, repo: repoName.trim() } : undefined,
            withApp,
          )
        assertCurrent()
        if (type !== 'diary') {
          if (withSync) {
            void setupProjectSync(
              path,
              { mode: existing ? 'url' : 'create', url: url.trim(), name: repoName.trim() },
              true,
            )
              .then((ok) => {
                if (!ok)
                  useToastStore
                    .getState()
                    .show(
                      '「' + title + '」已在本机创建，同步未完成。请在项目设置查看原因。',
                      'warning',
                    )
              })
              .catch((e) => useToastStore.getState().show(String(e), 'error'))
          } else
            await deferProjectSync(path).catch(() =>
              useToastStore.getState().show('项目已创建，未能记住仅本机选择。', 'warning'),
            )
        }
        assertCurrent()
        useDiaryNavigation.getState().setPage('今天')
        if (!withApp) showWorkspaceHome(ref)
      }
      onOpened()
    } catch (e) {
      setError((created ? '已保留新项目 ' + created + '。' : '') + String(e))
      refresh((n) => n + 1)
      changePage(false)
    } finally {
      setBusy(false)
      onBusy?.(false)
    }
  }
  const editName = (value: string) => {
    setName(value)
    setError('')
    setRepo(undefined)
  }
  return (
    <section className="wo-form" aria-label="新建项目表单">
      {!onSyncPage && (
        <div className="wo-inline-heading">
          {sync && (
            <button disabled={busy} onClick={() => changePage(false)}>
              ← 返回
            </button>
          )}
          <h2>{sync ? '设置同步' : '新建项目'}</h2>
        </div>
      )}
      <fieldset disabled={busy} className="wo-fields">
        {!sync ? (
          <>
            <label>
              项目名称
              <input
                autoFocus
                aria-label="新项目名称"
                value={name}
                onChange={(e) => editName(e.target.value)}
                placeholder="输入名称，例如 智能门锁"
              />
            </label>
            <div>
              保存位置
              <div className="wo-place">
                <IconFolder size={16} />
                <span title={parent}>{target?.displayParent || parent || '请选择保存位置'}</span>
                <button
                  aria-label="选择父目录"
                  className="wo-link"
                  onClick={() => void select().catch((e) => setError(String(e)))}
                >
                  {parent ? '更改…' : '选择…'}
                </button>
              </div>
            </div>
            <div>
              项目类型
              <div className="wo-types" role="group" aria-label="项目类型">
                {(['general', 'electronics', 'diary', 'company'] as const).map((t) => {
                  const Icon = typeIcons[t]
                  return (
                    <button key={t} aria-pressed={t === type} onClick={() => setType(t)}>
                      <Icon size={16} />
                      {workspaceTypeLabels[t]}
                    </button>
                  )
                })}
              </div>
              <small>{descriptions[type]}</small>
            </div>
            {!onCreated && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  style={{ width: 16, height: 16 }}
                  checked={withApp}
                  onChange={(e) => setWithApp(e.target.checked)}
                />
                <span>
                  添加项目应用
                  <small style={{ display: 'block' }}>
                    初始化本地 Git，创建并保护 应用/ 模板，预览后再启用。
                  </small>
                </span>
              </label>
            )}
            {!onCreated && (
              <>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    style={{ width: 16, height: 16 }}
                    checked={privateRepo}
                    onChange={(e) => {
                      choosePrivate(e.target.checked)
                      setExisting(false)
                    }}
                  />
                  新建 GitHub 私有仓库（仅绑定，不推送）
                </label>
                {privateRepo && (
                  <label>
                    仓库名
                    <input
                      value={repoName}
                      onChange={(e) => setRepo(e.target.value)}
                      aria-label="空仓库名称"
                    />
                    <small>
                      {account
                        ? 'https://github.com/' + account + '/' + repoName.trim() + '.git · 私有'
                        : '请先在设置中连接 GitHub，或取消勾选仅在本机创建。'}
                    </small>
                  </label>
                )}
              </>
            )}
            <div className="wo-preview" aria-live="polite">
              {!title ? (
                '将在所选位置创建同名文件夹。'
              ) : title.length > 80 ||
                !createWorkspaceSchema.shape.directoryName.safeParse(title).success ? (
                <span role="alert">请用 1 至 80 个字符，避开斜杠、反斜杠、冒号和特殊路径名。</span>
              ) : !parent ? (
                '请选择保存位置。'
              ) : !target ? (
                destination?.error || '正在检查保存位置…'
              ) : valid ? (
                <>
                  <small>将创建</small>
                  <strong title={target.path}>{displayDestination}</strong>
                </>
              ) : (
                <>
                  <strong role="alert">
                    {target.status === 'directory'
                      ? '此位置已有同名文件夹'
                      : '同名文件或链接已存在'}
                  </strong>
                  <small title={target.path}>{displayDestination} · 不会覆盖原文件。</small>
                  <div className="wo-solutions">
                    {target.status === 'directory' && !onCreated && (
                      <button className="wo-link" onClick={() => void run(true)}>
                        打开已有文件夹
                      </button>
                    )}
                    {target.suggestion && (
                      <button className="wo-link" onClick={() => editName(target.suggestion!)}>
                        改用「{target.suggestion}」
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="wo-place">
              <IconLock size={18} />
              <span>
                <strong>{title}</strong>
                <small>{account ? 'GitHub · ' + account : '请先保存 GitHub 账号和 Token'}</small>
              </span>
              {!account && (
                <button
                  className="wo-link"
                  onClick={() => {
                    onOpened()
                    useTabStore.getState().openTab({
                      type: 'settings',
                      title: '设置',
                      icon: '⚙️',
                      settingsSection: 'connections:github',
                    })
                  }}
                >
                  去设置
                </button>
              )}
            </div>
            <label>
              同步到
              <select
                value={existing ? 'url' : 'create'}
                onChange={(e) => setExisting(e.target.value === 'url')}
              >
                <option value="create">新建 GitHub 私有仓库</option>
                <option value="url">使用已有私有仓库</option>
              </select>
            </label>
            {existing ? (
              <label>
                仓库地址
                <input
                  autoFocus
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://github.com/账号/仓库.git"
                />
                <small aria-live="polite">{check.message}</small>
              </label>
            ) : (
              <label>
                仓库名
                <input
                  autoFocus
                  aria-label="GitHub 仓库名"
                  value={repoName}
                  onChange={(e) => setRepo(e.target.value)}
                />
                <small>
                  {account && !ready
                    ? '请使用 1 至 100 个英文字母、数字、点、下划线或短横线。'
                    : '将创建私有仓库'}
                </small>
              </label>
            )}
            <div className="wo-preview">
              <strong>上传范围</strong>
              <small>
                项目文件和项目设置会同步。
                {type === 'company' ? '公司业务记录、账目和原件也会上传。' : ''}
                仓库成员都能查看。登录凭证和 Agent 会话留在本机。
              </small>
            </div>
          </>
        )}
        {error && <div role="alert">{error}</div>}
      </fieldset>
      <div className="wo-actions">
        {!sync && (
          <small>
            {type === 'diary' ? '同时创建「个人计划」目录' : '仅本机时，手机和 iPad 看不到项目'}
          </small>
        )}
        <button
          className={type === 'diary' || !account ? 'wo-primary' : ''}
          disabled={!valid || busy || (privateRepo && !ready)}
          onClick={() => void run(false)}
        >
          {busy
            ? '正在创建…'
            : privateRepo
              ? '创建私有仓库并打开'
              : type === 'diary'
                ? '创建并打开'
                : '仅在本机创建'}
        </button>
        {type !== 'diary' &&
          !privateRepo &&
          (sync ? (
            <button
              className="wo-primary"
              disabled={!valid || !ready || busy}
              onClick={() => void run(false, true)}
            >
              创建并同步
            </button>
          ) : (
            <button
              disabled={!valid || busy}
              className={account ? 'wo-primary' : ''}
              onClick={() => changePage(true)}
            >
              设置同步
              <IconChevronRight size={14} />
            </button>
          ))}
      </div>
    </section>
  )
}
