import { browserSiteKey } from '@shared/web-resources/browser-site-key'
import { useEffect, useState } from 'react'
import { useUIStore } from '../../stores/ui-store'
import type { Tab } from '../../types'
import { resolveAndOpenWebResourceTab } from '../../features/web-resources/web-resource-tab'
import { openWebAccountDraftTab } from '../../features/web-resources/open-default-browser-tab'
import { notifyWebResourcesChanged } from '../../features/web-resources/web-resource-events'

export function BrowserAccountMenu({
  tab,
  close,
}: {
  tab: Tab
  close: () => void
}): React.ReactElement {
  const { workspaceRef } = tab
  const accountId = tab.webResourceRef?.accountId
  const [site, setSite] = useState<{
    name: string
    url: string
    label: string
    other: Array<{ id: string; label: string }>
  }>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!workspaceRef || !accountId) return
    let stopped = false
    setError('')
    setSite(undefined)
    void window.cclinkStudio.webResources
      .getSnapshot({ workspaceRef })
      .then((result) => {
        if (stopped) return
        if (!result.success) throw new Error(result.error.message)
        const accounts = result.data.accounts.filter((item) => !item.archivedAt)
        const current = accounts.find((item) => item.id === accountId)
        const website = result.data.websites.find((item) => item.id === current?.websiteId)
        if (!current || !website) throw new Error('该账号已归档或删除，请在网站与账号中核对')
        const key = browserSiteKey(website.origin)
        const sameSite = new Set(
          result.data.websites
            .filter((w) => key && browserSiteKey(w.origin) === key)
            .map((w) => w.id),
        )
        setSite({
          label: current.label,
          name: website.name,
          url: website.entryUrl,
          other: accounts.filter((item) => sameSite.has(item.websiteId) && item.id !== accountId),
        })
      })
      .catch((cause) => {
        if (!stopped) setError(cause.message || '读取账号失败')
      })
    return () => {
      stopped = true
    }
  }, [workspaceRef, accountId, attempt])
  const open = async (id?: string) => {
    if (!workspaceRef || busy) return
    setBusy(true)
    try {
      if (id) await resolveAndOpenWebResourceTab(id, workspaceRef, { matchEntry: true })
      else {
        const result = await openWebAccountDraftTab(workspaceRef, { initialUrl: site?.url })
        if (!result.success) throw new Error(result.error || '创建账号环境失败')
      }
      close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '打开账号失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <strong>当前账号 · {site?.label ?? (accountId ? tab.title : '暂不可保存')}</strong>
      {error ? (
        <>
          <p role="alert">{error}</p>
          <button onClick={() => setAttempt((n) => n + 1)}>重试</button>
        </>
      ) : site ? (
        <>
          <p>{site.name} · 本机登录环境</p>
          <hr />
          <p>{site.other.length ? '同站账号 · 在新标签打开' : '该网站还没有其他账号'}</p>
          {site.other.map((account) => (
            <button
              key={account.id}
              title={account.label}
              disabled={busy}
              onClick={() => void open(account.id)}
            >
              ↗ <span>{account.label}</span>
            </button>
          ))}
        </>
      ) : (
        <p>
          {accountId ? '正在读取账号…' : tab.browserSaveError || '当前网页没有可保存的登录环境'}
        </p>
      )}
      <button
        disabled={busy || !workspaceRef || (!!accountId && !site)}
        onClick={() => void open()}
      >
        ＋ 添加账号
      </button>
      <hr />
      <button
        onClick={() => {
          close()
          useUIStore.getState().showPanel('operations')
          notifyWebResourcesChanged()
        }}
      >
        管理网站与账号
      </button>
    </>
  )
}
