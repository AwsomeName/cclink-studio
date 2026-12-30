import { RemoteFileTree } from '../cclink-remote/RemoteFileTree'
import { promotionKey } from './promotion-store'
import { RemoteOperationStatus } from './remote-operation'
import { useEffect, useLayoutEffect, useState } from 'react'
import { isManuscript } from '@shared/article-publishing/submission'
import { SubmissionSidebar } from './SubmissionSidebar'
import { IconFolder, IconRefresh } from '../../components/common/Icons'
import { FileTree } from '../../components/sidebar/FileTree'
import { WritingSidebar } from './WritingSidebar'
import { AssetSidebar } from './AssetSidebar'
import { useFsStore } from '../../stores/fs-store'
import { useCommandStore } from '../../stores/command-store'
import { usePublishingHistory } from '../article-publishing/publishing-history'
import { showProjectFiles, useActiveLocalRoot } from '../workspace-open/project-tools'
import { useUIStore } from '../../stores/ui-store'
import { panelForStage, promotionPage, type PromotionStage } from './promotion-stages'
import { useProjectNavigationScope } from '../workspace-open/use-project-navigation-scope'
import { TopicSidebar } from './TopicSidebar'
import './promotion.css'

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

export function PromotionSidebar({ stage }: { stage: PromotionStage }) {
  const workspaceRef = useProjectNavigationScope().projectRef
  const { pending, error } = usePublishingHistory()
  useLayoutEffect(() => {
    if (!workspaceRef && useUIStore.getState().activePanel === panelForStage(stage))
      useUIStore.setState({ activePanel: 'files' })
  }, [workspaceRef, stage])
  if (!workspaceRef) return null

  return (
    <>
      {stage !== 'assets' && (
        <div className="sidebar-header">
          <span className="sidebar-header-title">{promotionPage(stage)?.name}</span>
          {stage === 'publish' && (
            <small title={error}>
              {error
                ? '待处理数不可用'
                : pending === undefined
                  ? '读取中…'
                  : pending
                    ? `待我处理 ${pending}`
                    : '无待处理'}
            </small>
          )}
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
      )}
      <div className="sidebar-content">
        <div className="promotion-stage-content" key={promotionKey(workspaceRef) + stage}>
          {workspaceRef.kind === 'remote' && <RemoteOperationStatus workspace={workspaceRef} />}
          {stage === 'topics' && <TopicSidebar workspace={workspaceRef} />}
          {stage === 'drafts' && (
            <>
              <WritingSidebar key={promotionKey(workspaceRef)} workspaceRef={workspaceRef} />
              {workspaceRef.kind === 'local' ? (
                <Manuscripts />
              ) : (
                <RemoteFileTree workspaceRef={workspaceRef} filterFile={isManuscript} />
              )}
            </>
          )}
          {stage === 'publish' && (
            <SubmissionSidebar key={promotionKey(workspaceRef)} workspaceRef={workspaceRef} />
          )}
          {stage === 'assets' && (
            <AssetSidebar key={promotionKey(workspaceRef)} workspaceRef={workspaceRef} />
          )}
        </div>
      </div>
    </>
  )
}
