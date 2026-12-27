import { useState } from 'react'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import { phonePlatformForOrigin } from '@shared/ipc/android-phone-apps'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { CompanyPhone, CompanyPhoneDelivery } from '../company-workspace/CompanyPhone'
import { usePublishingResources } from '../article-publishing/use-publishing-resources'
import { usePublishingSnapshot } from '../article-publishing/publishing-history'
import { ManuscriptCard } from './ManuscriptFiles'

export function PhoneSubmission({
  tab,
  workspaceRef,
}: {
  tab: Tab
  workspaceRef: LocalWorkspaceRef
}) {
  const { submission, affairId } = tab.articlePublishing!
  const { resources, error } = usePublishingResources(workspaceRef)
  const history = usePublishingSnapshot(affairId ? workspaceRef : null, affairId ?? undefined)
  const saved = history.selected
  const [chosen, setChosen] = useState('')
  const [manage, setManage] = useState(false)
  const markdownPath = saved?.materials[0]?.path ?? submission?.markdownPath
  const accounts =
    resources?.accounts.flatMap((account) => {
      const website = resources.websites.find((site) => site.id === account.websiteId)
      return website &&
        phonePlatformForOrigin(website.origin) === 'xiaohongshu' &&
        !account.archivedAt &&
        !account.mergedIntoAccountId
        ? [{ account, website, status: 'checking' as const, label: account.label }]
        : []
    }) ?? []
  const accountId = saved?.accountIds[0] ?? chosen
  const account = accounts.find((row) => row.account.id === accountId)
  const [revision, setRevision] = useState(0)
  return (
    <main className="article-publishing-page">
      <header className="article-publishing-header">
        <div>
          <span>小红书 · Android 真机</span>
          <h1>手机投递</h1>
          <p>网页自动发布已停用。请本人在手机上核对账号、填写并提交。</p>
        </div>
      </header>
      {markdownPath && (
        <ManuscriptCard
          workspaceRef={workspaceRef}
          markdownPath={markdownPath}
          platform="xiaohongshu"
          submission={submission}
          onRefresh={() => setRevision((n) => n + 1)}
        />
      )}
      <section className="article-publishing-card">
        {error || history.error ? (
          <div role="alert" className="article-publishing-error">
            {error || history.error}
          </div>
        ) : null}
        {affairId && !saved ? (
          <p>{history.tasks ? '手机记录不可用' : '正在读取原投递…'}</p>
        ) : (
          <>
            <label>
              小红书账号
              <select
                value={accountId}
                disabled={!!affairId}
                onChange={(e) => setChosen(e.target.value)}
              >
                <option value="">请选择已保存账号</option>
                {accounts.map((row) => (
                  <option key={row.account.id} value={row.account.id}>
                    {row.account.label}
                  </option>
                ))}
              </select>
            </label>
            {resources && !accounts.length && <p>请先在「网站与账号」中添加小红书账号。</p>}
            {manage ? (
              <>
                <button type="button" onClick={() => setManage(false)}>
                  返回投递
                </button>
                <CompanyPhone workspaceRef={workspaceRef} accounts={accounts} />
              </>
            ) : account && markdownPath ? (
              <CompanyPhoneDelivery
                key={accountId + revision}
                workspaceRef={workspaceRef}
                account={account}
                markdownPath={markdownPath}
                submission={submission}
                affairId={affairId}
                onManage={() => setManage(true)}
                onCreated={(created) =>
                  useTabStore.getState().updateTabArticlePublishing(tab.id, {
                    submission,
                    affairId: created.id,
                    phone: true,
                  })
                }
              />
            ) : (
              <button type="button" onClick={() => setManage(true)}>
                管理手机
              </button>
            )}
          </>
        )}
      </section>
    </main>
  )
}
