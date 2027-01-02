import { usePromotionAgent } from './use-promotion-agent'
import { promotionKey } from './promotion-store'
import { useState } from 'react'
import type { ProjectRef } from '@shared/workspace-ref'
import type { WebAffair } from '@shared/web-affairs/web-affair-types'
import { platformReviewLabel, submissionPlatforms } from '@shared/article-publishing/submission'
import { useProjectNavigationScope } from '../workspace-open/use-project-navigation-scope'
import {
  STATUS_LABELS,
  usePublishingSnapshot,
  isTerminal,
  needsAttention,
  recordStatuses,
  type PublishingRow,
} from '../article-publishing/publishing-history'
import { usePublishingResources } from '../article-publishing/use-publishing-resources'
import { articlePublishingPlatformLabel } from '../article-publishing/launch-article-publishing'
import { CHECKPOINT_LABELS } from '../article-publishing/article-publishing-tab'
import { WEB_AFFAIR_NODE_STATUS_LABELS } from '../web-affairs/web-affair-view-model'
import { copyTextToClipboard } from '../../utils/clipboard'
import { useToastStore } from '../../components/common/Toast'
import { openOriginal, openSubmission, useRecordFilters } from './submission-navigation'
import './submissions.css'

function Evidence({ affair }: { affair: WebAffair }) {
  const publishing = affair.articlePublishing
  return (
    <>
      {publishing?.publication.observedAt && (
        <p>平台结果回读 · {new Date(publishing.publication.observedAt).toLocaleString()}</p>
      )}
      {publishing?.checkpoints.map((step) => (
        <details key={step.stepId} open={!!step.error || step.stepId === 'verify-publication'}>
          <summary>
            {step.label} ·{' '}
            {(step.stepId === 'verify-publication' ? platformReviewLabel(publishing) : undefined) ??
              CHECKPOINT_LABELS[step.status] ??
              step.status}
          </summary>
          {step.error && <p>{step.error.message}</p>}
          {step.evidence.map((line, index) => (
            <p key={index}>{line}</p>
          ))}
          {step.details?.map((detail) => (
            <p key={detail.id}>
              {detail.evidence} {detail.reason} {detail.recheck?.evidence} {detail.recheck?.reason}{' '}
              {detail.observedAt && <small>{new Date(detail.observedAt).toLocaleString()}</small>}
            </p>
          ))}
          {!step.details?.length && !step.evidence.length && <small>暂无核验证据</small>}
        </details>
      ))}
      {affair.phoneDelivery && (
        <>
          <p>手机人工提交及补录凭据未经平台核验。</p>
          {affair.flow.nodes.map((node) => (
            <p key={node.id}>
              {node.title} · {WEB_AFFAIR_NODE_STATUS_LABELS[node.status]}
              <br />
              {node.lastResultNote}
            </p>
          ))}
        </>
      )}
      {affair.attempts.map(
        (attempt) => attempt.failureMessage && <p key={attempt.id}>{attempt.failureMessage}</p>,
      )}
      {affair.events.slice(-5).map((event) => (
        <p key={event.id}>
          <small>{new Date(event.occurredAt).toLocaleString()}</small> {event.summary}
        </p>
      ))}
    </>
  )
}

export function filterRecords(
  rows: PublishingRow[],
  platform: string,
  status: string,
  keyword: string,
  accounts: Map<string, string>,
) {
  const query = keyword.trim().toLocaleLowerCase()
  return rows.filter(
    (row) =>
      isTerminal(row) &&
      (!platform || platform === row.adapterId) &&
      (!status || status === row.status) &&
      [
        row.title,
        row.submission?.path,
        row.markdownPath,
        row.accountId,
        accounts.get(row.accountId),
        articlePublishingPlatformLabel(row.adapterId),
        row.url,
      ].some((value) => value?.toLocaleLowerCase().includes(query)),
  )
}

async function copyLink(url: string) {
  const toast = useToastStore.getState()
  try {
    await copyTextToClipboard(url)
    toast.show('已复制公开链接', 'success')
  } catch {
    toast.show('无法复制，请手动选择链接', 'error')
  }
}

export function SubmissionRecords({ tabId }: { tabId: string }) {
  const { projectRef } = useProjectNavigationScope()
  return projectRef ? (
    <Records tabId={tabId} key={promotionKey(projectRef)} projectRef={projectRef} />
  ) : (
    <p>请先打开项目。</p>
  )
}

function Records({ projectRef, tabId }: { projectRef: ProjectRef; tabId: string }) {
  const [id, select] = useState<string>()
  const { platform, status, keyword, change } = useRecordFilters(projectRef)
  const { tasks, selected, error, retry } = usePublishingSnapshot(projectRef, id)
  const { resources, error: accountError } = usePublishingResources(projectRef)
  usePromotionAgent(projectRef, tabId, 'publish', () => {
    const pending = tasks?.filter(
      (task) => needsAttention(task) && (!platform || task.adapterId === platform),
    )
    return {
      平台: platform || '全部',
      状态: status || '全部',
      关键词: keyword.slice(0, 200),
      待处理: pending
        ? [
            pending.length + ' 项',
            ...pending
              .slice(0, 5)
              .map((task) =>
                [
                  task.adapterId,
                  task.reviewLabel ?? STATUS_LABELS[task.status],
                  task.title.slice(0, 120),
                ].join(' · '),
              ),
          ].join('，')
        : '尚未读取',
    }
  })
  const accounts = new Map(resources?.accounts.map((a) => [a.id, a.label]))
  const rows = filterRecords(tasks ?? [], platform, status, keyword, accounts)
  const current = rows.find((row) => row.id === id)
  return (
    <main className="submission-records">
      <header>
        <h1>
          全部投稿记录 <small>{rows.length} 条</small>
        </h1>
        <div>
          <select
            aria-label="按平台筛选"
            value={platform}
            onChange={(e) => change({ platform: e.target.value })}
          >
            <option value="">全部平台</option>
            {submissionPlatforms.map((value) => (
              <option key={value} value={value}>
                {articlePublishingPlatformLabel(value)}
              </option>
            ))}
          </select>
          <select
            aria-label="按状态筛选"
            value={status}
            onChange={(e) => change({ status: e.target.value })}
          >
            <option value="">全部状态</option>
            {recordStatuses.map((value) => (
              <option key={value} value={value}>
                {STATUS_LABELS[value]}
              </option>
            ))}
          </select>
          <input
            type="search"
            aria-label="搜索投稿记录"
            placeholder="标题、文件夹或账号"
            value={keyword}
            onChange={(e) => change({ keyword: e.target.value })}
          />
        </div>
      </header>
      {accountError && <p role="alert">账号目录暂不可用，显示原账号 ID。</p>}
      {error ? (
        <p role="alert">
          {error}
          <button type="button" onClick={retry}>
            重试
          </button>
        </p>
      ) : !tasks ? (
        <p>正在读取投稿记录…</p>
      ) : !rows.length ? (
        <p>无匹配投稿记录</p>
      ) : (
        <div className="submission-archive">
          <div className="submission-table">
            <table>
              <thead>
                <tr>
                  {['时间', '平台', '稿件文件夹与标题', '账号', '最终状态', '公开链接'].map(
                    (label) => (
                      <th key={label}>{label}</th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} aria-selected={row.id === id} onClick={() => select(row.id)}>
                    <td>{new Date(row.updatedAt).toLocaleString()}</td>
                    <td>{articlePublishingPlatformLabel(row.adapterId)}</td>
                    <td>
                      <button type="button" className="submission-title">
                        {row.title}
                      </button>
                      <small
                        className="submission-path"
                        title={row.submission?.path ?? row.markdownPath}
                      >
                        {(row.submission?.path ?? row.markdownPath)?.replace(
                          projectRef.path + '/',
                          '',
                        )}
                      </small>
                    </td>
                    <td>{accounts.get(row.accountId) ?? row.accountId}</td>
                    <td>
                      <span className={'article-publishing-status ' + row.status}>
                        {row.reviewLabel ?? STATUS_LABELS[row.status]}
                      </span>
                    </td>
                    <td>
                      {row.url ? (
                        <button
                          type="button"
                          title={row.url}
                          onClick={(e) => {
                            e.stopPropagation()
                            void copyLink(row.url!)
                          }}
                        >
                          复制链接
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {current && (
            <aside aria-label="投稿核验证据">
              <header>
                <strong>投稿证据快照</strong>
                <button type="button" onClick={() => select(undefined)}>
                  关闭
                </button>
              </header>
              <h2>{current.title}</h2>
              <p>
                {articlePublishingPlatformLabel(current.adapterId)} ·{' '}
                {accounts.get(current.accountId) ?? current.accountId} ·{' '}
                {current.reviewLabel ?? STATUS_LABELS[current.status]}
              </p>
              <p>{new Date(current.updatedAt).toLocaleString()}</p>
              <p className="submission-path" title={current.markdownPath}>
                {current.markdownPath?.replace(projectRef.path + '/', '')}
              </p>
              {current.url && <p>{current.url}</p>}
              <div>
                <button
                  type="button"
                  disabled={!current.markdownPath}
                  onClick={() =>
                    current.markdownPath &&
                    void openOriginal(projectRef, current.markdownPath, current.adapterId)
                  }
                >
                  打开原稿
                </button>
                <button type="button" onClick={() => openSubmission(projectRef, current)}>
                  打开投稿 Tab
                </button>
              </div>
              {selected?.id === current.id ? <Evidence affair={selected} /> : <p>正在读取证据…</p>}
            </aside>
          )}
        </div>
      )}
    </main>
  )
}
