import { useState } from 'react'
import { usePublishingHistory, publishingHistoryTab } from './publishing-history'
import { articlePublishingPlatformLabel } from './launch-article-publishing'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useCommandStore } from '../../stores/command-store'
import { WorkspaceDataLocation } from '../workspace-open/WorkspaceDataLocation'

export const STATUS_LABELS = {
  unverified: '凭据未核验',
  draft: '草稿',
  preparing: '正在启动',
  running: '执行中',
  'checking-runtime': '待核验',
  'waiting-human': '待处理',
  interrupted: '已中断',
  cancelled: '已终止',
  failed: '失败',
  published: '已发布',
  'result-unknown': '结果未知',
} as const

export function NewOperationsDraftButton() {
  const [error, setError] = useState<string>()
  return (
    <>
      <button
        type="button"
        onClick={async () => {
          const result = await useCommandStore
            .getState()
            .executeCommand('workspace.create-operations-draft', { source: 'toolbar' })
          setError(result.ok ? undefined : result.message || '新建运营稿失败')
        }}
      >
        新建运营稿
      </button>
      {error && (
        <div className="article-publishing-error" role="alert">
          {error}
        </div>
      )}
    </>
  )
}

export function ArticlePublishingSidebar({
  workspaceRef,
  showDraftAction = true,
}: {
  workspaceRef: WorkspaceRef
  showDraftAction?: boolean
}): React.ReactElement {
  const openTab = useTabStore((state) => state.openTab)
  const { tasks: history, error, retry } = usePublishingHistory()
  const tasks = history?.filter((item) => !item.phone)

  if (workspaceRef.kind !== 'local') {
    return <div className="article-publishing-sidebar-empty">请先打开本地工作空间。</div>
  }

  return (
    <div className="article-publishing-sidebar">
      <WorkspaceDataLocation path={workspaceRef.path} />
      {showDraftAction && <NewOperationsDraftButton key={workspaceRef.path} />}
      {error && (
        <div className="article-publishing-error" role="alert">
          {error}
          <button type="button" onClick={retry}>
            重试
          </button>
        </div>
      )}
      {!tasks && !error ? (
        <div className="article-publishing-sidebar-empty">正在读取发布历史…</div>
      ) : null}
      {tasks?.length === 0 ? (
        <div className="article-publishing-sidebar-empty">
          还没有发布记录。点击标题栏的＋选择一篇 Markdown。
        </div>
      ) : null}
      <div className="article-publishing-history-list">
        {tasks?.map((affair) => {
          const account = affair.accountId.slice(0, 8)
          return (
            <button
              type="button"
              key={affair.id}
              className="article-publishing-history-row"
              onClick={() => openTab(publishingHistoryTab(workspaceRef, affair))}
            >
              <span className="article-publishing-history-title">{affair.title}</span>
              <span className={`article-publishing-status ${affair.status}`}>
                {STATUS_LABELS[affair.status]}
              </span>
              <small>
                {articlePublishingPlatformLabel(affair.adapterId)} · 账号 {account} ·{' '}
                {new Date(affair.updatedAt).toLocaleString()}
              </small>
            </button>
          )
        })}
      </div>
    </div>
  )
}
