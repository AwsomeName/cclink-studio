import { useEffect } from 'react'
import { isMarkdownDocumentPath } from '@shared/markdown-document'
import { isLongtermPath } from '@shared/work-task/longterm-task-file'
import { isProjectAffairPath } from '@shared/work-task/project-affair'
import { isWorkTaskPath } from '@shared/work-task/work-task-file'
import { IconFolder, IconPlus, IconRefresh } from '../../components/common/Icons'
import { FileTree } from '../../components/sidebar/FileTree'
import { useUIStore } from '../../stores/ui-store'
import { useTabStore } from '../../stores/tab-store'
import { useFsStore } from '../../stores/fs-store'
import {
  ArticlePublishingSidebar,
  NewOperationsDraftButton,
} from '../article-publishing/ArticlePublishingSidebar'
import { usePublishingHistory } from '../article-publishing/publishing-history'
import { showProjectFiles, useActiveLocalRoot } from '../workspace-open/project-tools'
import { promotionPage, promotionStages } from './promotion-stages'
import { useProjectNavigationScope } from '../workspace-open/use-project-navigation-scope'
import './promotion.css'

function isManuscript(path: string) {
  return (
    isMarkdownDocumentPath(path) &&
    !isWorkTaskPath(path) &&
    !isLongtermPath(path) &&
    !isProjectAffairPath(path)
  )
}

function Manuscripts() {
  const root = useActiveLocalRoot()
  const refresh = useFsStore((s) => s.refreshWorkspace)
  useEffect(() => {
    if (root) void refresh()
  }, [root, refresh])
  if (!root) return <div className="project-panel-empty">项目文件树暂不可用。</div>

  return (
    <FileTree
      filterFile={isManuscript}
      toolbar={
        <div className="promotion-toolbar">
          <strong>项目 Markdown</strong>
          <button
            type="button"
            className="sidebar-header-action"
            aria-label="刷新稿件"
            title="刷新稿件"
            onClick={() => void refresh()}
          >
            <IconRefresh size={13} />
          </button>
          <NewOperationsDraftButton />
        </div>
      }
    />
  )
}

export function PromotionSidebar({ onNewPublishing }: { onNewPublishing: () => void }) {
  const workspaceRef = useProjectNavigationScope().projectRef
  const stage = useUIStore((s) => s.promotionStage)
  const select = useUIStore((s) => s.setPromotionStage)
  const { pending, error } = usePublishingHistory()
  const info = promotionPage(stage)
  if (!workspaceRef)
    return (
      <div className="sidebar">
        <div className="project-panel-empty">请先打开本地项目。</div>
      </div>
    )

  return (
    <div className="sidebar promotion-sidebar" aria-label="项目宣发侧栏">
      <div className="sidebar-header">
        <span className="sidebar-header-title">项目宣发</span>
        <small title={error}>
          {error
            ? '待处理数不可用'
            : pending === undefined
              ? '读取中…'
              : pending
                ? `待我处理 ${pending}`
                : '无待处理'}
        </small>
        <button
          type="button"
          className="sidebar-header-action"
          title="切回项目文件树"
          aria-label="切回项目文件树"
          onClick={showProjectFiles}
        >
          <IconFolder size={15} />
        </button>
      </div>
      <div className="sidebar-content">
        <nav className="promotion-stages" aria-label="宣发五环节">
          {promotionStages.map(({ id, label }, index) => (
            <button type="button" key={id} aria-pressed={stage === id} onClick={() => select(id)}>
              <span className="promotion-index">{index + 1}</span>
              {label}
              {id === 'publish' && pending ? (
                <span className="activity-bar-badge" aria-label={pending + ' 项待我处理'}>
                  {pending}
                </span>
              ) : null}
            </button>
          ))}
        </nav>
        <div className="promotion-stage-content">
          {stage === 'drafts' && <Manuscripts />}
          {stage === 'publish' && (
            <>
              <div className="promotion-toolbar">
                <strong>发布记录</strong>
                <button
                  type="button"
                  className="sidebar-header-action"
                  title="新建文章发布"
                  aria-label="新建文章发布"
                  onClick={onNewPublishing}
                >
                  <IconPlus size={14} />
                </button>
              </div>
              <ArticlePublishingSidebar workspaceRef={workspaceRef} showDraftAction={false} />
            </>
          )}
          {info && (
            <section className="promotion-info">
              <strong>{info.label}</strong>
              <p>{info.unavailable}</p>
              <button
                type="button"
                onClick={() =>
                  useTabStore.getState().openTab({
                    type: 'promotion',
                    promotionStage: info.id,
                    workspaceRef,
                    title: info.label,
                    icon: '◉',
                  })
                }
              >
                查看环节说明
              </button>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
