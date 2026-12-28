import { panelForStage } from './promotion-stages'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { openRemoteFile } from '../cclink-remote/remote-file-navigation'
import { localWorkspaceRef, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { createStore, useStore } from 'zustand'
import { createPromotionProjection } from './promotion-store'
import type { ProjectRef } from '@shared/workspace-ref'
import type {
  Manuscript,
  SubmissionRef,
  ManuscriptPlatform,
} from '@shared/article-publishing/submission'
import { useUIStore } from '../../stores/ui-store'
import { useTabStore } from '../../stores/tab-store'
import { useToastStore } from '../../components/common/Toast'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { openLocalFile } from '../local-browse/open-local-path'
import { manuscriptPath, manuscriptRoot, writingFiles } from '@shared/promotion-writing'
import { openManuscript } from './writing-store'
import {
  getArticlePublishingFileDetails,
  sameSubmission,
} from '../article-publishing/article-publishing-tab'
import {
  publishingHistoryTab,
  submissionTitle,
  type PublishingRow,
} from '../article-publishing/publishing-history'

// The summary and the records table share filters only. WebAffair owns all execution facts.
const useFilters = createPromotionProjection(() =>
  createStore<{
    platform: string
    status: string
    keyword: string
  }>(() => ({ platform: '', status: '', keyword: '' })),
)
export function useRecordFilters(workspaceRef: ProjectRef) {
  const { store } = useFilters(workspaceRef)
  return { ...useStore(store), change: store.setState }
}

export function openRecords(workspaceRef: ProjectRef) {
  useTabStore.getState().openTab({
    type: 'promotion',
    promotionStage: 'publish',
    workspaceRef,
    title: '全部投稿记录',
    icon: '◷',
  })
}

export function matchingRow(rows: PublishingRow[], ref: SubmissionRef) {
  return rows.find((row) =>
    row.submission
      ? sameSubmission(ref, row.submission)
      : row.adapterId === ref.platform && row.markdownPath === ref.markdownPath,
  )
}

export function frozenSource(path: string) {
  const match = /[/\\]快照-([a-f0-9]{64})[/\\](.+)$/.exec(path)
  if (match) return { version: match[1], source: match[2].replaceAll('\\', '/') }
}
async function openFrozen(ref: RemoteWorkspaceRef, target: PublishingRow | SubmissionRef) {
  const intent = captureWorkbenchIntent(ref)
  try {
    const { root, snapshot } = await window.cclinkStudio.promotionTopics.history(ref)
    intent.assertCurrent()
    const submission =
      'id' in target ? snapshot.affairs.find((a) => a.id === target.id)?.submission : target
    const original = submission && frozenSource(submission.markdownPath)
    if (!submission || !original || !submission.markdownPath.startsWith(root + '/'))
      throw Error('此投稿不属于当前远程项目')
    try {
      const latest = await window.cclinkStudio.promotionTopics.snapshot(ref, {
        path: original.source,
        ...(ref.transport === 'codexhost' && { version: original.version }),
        platform: submission.platform,
      })
      intent.assertCurrent()
      if (latest.version !== original.version) {
        if (!('id' in target)) throw Error('远程稿件或图片已更新，请重新选择后核对。')
        if (!window.confirm('远程稿件或图片已更新，当前记录仍使用原快照。继续查看原投稿？')) return
      }
    } catch (e) {
      intent.assertCurrent()
      if (!('id' in target)) throw e
      if (!window.confirm('无法复核远程原稿：' + String(e) + '。是否查看已固定的本机记录？')) return
    }
    intent.assertCurrent()
    const local = await openWorkspaceRef(localWorkspaceRef(root))
    if (local.kind !== 'local' || local.path !== root) throw Error('本机快照工作空间已变化')
    openSubmission(local, target)
  } catch (e) {
    useToastStore.getState().show(String(e), 'error')
  }
}

export function openSubmission(workspaceRef: ProjectRef, target: PublishingRow | SubmissionRef) {
  if (workspaceRef.kind === 'remote') {
    void openFrozen(workspaceRef, target)
    return
  }
  const tab =
    'id' in target
      ? publishingHistoryTab(workspaceRef, target)
      : {
          type: 'article-publishing' as const,
          workspaceRef,
          icon: '📰',
          title: submissionTitle(target),
          articlePublishing: { affairId: null, submission: target },
        }
  useTabStore.getState().openTab({
    ...tab,
    articlePublishing: {
      ...tab.articlePublishing,
      ...(!tab.articlePublishing.submission && { fromPromotion: true as const }),
    },
  })
  useUIStore.getState().showPanel(panelForStage('publish'))
  useUIStore.getState().setAgentPanelMode('right')
  useUIStore.getState().showAgentChat()
}

export async function readManuscript(
  workspaceRef: ProjectRef,
  path: string,
  platform: ManuscriptPlatform,
): Promise<Manuscript> {
  if (workspaceRef.kind === 'remote')
    return (await window.cclinkStudio.promotionTopics.snapshot(workspaceRef, { path, platform }))
      .manuscript
  const result = await window.cclinkStudio.articlePublishing.inspectManuscript({
    workspaceRef,
    path,
    platform,
  })
  if (!result.success) throw Error(result.error.message)
  return result.data
}

export async function openOriginal(
  workspaceRef: ProjectRef,
  markdownPath: string,
  platform: ManuscriptPlatform,
) {
  const intent = captureWorkbenchIntent(workspaceRef)
  try {
    if (workspaceRef.kind === 'remote') {
      const original = frozenSource(markdownPath)
      if (!original || !openRemoteFile(workspaceRef, original.source)) throw Error('原稿路径不可用')
      return
    }
    const { ref } = await readManuscript(workspaceRef, markdownPath, platform)
    if (!intent.current()) return
    const { workspaceRelativePath } = getArticlePublishingFileDetails(
      ref.markdownPath,
      workspaceRef.path,
    )
    if (
      workspaceRelativePath?.startsWith(manuscriptRoot + '/') &&
      workspaceRelativePath.endsWith('/' + writingFiles.body)
    ) {
      // Only a folder registered by S03 owns a writing tab. Arbitrary Markdown still opens normally.
      const result = await window.cclinkStudio.fs.promotionWriting({
        workspacePath: workspaceRef.path,
        command: { action: 'scan' },
      })
      if (!intent.current()) return
      if (result.success) {
        const draft = result.index.drafts.find(
          (d) => manuscriptPath(d) + '/' + writingFiles.body === workspaceRelativePath,
        )
        const topic = draft && result.index.topics.find((t) => t.id === draft.topicId)
        if (draft && topic) return openManuscript(workspaceRef, draft, topic.title)
      }
    }
    await openLocalFile(ref.markdownPath, { workspaceOnly: true })
  } catch (error) {
    if (intent.current()) useToastStore.getState().show(String(error), 'error')
  }
}
