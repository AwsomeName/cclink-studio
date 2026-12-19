import { useCallback, useEffect, useId, useState } from 'react'
import type { BrowserHistoryEntry } from '@shared/ipc/browser'
import { IconClock, IconGlobe, IconTrash } from '../common/Icons'
import {
  getRecentBrowserUrlLabel,
  selectRecentBrowserHistory,
} from '../../features/browser/browser-new-tab'
import {
  useBrowserHistory,
  type ClearHistoryState,
} from '../../features/browser/use-browser-history'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { observeWebResourcesChanged } from '../../features/web-resources/web-resource-events'

export interface BrowserNewTabAccount {
  id: string
  label: string
  websiteName: string
  entryUrl: string
}

interface BrowserNewTabPageProps {
  workspaceRef: WorkspaceRef
  onOpenUrl: (url: string) => void
  onOpenAccount: (accountId: string) => void
  onAddAccount: () => void
}

export function BrowserNewTabPage({
  workspaceRef,
  onOpenUrl,
  onOpenAccount,
  onAddAccount,
}: BrowserNewTabPageProps): React.ReactElement {
  const { history, loading, error, reload, clear, clearState } = useBrowserHistory(500)
  const [accounts, setAccounts] = useState<BrowserNewTabAccount[]>([])
  const [accountsLoading, setAccountsLoading] = useState(true)
  const [accountsError, setAccountsError] = useState(false)

  const loadAccounts = useCallback(async (): Promise<void> => {
    setAccountsLoading(true)
    setAccountsError(false)
    try {
      const result = await window.cclinkStudio.webResources.getSnapshot({ workspaceRef })
      if (!result.success) throw new Error(result.error.message)
      const websiteById = new Map(result.data.websites.map((website) => [website.id, website]))
      setAccounts(
        result.data.accounts.flatMap((account) => {
          if (account.archivedAt) return []
          const website = websiteById.get(account.websiteId)
          return website
            ? [
                {
                  id: account.id,
                  label: account.label,
                  websiteName: website.name,
                  entryUrl: website.entryUrl,
                },
              ]
            : []
        }),
      )
    } catch (cause) {
      console.warn(
        '[BrowserNewTabPage] 已保存账号加载失败:',
        cause instanceof Error ? cause.message : String(cause),
      )
      setAccounts([])
      setAccountsError(true)
    } finally {
      setAccountsLoading(false)
    }
  }, [workspaceRef])

  useEffect(() => {
    void loadAccounts()
    return observeWebResourcesChanged(() => void loadAccounts())
  }, [loadAccounts])

  return (
    <BrowserNewTabContent
      history={selectRecentBrowserHistory(history)}
      hasHistory={history.length > 0}
      clearState={clearState}
      onClear={() => void clear()}
      loading={loading}
      error={Boolean(error)}
      accounts={accounts}
      accountsLoading={accountsLoading}
      accountsError={accountsError}
      onOpenUrl={onOpenUrl}
      onOpenAccount={onOpenAccount}
      onAddAccount={onAddAccount}
      onRetry={() => void reload()}
      onRetryAccounts={() => void loadAccounts()}
    />
  )
}

export function BrowserNewTabContent({
  history,
  hasHistory = history.length > 0,
  clearState = 'idle',
  onClear,
  loading,
  error,
  accounts = [],
  accountsLoading = false,
  accountsError = false,
  onOpenUrl,
  onOpenAccount = () => undefined,
  onAddAccount = () => undefined,
  onRetry,
  onRetryAccounts = () => undefined,
}: {
  history: BrowserHistoryEntry[]
  hasHistory?: boolean
  clearState?: ClearHistoryState
  onClear: () => void
  loading: boolean
  error: boolean
  accounts?: BrowserNewTabAccount[]
  accountsLoading?: boolean
  accountsError?: boolean
  onOpenUrl: (url: string) => void
  onOpenAccount?: (accountId: string) => void
  onAddAccount?: () => void
  onRetry: () => void
  onRetryAccounts?: () => void
}): React.ReactElement {
  const clearScopeId = useId()
  return (
    <div className="browser-new-tab">
      <div className="browser-new-tab-inner">
        <section className="browser-new-tab-section">
          <div className="browser-new-tab-heading browser-new-tab-heading-with-action">
            <span className="browser-new-tab-heading-icon" aria-hidden="true">
              <IconGlobe size={18} />
            </span>
            <div>
              <h2>已保存账号</h2>
              <p>同站标签默认共享登录，选择其他账号可单独打开</p>
            </div>
            <button
              type="button"
              className="browser-new-tab-add-account"
              onClick={onAddAccount}
              title="添加账号"
            >
              添加账号
            </button>
          </div>

          {accounts.length > 0 ? (
            <div className="browser-new-tab-grid" aria-label="已保存的网站账号">
              {accounts.map((account) => (
                <button
                  type="button"
                  className="browser-new-tab-card"
                  key={account.id}
                  title={`${account.websiteName} · ${account.entryUrl}`}
                  onClick={() => onOpenAccount(account.id)}
                >
                  <span className="browser-new-tab-card-icon" aria-hidden="true">
                    <IconGlobe size={18} />
                  </span>
                  <span className="browser-new-tab-card-copy">
                    <span className="browser-new-tab-card-title">{account.label}</span>
                    <span className="browser-new-tab-card-url">{account.websiteName}</span>
                  </span>
                </button>
              ))}
            </div>
          ) : accountsLoading ? (
            <div className="browser-new-tab-empty">正在加载已保存账号…</div>
          ) : accountsError ? (
            <button type="button" className="browser-new-tab-retry" onClick={onRetryAccounts}>
              已保存账号加载失败，点击重试
            </button>
          ) : (
            <div className="browser-new-tab-empty">还没有保存账号，可从这里添加</div>
          )}
        </section>

        <section className="browser-new-tab-section">
          <div className="browser-new-tab-heading browser-new-tab-heading-with-action">
            <span className="browser-new-tab-heading-icon" aria-hidden="true">
              <IconClock size={18} />
            </span>
            <div>
              <h2>最近访问</h2>
              {hasHistory && (
                <p id={clearScopeId}>清空会删除本机所有工作空间的浏览记录，无法撤销。</p>
              )}
            </div>
            <button
              type="button"
              className="browser-new-tab-clear-history"
              aria-describedby={hasHistory ? clearScopeId : undefined}
              disabled={!hasHistory || loading || clearState === 'clearing'}
              onClick={onClear}
            >
              <IconTrash size={15} />
              {clearState === 'clearing' ? '正在清空…' : '清空浏览历史'}
            </button>
          </div>
          {clearState === 'failed' && (
            <p role="alert" className="browser-new-tab-clear-error">
              清空失败，浏览记录已保留。请重试。
            </p>
          )}

          {history.length > 0 ? (
            <div className="browser-new-tab-grid" aria-label="最近访问的网址">
              {history.map((entry) => (
                <button
                  type="button"
                  className="browser-new-tab-card"
                  key={entry.id}
                  title={entry.url}
                  onClick={() => onOpenUrl(entry.url)}
                >
                  <span className="browser-new-tab-card-icon" aria-hidden="true">
                    <IconGlobe size={18} />
                  </span>
                  <span className="browser-new-tab-card-copy">
                    <span className="browser-new-tab-card-title">
                      {entry.title?.trim() || getRecentBrowserUrlLabel(entry.url)}
                    </span>
                    <span className="browser-new-tab-card-url">
                      {getRecentBrowserUrlLabel(entry.url)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          ) : loading ? (
            <div className="browser-new-tab-empty">正在加载最近访问…</div>
          ) : error ? (
            <button type="button" className="browser-new-tab-retry" onClick={onRetry}>
              最近访问加载失败，点击重试
            </button>
          ) : (
            <div className="browser-new-tab-empty" role="status">
              {clearState === 'cleared'
                ? '已清空浏览历史，登录状态和收藏已保留。'
                : '访问过的网址会显示在这里'}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
