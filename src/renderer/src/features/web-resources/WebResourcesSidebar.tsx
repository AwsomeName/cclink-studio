import { useRef, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import type {
  WebAccount,
  WebAccountGroup,
  WebPrincipalKind,
  WebResourceSnapshot,
  WebsiteResource,
} from '@shared/web-resources/web-resource-types'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { IconGlobe, IconPlus } from '../../components/common/Icons'
import {
  formatWebResourceLoginStatus,
  getWebResourceLoginStatus,
  WEB_PRINCIPAL_KIND_LABELS,
  type WebResourceLoginObservation,
} from './web-resource-view-model'
import { useAppPageStore, ensureWorkbenchFromSettings } from '../../stores/app-page-store'
import { currentTabWorkspace } from '../../stores/tab-store'
import { resolveAndOpenWebResourceTab } from './web-resource-tab'
import { checkWebAccountLogins } from './web-account-login-check'
import { observeWebResourcesChanged } from './web-resource-events'
import { openWebAccountDraftTab } from './open-default-browser-tab'
import type { WebServiceStartupFailure } from '@shared/web-service-startup'
import { WebServiceStartupNotice } from '../diagnostics/WebServiceStartupNotice'

import { revealInline, useInlineAction } from '../../components/settings/web-search-access'
import { isSettingsWorkspace, useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import './web-resources-settings.css'

interface AccountRow {
  account: WebAccount
  website: WebsiteResource
  principalName: string
}

const resourcesChanged = '账号或矩阵已变更，请重新选择'
function snapshotKey(snapshot: WebResourceSnapshot | null) {
  return JSON.stringify([snapshot?.revision, snapshot?.accounts, snapshot?.accountGroups])
}
function duplicateKey(account: WebAccount) {
  return JSON.stringify([
    account.websiteId,
    account.principalId,
    account.label.trim().toLocaleLowerCase(),
  ])
}

export function WebResourcesSidebar({
  workspaceRef,
  workspacePath: sidebarPath,
  surface = 'settings',
}: {
  surface?: 'sidebar' | 'settings'
  workspaceRef: WorkspaceRef
  workspacePath?: string | null
}): React.ReactElement {
  const [snapshot, setSnapshot] = useState<WebResourceSnapshot | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [startupFailure, setStartupFailure] = useState<WebServiceStartupFailure | null>(null)
  const [showImportForm, setShowImportForm] = useState(false)
  const settings = surface === 'settings'
  const target = useAppPageStore((s) => s.settingsReturnTarget)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const workspacePath = settings
    ? target?.kind === 'local' && !isSettingsWorkspace(target, spaces)
      ? target.path
      : null
    : sidebarPath
  type Prompt = { key: string; area: string; message: string; label: string; accept: () => void }
  const {
    run,
    show,
    prompt,
    busy: saving,
    feedback,
    failure,
    discardSuccess,
  } = useInlineAction<Prompt>()
  const reads = useRef(0)
  const checks = useRef(0)
  const mounted = useRef(false)
  const [checkingLogin, setCheckingLogin] = useState(false)
  const [importPrincipalKind, setImportPrincipalKind] = useState<WebPrincipalKind>('company')
  const [importPrincipalName, setImportPrincipalName] = useState('')

  const [showGroupForm, setShowGroupForm] = useState(false)
  const [editingGroup, setEditingGroup] = useState<WebAccountGroup | null>(null)
  const [groupName, setGroupName] = useState('')
  const [groupAccountIds, setGroupAccountIds] = useState<string[]>([])
  const [loginStatuses, setLoginStatuses] = useState<Record<string, WebResourceLoginObservation>>(
    {},
  )

  const rows = useMemo<AccountRow[]>(() => {
    if (!snapshot) return []
    const websiteById = new Map(snapshot.websites.map((website) => [website.id, website]))
    const principalById = new Map(snapshot.principals.map((principal) => [principal.id, principal]))
    return snapshot.accounts
      .filter((account) => !account.archivedAt)
      .flatMap((account) => {
        const website = websiteById.get(account.websiteId)
        const principal = principalById.get(account.principalId)
        return website && principal ? [{ account, website, principalName: principal.name }] : []
      })
  }, [snapshot])

  useEffect(() => {
    if (loadError) discardSuccess()
  }, [loadError, discardSuccess, saving])
  useEffect(() => {
    if (prompt && prompt.key !== snapshotKey(snapshot))
      void run('toolbar', async () => {
        throw Error(resourcesChanged)
      })
  }, [snapshot, prompt, run])
  const reload = useCallback(async () => {
    if (!mounted.current) return
    const id = ++reads.current
    try {
      const result = await window.cclinkStudio.webResources.getSnapshot({ workspaceRef })
      if (id !== reads.current) return
      if (!result.success) {
        show(null)
        setStartupFailure(result.error.startupFailure ?? null)
        setLoadError(result.error.message)
        return
      }
      setSnapshot(result.data)
      setGroupAccountIds((ids) =>
        ids.filter((id) => !result.data.accounts.some((a) => a.id === id && a.archivedAt)),
      )
      setStartupFailure(null)
      setLoadError(null)
      return result.data
    } catch (e) {
      if (id === reads.current) {
        show(null)
        setStartupFailure(null)
        setLoadError(String(e))
      }
    }
  }, [workspaceRef, show])
  const verify = async (current: () => boolean) => {
    const latest = await reload()
    if (!current() || !latest) return false
    if (snapshotKey(snapshot) !== snapshotKey(latest)) throw Error(resourcesChanged)
    return true
  }
  useEffect(() => {
    mounted.current = true
    setLoginStatuses({})
    void reload()
    const unsubscribe = observeWebResourcesChanged(() => void reload())
    return () => {
      mounted.current = false
      reads.current++
      checks.current++
      unsubscribe()
    }
  }, [reload])
  const refreshLoginStatuses = useCallback(async () => {
    const id = ++checks.current
    setCheckingLogin(true)
    try {
      const result = await checkWebAccountLogins(rows)
      if (id === checks.current) setLoginStatuses(result)
    } catch (e) {
      if (id === checks.current) setLoadError(String(e))
    } finally {
      if (id === checks.current) setCheckingLogin(false)
    }
  }, [rows])
  useEffect(() => {
    void refreshLoginStatuses()
  }, [refreshLoginStatuses])
  const beginDraft = () =>
    run('toolbar', async () => {
      if (!(await ensureWorkbenchFromSettings())) return
      const result = await openWebAccountDraftTab(currentTabWorkspace())
      if (!result.success) throw Error('账号环境创建失败：' + result.error)
    })
  const openAccount = ({ account }: AccountRow) =>
    run(account.id, async () => {
      if (await ensureWorkbenchFromSettings())
        await resolveAndOpenWebResourceTab(account.id, currentTabWorkspace())
    })
  const confirmLogin = (row: AccountRow) =>
    run(row.account.id, async () => {
      const result = await window.cclinkStudio.webResources.confirmLogin({
        workspaceRef,
        accountId: row.account.id,
      })
      if (!result.success) throw Error(result.error.message)
      await reload()
    })
  const importProjectOpsConfig = (event: FormEvent) => {
    event.preventDefault()
    if (!workspacePath) return
    return run('import', async (current) => {
      const result = await window.cclinkStudio.webResources.importProjectOpsConfig({
        workspacePath,
        principalKind: importPrincipalKind,
        principalName: importPrincipalName,
      })
      if (!result.success) throw Error(result.error.message)
      if (current()) setShowImportForm(false)
      await reload()
      return (
        '已导入 ' +
        result.data.importedCount +
        ' 个，跳过 ' +
        result.data.skippedCount +
        ' 个已存在账号'
      )
    })
  }
  const confirm = (area: string, message: string, label: string, accept: () => void) => {
    if (!settings) {
      if (window.confirm(message)) accept()
      return
    }
    show({ key: snapshotKey(snapshot), area, message, label, accept })
  }
  const inline = (area: string) =>
    loadError && !prompt && !failure ? null : prompt?.area === area ? (
      <div role="group" className="st-actions" key={prompt.message} ref={revealInline}>
        {prompt.message}
        <button type="button" onClick={() => show(null)}>
          取消
        </button>
        <button
          type="button"
          className="st-danger-confirm"
          onClick={() => {
            show(null)
            prompt.accept()
          }}
        >
          {prompt.label}
        </button>
      </div>
    ) : (
      feedback(area)
    )
  const resetGroupForm = (): void => {
    setShowGroupForm(false)
    setEditingGroup(null)
    setGroupName('')
    setGroupAccountIds([])
  }

  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (settings && showGroupForm) formRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [editingGroup, showGroupForm, settings])
  const fillGroup = (group?: WebAccountGroup): void => {
    setEditingGroup(group ?? null)
    setGroupName(group?.name ?? '')
    setGroupAccountIds(group?.accountIds ?? [])
    setShowGroupForm(true)
    show(null)
  }

  const dirty =
    showGroupForm &&
    (groupName !== (editingGroup?.name ?? '') ||
      JSON.stringify([...groupAccountIds].sort()) !==
        JSON.stringify([...(editingGroup?.accountIds ?? [])].sort()))
  const editGroup = (group?: WebAccountGroup | null) => {
    const change = () => {
      if (group === null) resetGroupForm()
      else fillGroup(group)
    }
    if (settings && dirty)
      confirm(
        'group',
        '放弃矩阵中未保存的修改？',
        '放弃草稿',
        () =>
          void run('group', async (current) => {
            if (!group || (await verify(current))) change()
          }),
      )
    else {
      show(null)
      change()
    }
  }
  const saveGroup = (event: FormEvent) => {
    event.preventDefault()
    return run('group', async (current) => {
      const result = editingGroup
        ? await window.cclinkStudio.webResources.updateAccountGroup({
            groupId: editingGroup.id,
            expectedRevision: editingGroup.revision,
            name: groupName,
            accountIds: groupAccountIds,
          })
        : await window.cclinkStudio.webResources.createAccountGroup({
            name: groupName,
            accountIds: groupAccountIds,
          })
      if (!result.success) throw Error(result.error.message)
      if (current()) resetGroupForm()
      await reload()
      return '已保存运营矩阵'
    })
  }
  const archiveGroup = (group: WebAccountGroup) =>
    confirm(
      group.id,
      '归档运营矩阵“' +
        group.name +
        '”？历史引用会保留。' +
        (dirty && editingGroup?.id === group.id ? '未保存的修改将丢失。' : ''),
      '确认归档',
      () =>
        void run('groups', async (current) => {
          if (!(await verify(current))) return
          const result = await window.cclinkStudio.webResources.archiveAccountGroup({
            groupId: group.id,
          })
          if (!result.success) throw Error(result.error.message)
          if (current() && editingGroup?.id === group.id) resetGroupForm()
          await reload()
          return '已归档运营矩阵'
        }),
    )
  const archiveAccount = (row: AccountRow) =>
    confirm(
      row.account.id,
      '归档账号“' + row.account.label + '”？历史事务引用会保留。',
      '确认归档',
      () =>
        void run('accounts', async (current) => {
          if (!(await verify(current))) return
          const result = await window.cclinkStudio.webResources.archiveAccount({
            accountId: row.account.id,
          })
          if (!result.success) throw Error(result.error.message)
          await reload()
          return '已归档账号'
        }),
    )
  const duplicateSets = useMemo(() => {
    const sets = new Map<string, AccountRow[]>()
    for (const row of rows) {
      const key = duplicateKey(row.account)
      sets.set(key, [...(sets.get(key) ?? []), row])
    }
    return [...sets.values()].filter((items) => items.length > 1)
  }, [rows])

  const mergeDuplicates = (primary: AccountRow, duplicates: AccountRow[]) =>
    confirm(
      'merge',
      '保留“' + primary.account.label + '”并合并其他 ' + duplicates.length + ' 个重复账号？',
      '确认合并',
      () =>
        void run('merge', async (current) => {
          let merged = 0
          try {
            for (const [index, duplicate] of duplicates.entries()) {
              const resultBefore = await window.cclinkStudio.webResources.getSnapshot({
                workspaceRef,
              })
              if (!merged && !current()) return
              if (!resultBefore.success) throw Error(resultBefore.error.message)
              const latest = resultBefore.data
              const candidates = latest.accounts.filter(
                (a) => !a.archivedAt && duplicateKey(a) === duplicateKey(primary.account),
              )
              const remaining = [primary, ...duplicates.slice(index)]
              if (
                (!index && snapshotKey(snapshot) !== snapshotKey(latest)) ||
                candidates.length !== remaining.length ||
                remaining.some(
                  ({ account }) =>
                    !candidates.some(
                      (a) =>
                        a.id === account.id &&
                        a.browserProfileId === account.browserProfileId &&
                        (account === primary.account || a.updatedAt === account.updatedAt),
                    ),
                )
              )
                throw Error(resourcesChanged)
              const result = await window.cclinkStudio.webResources.mergeAccounts({
                primaryAccountId: primary.account.id,
                duplicateAccountId: duplicate.account.id,
              })
              if (!result.success) throw Error(result.error.message)
              merged++
            }
            return '重复账号已合并'
          } catch (e) {
            const reason = e instanceof Error ? e.message : String(e)
            throw Error((merged ? '已合并 ' + merged + ' 个账号，其余未处理。' : '') + reason)
          } finally {
            await reload()
          }
        }),
    )
  return (
    <div className={'web-resources-sidebar' + (settings ? ' web-settings st-surface' : '')}>
      {!settings && <p className="workspace-data-location">网站与账号 · 本机全局</p>}
      <div className="web-resources-toolbar">
        <button
          type="button"
          className={settings && !showGroupForm && !showImportForm ? 'st-primary' : ''}
          disabled={saving}
          onClick={() => void beginDraft()}
        >
          <IconPlus size={14} />
          {!settings && saving ? '正在打开…' : '添加网站与账号'}
        </button>
        <span className="web-resources-toolbar-actions">
          <button
            type="button"
            disabled={saving || checkingLogin || rows.length === 0}
            onClick={() => {
              show(null)
              void refreshLoginStatuses()
            }}
          >
            {checkingLogin ? '核验中…' : '刷新状态'}
          </button>
          <button type="button" disabled={saving} onClick={() => editGroup()}>
            新建矩阵
          </button>
          {workspaceRef.kind === 'local' && workspacePath ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                show(null)
                setShowImportForm((value) => !value)
              }}
            >
              导入
            </button>
          ) : null}
        </span>
      </div>

      {inline('toolbar')}
      {showGroupForm ? (
        <form
          ref={formRef}
          onChangeCapture={() => show(null)}
          className="web-resources-form"
          onSubmit={(event) => void saveGroup(event)}
        >
          <div className="web-resources-import-title">
            {editingGroup ? '编辑运营矩阵' : '新建运营矩阵'}
          </div>
          <label>
            矩阵名称
            <input
              disabled={saving}
              required
              maxLength={160}
              value={groupName}
              onChange={(event) => setGroupName(event.target.value)}
            />
          </label>
          <fieldset className="web-resource-group-accounts" disabled={saving}>
            <legend>选择账号</legend>
            {rows.map((row) => (
              <label key={row.account.id}>
                <input
                  type="checkbox"
                  checked={groupAccountIds.includes(row.account.id)}
                  onChange={(event) =>
                    setGroupAccountIds((current) =>
                      event.target.checked
                        ? [...current, row.account.id]
                        : current.filter((id) => id !== row.account.id),
                    )
                  }
                />
                {row.website.name} · {row.account.label}
              </label>
            ))}
          </fieldset>
          <div className="web-resources-form-actions">
            <button type="button" disabled={saving} onClick={() => editGroup(null)}>
              取消
            </button>
            <button
              type="submit"
              className={settings ? 'st-primary' : ''}
              disabled={saving || groupAccountIds.length === 0}
            >
              {saving ? '保存中…' : '保存'}
            </button>
          </div>
        </form>
      ) : null}

      {inline('group')}
      {showImportForm && workspacePath ? (
        <form
          className="web-resources-form web-resources-import-form"
          onSubmit={(event) => void importProjectOpsConfig(event)}
        >
          <div className="web-resources-import-title">导入当前项目的 cclink-accounts.json</div>
          <p>旧文件只读且保留。请指定这些账号属于哪个业务主体。</p>
          <label>
            业务主体
            <span className="web-resources-inline-fields">
              <select
                disabled={saving}
                value={importPrincipalKind}
                onChange={(event) => setImportPrincipalKind(event.target.value as WebPrincipalKind)}
              >
                {Object.entries(WEB_PRINCIPAL_KIND_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <input
                disabled={saving}
                required
                maxLength={160}
                value={importPrincipalName}
                onChange={(event) => setImportPrincipalName(event.target.value)}
                placeholder="姓名或公司全称"
              />
            </span>
          </label>
          <div className="web-resources-form-actions">
            <button type="button" onClick={() => setShowImportForm(false)}>
              取消
            </button>
            <button
              type="submit"
              className={settings && !showGroupForm ? 'st-primary' : ''}
              disabled={saving}
            >
              {saving ? '导入中…' : '开始导入'}
            </button>
          </div>
        </form>
      ) : null}

      {inline('import')}
      {!prompt && loadError && (
        <div className="web-resources-error" role={failure ? undefined : 'alert'}>
          {!failure &&
            (startupFailure ? <WebServiceStartupNotice failure={startupFailure} /> : loadError)}
          <button
            disabled={saving}
            onClick={() =>
              void run('toolbar', async () => {
                await reload()
              })
            }
          >
            重试
          </button>
        </div>
      )}
      {duplicateSets.map((items) => (
        <div className="web-resources-legacy-notice" key={items[0].account.id}>
          <span>
            发现 {items.length} 个可能重复的“{items[0].account.label}”。
          </span>
          {items.map((primary, index) => (
            <button
              type="button"
              disabled={saving}
              key={primary.account.id}
              onClick={() =>
                void mergeDuplicates(
                  primary,
                  items.filter((item) => item !== primary),
                )
              }
            >
              保留第 {index + 1} 项
            </button>
          ))}
        </div>
      ))}
      {inline('merge')}
      {!snapshot && !loadError ? (
        <div className="web-resources-empty">正在读取网站与账号</div>
      ) : null}
      {snapshot && rows.length === 0 ? (
        <div className="web-resources-empty">
          这里不再受预定义网站限制。添加第一个需要 AI 接管的网站和账号。
        </div>
      ) : null}

      <div className={'web-resources-list' + (settings && rows.length ? ' st-card' : '')}>
        {inline('accounts')}
        {rows.map((row) => {
          const observation = loginStatuses[row.account.id]
          const status = getWebResourceLoginStatus(observation, row.account.loginConfirmedAt)
          return (
            <div className="web-resource-row" key={row.account.id}>
              <button
                type="button"
                disabled={saving}
                className="web-resource-row-open"
                onClick={() => void openAccount(row)}
                title={row.website.entryUrl}
              >
                <IconGlobe size={15} />
                <span className="web-resource-row-main">
                  <span className="web-resource-row-title">
                    <span>{row.website.name}</span>
                    <span className={`web-resource-status ${status}`} />
                  </span>
                  <span>
                    {row.principalName} ·{' '}
                    {formatWebResourceLoginStatus(observation, row.account.loginConfirmedAt)}
                  </span>
                  {row.account.label !== row.principalName || row.account.role ? (
                    <span>{[row.account.label, row.account.role].filter(Boolean).join(' · ')}</span>
                  ) : null}
                </span>
              </button>
              {status !== 'authenticated' ? (
                <button
                  type="button"
                  className="web-resource-row-confirm"
                  disabled={saving}
                  onClick={() => void confirmLogin(row)}
                >
                  确认登录
                </button>
              ) : null}
              <button
                type="button"
                className="web-resource-row-confirm"
                disabled={saving}
                onClick={() => void archiveAccount(row)}
              >
                归档
              </button>
              {inline(row.account.id)}
            </div>
          )
        })}
      </div>
      {snapshot && snapshot.accountGroups.filter((group) => !group.archivedAt).length > 0 ? (
        <div className={'web-resource-groups' + (settings ? ' st-card' : '')}>
          <div className="web-resources-import-title">运营矩阵</div>
          {snapshot.accountGroups
            .filter((group) => !group.archivedAt)
            .map((group) => (
              <div className="web-resource-group-row" key={group.id}>
                <span>
                  {group.name} · {group.accountIds.length} 个账号 · v{group.revision}
                </span>
                <button type="button" disabled={saving} onClick={() => editGroup(group)}>
                  编辑
                </button>
                <button type="button" disabled={saving} onClick={() => void archiveGroup(group)}>
                  归档
                </button>
                {inline(group.id)}
              </div>
            ))}
        </div>
      ) : null}
      {inline('groups')}
      <div className="web-resources-boundary">
        账号目录全局共用；密码与 Cookie 不进入项目，登录由唯一的本机隔离浏览器环境持有。
      </div>
    </div>
  )
}
