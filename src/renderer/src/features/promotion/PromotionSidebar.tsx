import { useEffect } from 'react'
import { isManuscript } from '@shared/article-publishing/submission'
import { SubmissionSidebar } from './SubmissionSidebar'
import { IconFolder, IconRefresh } from '../../components/common/Icons'
import { FileTree } from '../../components/sidebar/FileTree'
import { useUIStore } from '../../stores/ui-store'
import { WritingSidebar, FinalManuscripts } from './WritingSidebar'
import { AssetSidebar } from './AssetSidebar'
import { openPromotionPage } from './asset-library'
import { useFsStore } from '../../stores/fs-store'
import { NewOperationsDraftButton } from '../article-publishing/ArticlePublishingSidebar'
import { usePublishingHistory } from '../article-publishing/publishing-history'
import { showProjectFiles, useActiveLocalRoot } from '../workspace-open/project-tools'
import { promotionPage, promotionStages } from './promotion-stages'
import { useProjectNavigationScope } from '../workspace-open/use-project-navigation-scope'
import { DraftTopicContext, TopicSidebar } from './TopicSidebar'
import './promotion.css'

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
  if (!workspaceRef) return <div className="project-panel-empty">请先打开本地项目。</div>

  return (
    <>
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
          {stage === 'topics' && <TopicSidebar workspace={workspaceRef} />}
          {stage === 'drafts' && (
            <>
              <DraftTopicContext workspace={workspaceRef} />
              <WritingSidebar key={workspaceRef.path} workspaceRef={workspaceRef} />
              <Manuscripts />
            </>
          )}
          {stage === 'publish' && (
            <>
              <SubmissionSidebar
                key={workspaceRef.path}
                workspaceRef={workspaceRef}
                onNewPublishing={onNewPublishing}
              />
              <FinalManuscripts workspaceRef={workspaceRef} />
            </>
          )}
          {stage === 'assets' && (
            <AssetSidebar key={workspaceRef.path} workspaceRef={workspaceRef} />
          )}
          {info && 'unavailable' in info && (
            <section className="promotion-info">
              <strong>{info.label}</strong>
              <p>{info.unavailable}</p>
              <button type="button" onClick={() => openPromotionPage(workspaceRef, info.id)}>
                查看环节说明
              </button>
            </section>
          )}
        </div>
      </div>
    </>
  )
}
