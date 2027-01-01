import { matchesProjectView } from '@shared/project-view'
import { ProjectHistoryNotice } from '../../features/writing/WritingSidebar'
import { WritingEntry, WritingSession } from '../../features/writing/WritingSession'
import { CompanyProductPage } from '../../features/company-workspace/CompanyProduct'
import { CodexHostAgentPanel } from '../../features/codexhost-workspace/CodexHostAgentPanel'
import { backendPlatforms } from '@shared/backend-hosting'
import { CloudStoragePage } from '../../features/cloud-storage/CloudStoragePage'
import { CloudPage } from '../../features/cloud-services/CloudPage'
import { closeTabWithDraftPolicy } from '../../utils/close-tab'
import { openLocalFile } from '../../features/local-browse/open-local-path'
import { useEditorStore } from '../../stores/editor-store'
import { useCommandShortcutLabel } from '../../features/shortcuts/use-command-shortcut-label'
import {
  ApplicationConfirmation,
  useRegisteredSite,
} from '../../features/personal-app/RegisteredApplication'
import { WorkspaceSettingsForm } from '../../features/workspace-open/WorkspaceSettingsForm'
import { StudioHome } from '../../features/workspace-open/StudioHome'
import { ProjectProgressView } from '../../features/workspace-open/ProjectProgressView'
import { RemoteDesktopPageBar } from '../../features/remote-desktop/desktop-controls'
import { CapabilityMain } from '../../features/custom-capability/CapabilityMain'
import { DesignView } from '../../features/cad/product-design/DesignView'
import { BoardView } from '../../features/hardware/BoardView'
import { ProjectDocumentView } from '../../features/history/ProjectDocumentView'
import { CompanyWorkbench } from '../../features/company-workspace/CompanyWorkbench'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import { AddBackend } from '../../features/hosting/AddBackend'
import { LocalBackendPage } from '../../features/local-backends/LocalBackendPage'
import { LocalServicePage } from '../../features/hosting/LocalServicePage'
import { FrontendLanding } from '../../features/hosting/FrontendLanding'
import { ProjectApps } from '../../features/personal-app/ProjectApps'
import { FrontendTab } from '../../features/personal-app/HostingPage'
import { legacyApp, projectAppTab } from '../../features/personal-app/hosting-navigation'
import { CustomHome } from '../../features/personal-app/CustomHome'
import { PersonalAppHome } from '../../features/personal-app/PersonalAppHome'
import { useSpacePanel } from '../../features/personal-app/SpaceAgentPanel'
import { WorkspaceHomeFrame } from '../../features/workspace-open/WorkspaceHomeFrame'
import { ProjectHub } from '../../features/project-hub/ProjectHub'
import { HostOverview } from '../../features/hosts/HostOverview'
import { useInHosts } from '../../features/hosts/HostsRuntime'
import { WorkspaceHome } from '../../features/workspace-open/WorkspaceHome'
import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { Terminal as XtermTerminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type {
  TerminalHistory,
  TerminalPtyStartResult,
  TerminalSubmitCommandResult,
} from '@shared/ipc/terminal'
import { isTerminalFinalStatus, type TerminalExecutionEvent } from '@shared/terminal'
import type { Tab } from '../../types'
import {
  sameWorkspaceIdentity,
  workspaceRefKey,
  workspaceRefLabel,
  workspaceRefSourceLabel,
} from '../../../../shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useCommandStore } from '../../stores/command-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { isTerminalAccessEnded, useTerminalStore } from '../../stores/terminal-store'
import { resolveConversationTab } from '../../utils/conversation-tab'
import { submitTerminalCommand } from '../../utils/terminal-command'
import { resolveTerminalAltArrowSequence } from '../../utils/terminal-keyboard'
import {
  loadTerminalHistory,
  replayTerminalHistory,
  recordHistory,
  readMountedTerminal,
  createTerminalSnapshotReplay,
  subscribeTerminalInputAfterReplay,
} from '../../utils/terminal-replay'
import { terminalAccess, terminalInputBlockReason } from '../../utils/terminal-access'
import { CodexHostTerminalInfo, CodexHostTerminalPermission } from './CodexHostTerminalInfo'
import { resumeTerminal } from '../../features/context-actions/domains/terminal-context-actions'
import { useTerminalReason } from '../../features/workspace-open/project-tools'
import { newTerminal } from '../../bootstrap/commands/terminal-navigation'
import { isInteractiveTerminalRuntime } from '../../utils/terminal-tab'
import { ErrorBoundary } from '../common/ErrorBoundary'
import { PanelErrorFallback } from '../common/ErrorFallback'
import { DataSourceQueryTab } from '../data-sources/DataSourceQueryTab'
import { FolderBrowserTab } from '../../features/local-browse/FolderBrowserTab'
import { ProductDetail } from '../../features/app-development/product-workspace'
import { WebResourceDetailTab } from '../../features/web-resources/WebResourceDetailTab'
import { WebAffairTab } from '../../features/web-affairs/WebAffairTab'
import { WebAffairDraftTab } from '../../features/web-affairs/WebAffairDraftTab'
import { ArticlePublishingTab } from '../../features/article-publishing/ArticlePublishingTab'
import { PromotionInfoTab } from '../../features/promotion/PromotionInfoTab'
import { FilePreview, FilePreviewSurface } from './FilePreview'
import { MessageImageTabView } from './MessageImageTabView'
import { AndroidDisplay } from './AndroidDisplay'
import { GerberLayerPreview } from './GerberLayerPreview'
import { MarkdownEditor } from './MarkdownEditor'
import { SourceTextEditor } from './SourceTextEditor'
import { CadScriptVersionView } from '../../features/cad/CadScriptVersionView'
import { parseCadScriptVersionPath } from '../../features/cad/cad-script-versions'
import { WorkbenchAgentConversation } from './WorkbenchAgentConversation'
import { WeChatPreview } from './wechat/WeChatPreview'
import type { TerminalOutputLine } from '../../stores/terminal-store'
import { contentPresentation } from '../../utils/content-presentation'
import {
  pasteClipboardToTerminal,
  registerTerminalContextSurface,
  terminalContextTarget,
} from '../../features/context-actions/terminal-context-surface'
import { copyTextToClipboard } from '../../utils/clipboard'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
  isNativeEditableInputTarget,
} from '../../features/context-actions/context-menu-trigger'
import { ScheduledTaskTab } from '../../features/scheduled-tasks/ScheduledTaskTab'
import { RemoteFileViewer } from '../../features/cclink-remote/RemoteFileViewer'
import { RemoteAgentController } from '../../features/cclink-remote/remote-agent-controller'
import { PartView } from '../../features/part/PartView'
import { ProductShapeView, isProductShapeModel } from '../../features/cad/ProductShapeView'
import { MediaProductionTab } from '../../features/media-production/MediaProductionTab'
import { CompanyAccountsWorkbench } from '../../features/company-accounts/CompanyAccountsWorkbench'
import { useToastStore } from '../common/Toast'
import { BrowserNewTabPage } from './BrowserNewTabPage'
import { BrowserNavigationStatusPage } from './BrowserNavigationStatusPage'
import { PageBar } from './PageBar'
import { IconClose, IconSearch } from '../common/Icons'
import type { BrowserNavigationState } from '../../stores/browser-store'

const EMPTY_TERMINAL_OUTPUT_LINES: TerminalOutputLine[] = []

interface WorkbenchContentProps {
  activeTab: Tab | undefined
  isBrowserTab: boolean
  showBrowserNewTab: boolean
  browserNavigation: BrowserNavigationState | null
  onOpenBrowserUrl: (url: string) => void
  onOpenBrowserAccount: (accountId: string) => void
  onAddBrowserAccount: () => void
  onRetryBrowserNavigation: (url: string) => void
  onCancelBrowserNavigation: () => void
  contentRef: RefObject<HTMLDivElement | null>
  /** Split view: the Tabs belonging to this group. */
  groupTabs?: Tab[]
  /** Drawn over the content (split view: the unfocused group's web page picture). */
  overlay?: React.ReactNode
}

export function WorkbenchContent({
  activeTab,
  isBrowserTab,
  showBrowserNewTab,
  browserNavigation,
  onOpenBrowserUrl,
  onOpenBrowserAccount,
  onAddBrowserAccount,
  onRetryBrowserNavigation,
  onCancelBrowserNavigation,
  contentRef,
  groupTabs,
  overlay,
}: WorkbenchContentProps): React.ReactElement {
  const tabs = useTabStore((s) => s.tabs)
  const conversationTarget = activeTab ? resolveConversationTab(activeTab) : null
  const contextMenuOpen = useContextMenuStore((state) => state.open)
  const browserPreviewDataUrl = useContextMenuStore((state) => state.browserPreviewDataUrl)
  const clearBrowserPreview = useContextMenuStore((state) => state.clearBrowserPreview)
  const activeWorkspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const workspaceGeneration = useWorkspaceStore((state) => state.generation)
  const personal = useFixedSpacesStore((s) => s.spaces?.personal)
  const spacePath =
    activeWorkspaceRef.kind === 'local' &&
    personal?.diaryRootConfirmed &&
    personal.workspacePath === activeWorkspaceRef.path
      ? personal.workspacePath
      : undefined
  const appSettings = useWorkspaceStore((s) => s.settingsSnapshot)
  const site = useRegisteredSite()
  const personalSettings =
    spacePath &&
    (groupTabs ?? tabs).find(
      (t) => t.type === 'settings' && t.settingsSection === 'personalization',
    )
  const homeTab = (groupTabs ?? tabs).find((t) => t.type === 'workspace-home' && !t.hubPath)
  const showHome = !activeTab || (activeTab.type === 'workspace-home' && !activeTab.hubPath)
  const appTab =
    activeTab?.type === 'settings' ||
    activeTab?.type === 'frontend-hosting' ||
    activeTab?.type === 'backend-hosting' ||
    projectAppTab(activeTab)
  const revision = useSpacePanel((s) => s.revision)
  const inHosts = useInHosts()

  useEffect(() => {
    if (contextMenuOpen || !browserPreviewDataUrl) return
    const timer = window.setTimeout(clearBrowserPreview, 120)
    return () => window.clearTimeout(timer)
  }, [browserPreviewDataUrl, clearBrowserPreview, contextMenuOpen])

  return (
    <div
      className="workbench-content"
      style={
        isBrowserTab && activeTab?.hostingNarrow
          ? { maxWidth: 390, marginInline: 'auto', width: '100%' }
          : undefined
      }
      data-workbench-content-tab={activeTab?.id}
      ref={contentRef}
    >
      {activeWorkspaceRef.kind === 'local' && !spacePath && (
        <ProjectHistoryNotice root={activeWorkspaceRef.path} key={activeWorkspaceRef.path} />
      )}
      <ErrorBoundary
        fallback={(error, retry) => (
          <PanelErrorFallback error={error} retry={retry} title="Tab 内容" />
        )}
      >
        {activeTab?.hubPath && <ProjectHub key={activeTab.id} path={activeTab.hubPath} />}
        {activeTab?.type === 'remote-desktop' && <RemoteDesktopPageBar tab={activeTab} />}
        {inHosts && showHome && <HostOverview />}
        {!inHosts &&
          (showHome ||
            (homeTab && !spacePath && appTab && activeWorkspaceRef.kind === 'local') ||
            (spacePath && homeTab && tabs.some((t) => t.settingsSection === 'personalization'))) &&
          activeWorkspaceRef.kind !== 'global' && (
            <WorkspaceHomeFrame key={workspaceGeneration} visible={showHome}>
              <WorkspaceHome key={(homeTab?.id ?? '') + (spacePath ? revision : '')} />
            </WorkspaceHomeFrame>
          )}
        {!spacePath &&
          activeTab?.type === 'settings' &&
          activeTab.settingsSection === 'personalization' &&
          activeWorkspaceRef.kind === 'local' && (
            <ProjectApps
              key={activeTab.id + ':' + workspaceGeneration}
              root={activeWorkspaceRef.path}
            />
          )}
        {personalSettings && spacePath && (
          <div
            className="project-home-shell"
            style={personalSettings.id === activeTab?.id ? undefined : { display: 'none' }}
          >
            <PersonalAppHome
              key={personalSettings.id + spacePath}
              workspacePath={spacePath}
              settings
              active={personalSettings.id === activeTab?.id}
            />
          </div>
        )}
        {activeWorkspaceRef.kind === 'local' &&
          (groupTabs ?? tabs).map((tab) =>
            tab.type === 'workspace-frontend' &&
            tab.frontendId &&
            tab.workspaceRef?.kind === 'local' &&
            tab.workspaceRef.path === activeWorkspaceRef.path ? (
              tab.frontendId === legacyApp.id ? (
                appSettings?.workspacePath === activeWorkspaceRef.path ? (
                  <CustomHome
                    key={tab.id + ':' + workspaceGeneration}
                    root={activeWorkspaceRef.path}
                    tabId={tab.id}
                    review={!appSettings.customSpace}
                    visible={activeTab?.id === tab.id}
                  />
                ) : (
                  activeTab?.id === tab.id && <p role="status">正在核对应用登记…</p>
                )
              ) : tab.frontendId === 'registered' ? (
                activeTab?.id === tab.id &&
                (site ? (
                  <ApplicationConfirmation
                    key={site.application.revision}
                    site={site}
                    tabId={tab.id}
                  />
                ) : (
                  <p role="alert">未找到本机登记，请返回应用重新检查。</p>
                ))
              ) : (
                <FrontendTab
                  key={tab.id + ':' + workspaceGeneration}
                  root={activeWorkspaceRef.path}
                  tabId={tab.id}
                  frontendId={tab.frontendId}
                  title={tab.title}
                  visible={activeTab?.id === tab.id}
                />
              )
            ) : null,
          )}
        {activeWorkspaceRef.kind === 'local' &&
          (activeTab?.type === 'frontend-hosting' ||
            (activeTab?.type === 'backend-hosting' &&
              activeTab.hostingTarget?.platform === 'local-service')) &&
          activeTab.workspaceRef?.kind === 'local' &&
          activeTab.workspaceRef.path === activeWorkspaceRef.path &&
          (activeTab.type === 'backend-hosting' ? (
            activeTab.hostingTarget?.platform === 'local-service' &&
            (activeTab.hostingTarget.id || activeTab.hostingTarget.add) ? (
              activeTab.hostingTarget.product && activeTab.hostingTarget.id ? (
                <CompanyProductPage
                  key={activeTab.id + ':' + workspaceGeneration}
                  root={activeWorkspaceRef.path}
                  id={activeTab.hostingTarget.id}
                />
              ) : (
                <LocalBackendPage
                  root={activeWorkspaceRef.path}
                  id={activeTab.hostingTarget.id}
                  key={workspaceGeneration + ':' + activeTab.hostingTarget.id}
                />
              )
            ) : (
              <LocalServicePage
                service={
                  activeTab.hostingTarget?.platform === 'local-service'
                    ? activeTab.hostingTarget.service
                    : undefined
                }
                key={activeTab.id + ':' + workspaceGeneration}
                root={activeWorkspaceRef.path}
              />
            )
          ) : (
            <FrontendLanding
              tabId={activeTab.id}
              key={activeTab.id + ':' + workspaceGeneration}
              root={activeWorkspaceRef.path}
            />
          ))}
        {activeWorkspaceRef.kind === 'local' &&
          activeTab?.type === 'backend-hosting' &&
          activeTab.hostingTarget?.platform !== 'local-service' &&
          activeTab.workspaceRef?.kind === 'local' &&
          activeTab.workspaceRef.path === activeWorkspaceRef.path &&
          (activeTab.hostingTarget?.platform === 'add' ? (
            <AddBackend root={activeWorkspaceRef.path} />
          ) : activeTab.hostingTarget?.platform === 'google-cloud-run' ? (
            <div className="studio-cloud">
              <main>
                <section>
                  <h2>{backendPlatforms['google-cloud-run'].label}</h2>
                  <p>二期规划 · 尚未接入</p>
                  <p>
                    计划支持账号关联、镜像版本部署和流量分配。当前无法连接、查询或操作 Google Cloud
                    Run。
                  </p>
                </section>
              </main>
            </div>
          ) : (
            <CloudPage
              target={activeTab.hostingTarget}
              key={
                activeTab.id + ':' + workspaceGeneration + JSON.stringify(activeTab.hostingTarget)
              }
              root={activeWorkspaceRef.path}
            />
          ))}
        {isBrowserTab && browserPreviewDataUrl && (
          <img
            className="browser-context-preview"
            src={browserPreviewDataUrl}
            alt=""
            draggable={false}
          />
        )}
        {isBrowserTab && showBrowserNewTab && activeTab?.workspaceRef && (
          <BrowserNewTabPage
            workspaceRef={activeTab.workspaceRef}
            onOpenUrl={onOpenBrowserUrl}
            onOpenAccount={onOpenBrowserAccount}
            onAddAccount={onAddBrowserAccount}
          />
        )}
        {isBrowserTab && browserNavigation && (
          <BrowserNavigationStatusPage
            navigation={browserNavigation}
            onRetry={onRetryBrowserNavigation}
            onCancel={onCancelBrowserNavigation}
          />
        )}
        {!isBrowserTab && activeTab && (
          <>
            {activeTab.type === 'settings' && activeTab.settingsSection === 'workspace' && (
              <main className="project-settings-page">
                <WorkspaceSettingsForm />
              </main>
            )}
            {activeTab.type === 'cloud-storage' &&
              activeWorkspaceRef.kind === 'local' &&
              activeTab.workspaceRef?.kind === 'local' &&
              activeTab.workspaceRef.path === activeWorkspaceRef.path && (
                <CloudStoragePage
                  key={activeTab.id + ':' + workspaceGeneration}
                  root={activeWorkspaceRef.path}
                  tab={activeTab}
                />
              )}
            {activeTab.type === 'app-development' &&
              matchesProjectView(activeWorkspaceRef, activeTab) && <ProductDetail />}
            {activeTab.type === 'promotion' &&
              activeTab.workspaceRef &&
              sameWorkspaceIdentity(activeTab.workspaceRef, activeWorkspaceRef) && (
                <PromotionInfoTab tabId={activeTab.id} stage={activeTab.promotionStage} />
              )}
            {activeTab.type === 'workspace-progress' &&
              activeTab.workspaceRef?.kind === 'remote' &&
              activeWorkspaceRef.kind === 'remote' &&
              workspaceRefKey(activeWorkspaceRef) === workspaceRefKey(activeTab.workspaceRef) && (
                <StudioHome
                  key={workspaceGeneration}
                  workspace={activeWorkspaceRef}
                  name={workspaceRefLabel(activeWorkspaceRef)}
                  electronics={false}
                  progress
                />
              )}
            {activeTab.type === 'workspace-progress' &&
              activeTab.workspaceRef?.kind === 'local' &&
              activeWorkspaceRef.kind === 'local' &&
              activeTab.workspaceRef.path === activeWorkspaceRef.path && (
                <main className="workspace-home project-progress-home">
                  <ProjectProgressView
                    key={activeTab.id}
                    workspacePath={activeTab.workspaceRef.path}
                  />
                </main>
              )}
            {activeTab.type === 'remote-file' && activeTab.remoteFile && (
              <RemoteFileViewer
                key={JSON.stringify([
                  activeTab.id,
                  activeTab.remoteFile.serverId,
                  activeTab.remoteFile.workspaceId,
                  activeTab.remoteFile.path,
                ])}
                tab={activeTab}
              />
            )}
            {activeTab.type === 'editor' && activeTab.manuscriptId && (
              <WritingSession key={activeTab.manuscriptRequest ?? activeTab.id} tab={activeTab} />
            )}
            {activeTab.type === 'editor' &&
              (activeTab.filePath && contentPresentation(activeTab)?.selected === 'source' ? (
                <SourceTextEditor
                  key={activeTab.filePath}
                  filePath={activeTab.filePath}
                  tabId={activeTab.id}
                />
              ) : (
                <MarkdownEditor
                  toolbarExtra={<WritingEntry tab={activeTab} />}
                  key={activeTab.filePath ?? activeTab.id}
                  filePath={activeTab.filePath}
                  tabId={activeTab.id}
                />
              ))}
            {activeTab.type === 'android' && <AndroidDisplay />}
            {activeTab.type === 'preview' && activeTab.filePath && (
              <WeChatPreview key={activeTab.filePath} filePath={activeTab.filePath} />
            )}
            {activeTab.localOpenError && activeTab.filePath && (
              <div className="folder-browser-empty local-file-recovery" role="alert">
                <strong>无法打开「{activeTab.title}」</strong>
                <p>{activeTab.localOpenError}</p>
                <RecoveredDraft path={activeTab.filePath} />
                <div className="folder-browser-actions">
                  <button
                    type="button"
                    onClick={() =>
                      void window.cclinkStudio.fs.revealLocalPath(
                        activeTab.filePath!.slice(0, activeTab.filePath!.lastIndexOf('/')) || '/',
                      )
                    }
                  >
                    在 Finder 中显示所在目录
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void openLocalFile(activeTab.filePath!, { retryTabId: activeTab.id })
                    }
                  >
                    重试
                  </button>
                  {/ACCESS_DENIED|EACCES|EPERM/.test(activeTab.localOpenError) && (
                    <button
                      type="button"
                      onClick={() => void window.cclinkStudio.fs.openFilePrivacySettings()}
                    >
                      打开系统设置
                    </button>
                  )}
                  <button type="button" onClick={() => void closeTabWithDraftPolicy(activeTab.id)}>
                    关闭标签
                  </button>
                </div>
              </div>
            )}
            {activeTab.type === 'file-preview' &&
              activeTab.filePath &&
              !activeTab.localOpenError && (
                <FilePreview
                  localPreviewReason={activeTab.localPreviewReason}
                  localExternal={activeTab.localExternal}
                  key={activeTab.filePath}
                  filePath={activeTab.filePath}
                  tabId={activeTab.id}
                  workspaceKey={workspaceRefKey(activeTab.workspaceRef ?? activeWorkspaceRef)}
                />
              )}
            {activeTab.type === 'file-preview' &&
              !activeTab.filePath &&
              activeTab.messageImage &&
              !activeTab.localOpenError && (
                <MessageImageTabView
                  key={activeTab.messageImage.imageKey}
                  messageImage={activeTab.messageImage}
                  title={activeTab.title}
                  tabId={activeTab.id}
                  workspaceKey={workspaceRefKey(activeTab.workspaceRef ?? activeWorkspaceRef)}
                />
              )}
            {activeTab.type === 'product-shape' && activeWorkspaceRef.kind === 'local' && (
              <ProductShapeView key={activeTab.id} />
            )}
            {activeTab.type === 'custom-capability' && activeWorkspaceRef.kind !== 'global' && (
              <CapabilityMain key={activeTab.id} tab={activeTab} />
            )}
            {activeTab.type === 'product-design' &&
              activeWorkspaceRef.kind !== 'global' &&
              matchesProjectView(activeWorkspaceRef, activeTab) &&
              activeTab.filePath && (
                <DesignView
                  key={activeTab.id + ':' + workspaceGeneration}
                  tab={activeTab}
                  project={activeWorkspaceRef}
                  dir={activeTab.filePath}
                />
              )}
            {activeTab.type === 'production-board' &&
              activeTab.workspaceRef?.kind === 'local' &&
              activeTab.filePath && (
                <BoardView
                  key={activeTab.id}
                  tab={activeTab}
                  root={activeTab.workspaceRef.path}
                  dir={activeTab.filePath}
                />
              )}
            {activeTab.type === 'project-document' && (
              <ProjectDocumentView key={activeTab.id} tab={activeTab} />
            )}
            {activeTab.type === 'part' && (
              <PartView
                key={activeTab.id}
                partDir={activeTab.filePath}
                tabId={activeTab.id}
                workspaceRef={activeTab.workspaceRef ?? activeWorkspaceRef}
              />
            )}
            {activeTab.type === 'model' &&
              activeTab.filePath &&
              (isProductShapeModel(activeTab.filePath) ? (
                <ProductShapeView key={activeTab.filePath} filePath={activeTab.filePath} />
              ) : parseCadScriptVersionPath(activeTab.filePath) ? (
                <CadScriptVersionView
                  key={activeTab.filePath}
                  versionRef={parseCadScriptVersionPath(activeTab.filePath)!}
                  filePath={activeTab.filePath}
                  tabId={activeTab.id}
                  workspaceRef={activeTab.workspaceRef ?? activeWorkspaceRef}
                />
              ) : (
                <FilePreviewSurface
                  key={activeTab.filePath}
                  filePath={activeTab.filePath}
                  tabId={activeTab.id}
                  workspaceKey={workspaceRefKey(activeTab.workspaceRef ?? activeWorkspaceRef)}
                  result={{ kind: 'model' }}
                  openExternal={() => void window.cclinkStudio.fs.openPath(activeTab.filePath!)}
                />
              ))}
            {conversationTarget?.kind === 'local-agent' && (
              <WorkbenchAgentConversation
                key={conversationTarget.conversationId}
                tabId={conversationTarget.tabId}
                conversationId={conversationTarget.conversationId}
              />
            )}
            {activeTab.type === 'remote-conversation' &&
              activeTab.remoteConversation &&
              activeTab.workspaceRef?.kind === 'remote' &&
              (activeTab.workspaceRef.transport === 'codexhost' ? (
                <CodexHostAgentPanel
                  workspaceRef={activeTab.workspaceRef}
                  variant="center"
                  pinnedSessionId={activeTab.remoteConversation.sessionId}
                  tabId={activeTab.id}
                />
              ) : (
                <RemoteAgentController
                  key={`${workspaceRefKey(activeTab.workspaceRef)}::${activeTab.remoteConversation.sessionId}`}
                  workspaceRef={activeTab.workspaceRef}
                  workspaceGeneration={workspaceGeneration}
                  variant="center"
                  sessionId={activeTab.remoteConversation.sessionId}
                />
              ))}
            {activeTab.type === 'hardware-gerber' && activeTab.hardwareGerber && (
              <GerberLayerPreview
                key={`${activeTab.hardwareGerber.packagePath}:${activeTab.hardwareGerber.entry ?? ''}`}
                hardwareGerber={activeTab.hardwareGerber}
              />
            )}
            {activeTab.type === 'terminal' && <TerminalTabContent tab={activeTab} />}
            {activeTab.type === 'terminal-record' && activeTab.terminalRecord && (
              <TerminalRecordView tab={activeTab} />
            )}
            {activeTab.type === 'data-source-query' && <DataSourceQueryTab tab={activeTab} />}
            {activeTab.type === 'folder-browser' && (
              <FolderBrowserTab key={activeTab.id} tab={activeTab} />
            )}
            {activeTab.type === 'scheduled-task' && (
              <ScheduledTaskTab key={activeTab.id} tab={activeTab} />
            )}
            {activeTab.type === 'web-resource' && activeTab.webResource && (
              <WebResourceDetailTab accountId={activeTab.webResource.accountId} />
            )}
            {activeTab.type === 'web-affair' && activeTab.webAffair?.affairId && (
              <WebAffairTab affairId={activeTab.webAffair.affairId} />
            )}
            {activeTab.type === 'web-affair' && activeTab.webAffair?.affairId === null && (
              <WebAffairDraftTab tab={activeTab} />
            )}
            {activeTab.type === 'article-publishing' && activeTab.articlePublishing && (
              <ArticlePublishingTab key={activeTab.id} tab={activeTab} />
            )}
            {activeTab.type === 'media-production' && activeTab.mediaProject && (
              <MediaProductionTab tab={activeTab} />
            )}
            {activeTab.type === 'company-workspace' && (
              <CompanyWorkbench key={`${activeTab.id}:${workspaceGeneration}`} tab={activeTab} />
            )}
            {activeTab.type === 'company-accounts' && (
              <CompanyAccountsWorkbench
                key={`${activeTab.id}:${activeTab.companyAccounts?.month}:${activeTab.companyAccounts?.projectId}`}
                initialMonth={activeTab.companyAccounts?.month}
                initialProjectId={activeTab.companyAccounts?.projectId ?? undefined}
              />
            )}
          </>
        )}
      </ErrorBoundary>
      {overlay}
    </div>
  )
}

const terminalOptions = {
  // PTY 已负责换行转换；保留 \r 语义才能正确渲染 scp 等原地刷新的进度行。
  convertEol: false,
  fontFamily: 'Menlo, Monaco, "SF Mono", "Cascadia Mono", "Roboto Mono", Consolas, monospace',
  fontSize: 13,
  lineHeight: 1.25,
  scrollback: 5000,
  theme: {
    background: '#1e1e1e',
    foreground: '#d4d4d4',
    cursor: '#d4d4d4',
    selectionBackground: '#264f78',
    black: '#000000',
    red: '#cd3131',
    green: '#0dbc79',
    yellow: '#e5e510',
    blue: '#2472c8',
    magenta: '#bc3fbc',
    cyan: '#11a8cd',
    white: '#e5e5e5',
    brightBlack: '#666666',
    brightRed: '#f14c4c',
    brightGreen: '#23d18b',
    brightYellow: '#f5f543',
    brightBlue: '#3b8eea',
    brightMagenta: '#d670d6',
    brightCyan: '#29b8db',
    brightWhite: '#e5e5e5',
  },
}

function TerminalRecordView({ tab }: { tab: Tab }): React.ReactElement {
  const record = tab.terminalRecord
  const [loaded, setLoaded] = useState<{ id: string; history: TerminalHistory }>()
  const history = loaded?.id === record?.sessionId ? loaded?.history : undefined
  const commands = history?.commandHistory ?? record?.commandHistory
  const container = useRef<HTMLDivElement>(null)
  const reason = useTerminalReason()
  useEffect(() => {
    if (!container.current || !record) return
    let disposed = false
    const screen = new XtermTerminal({ ...terminalOptions, disableStdin: true, cursorBlink: false })
    const fit = new FitAddon()
    screen.loadAddon(fit)
    screen.open(container.current)
    const resize = new ResizeObserver(() => fit.fit())
    resize.observe(container.current)
    fit.fit()
    void (async () => {
      const history = await loadTerminalHistory(record.sessionId).catch(() => null)
      if (disposed) return
      const source = recordHistory(record, history)
      setLoaded({ id: record.sessionId, history: source })
      if (!source.segments.some((s) => s.output))
        screen.write(history ? '暂无输出记录' : '历史加载失败')
      else
        await replayTerminalHistory(screen, source, {
          readOnly: true,
          cwd: record.runtime.cwd,
          cancelled: () => disposed,
        })
    })()
    return () => {
      disposed = true
      resize.disconnect()
      screen.dispose()
    }
  }, [record])
  if (!record) {
    return (
      <div className="conversation-shell local">
        <div className="terminal-placeholder">
          <div className="terminal-placeholder-title">Terminal 记录不存在</div>
        </div>
      </div>
    )
  }

  const openFreshTerminal = (): void => {
    void newTerminal(record.runtime).catch((error) =>
      useToastStore.getState().show(String(error), 'error'),
    )
  }

  return (
    <div className="conversation-shell local">
      <div className="terminal-record-view">
        <div className="terminal-record-header">
          <div>
            <div className="terminal-placeholder-title">终端历史 · 只读</div>
            <div className="terminal-placeholder-desc">
              {reason ??
                (history?.lastCwd || record.lastCwd
                  ? '继续时优先恢复上次目录，不会重跑历史命令。'
                  : '新终端从原始目录启动，不会重跑历史命令。')}
            </div>
          </div>
          <button
            type="button"
            disabled={!!reason}
            title={reason}
            onClick={() =>
              void resumeTerminal(record, { auto: false, recordTabId: tab.id }).catch((error) =>
                useToastStore.getState().show(String(error), 'error'),
              )
            }
          >
            {record.runtime.transport === 'codexhost' ? '另开终端' : '继续此终端'}
          </button>
          <button type="button" disabled={!!reason} title={reason} onClick={openFreshTerminal}>
            新建空白终端
          </button>
        </div>
        <div className="terminal-placeholder-grid">
          <TerminalMeta label="工作空间" value={workspaceRefLabel(record.runtime.workspaceRef)} />
          <TerminalMeta label="来源" value={workspaceRefSourceLabel(record.runtime.workspaceRef)} />
          <TerminalMeta label="状态" value={record.detached ? '已关闭只读视图' : record.status} />
          {record.errorMessage && <TerminalMeta label="失败原因" value={record.errorMessage} />}
          <TerminalMeta
            label="cwd"
            value={history?.lastCwd ?? record.lastCwd ?? record.runtime.cwd ?? '未设置'}
          />
          <TerminalMeta label="进程" value={record.processId ? String(record.processId) : '无'} />
          <TerminalMeta
            label="退出"
            value={
              typeof record.exitCode === 'number'
                ? `code ${record.exitCode}`
                : record.signal
                  ? `signal ${record.signal}`
                  : '无'
            }
          />
        </div>
        <div className="terminal-record-output" ref={container} aria-label="终端历史输出" />
        <div className="terminal-record-section">
          <div className="terminal-output-header">
            <span>命令记录</span>
          </div>
          {commands?.length ? (
            <div className="terminal-record-command-list">
              {commands.map((item) => (
                <code key={item.id}>{item.command}</code>
              ))}
            </div>
          ) : (
            <div className="terminal-output-empty">暂无命令记录</div>
          )}
        </div>
      </div>
    </div>
  )
}

function TerminalTabContent({ tab }: { tab: Tab }): React.ReactElement {
  if (tab.terminal && isInteractiveTerminalRuntime(tab.terminal.runtime)) {
    return <PtyTerminal tab={tab} />
  }
  return <TerminalCommandPanel tab={tab} />
}

export interface TerminalBufferCellLike {
  getChars(): string
  getWidth(): number
}

export interface TerminalBufferLineLike {
  readonly length: number
  getCell(x: number, cell?: TerminalBufferCellLike): TerminalBufferCellLike | undefined
}

export interface TerminalBufferLike {
  readonly length: number
  getLine(y: number): TerminalBufferLineLike | undefined
  getNullCell?(): TerminalBufferCellLike
}

export interface TerminalFindMatch {
  row: number
  column: number
  length: number
}

/** 按终端单元格宽度（CJK/全角占 2 列 + 宽度 0 占位格）计算单行全部匹配的精确列偏移与列跨度。 */
export function collectTerminalLineMatches(
  line: TerminalBufferLineLike,
  row: number,
  query: string,
  scratchCell?: TerminalBufferCellLike,
): TerminalFindMatch[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []

  const startCols: number[] = []
  const endCols: number[] = []
  let lowerText = ''
  let trimmedLength = 0

  for (let col = 0; col < line.length; col += 1) {
    const cell = line.getCell(col, scratchCell)
    if (!cell) break
    const width = cell.getWidth()
    if (width === 0) continue
    const rawChars = cell.getChars()
    const isBlank = rawChars === ''
    const piece = (isBlank ? ' ' : rawChars).toLowerCase()
    const span = width > 0 ? width : 1
    for (let i = 0; i < piece.length; i += 1) {
      startCols.push(col)
      endCols.push(col + span)
    }
    lowerText += piece
    if (!isBlank) trimmedLength = lowerText.length
  }

  if (trimmedLength < needle.length) return []
  const searchable = lowerText.slice(0, trimmedLength)
  const matches: TerminalFindMatch[] = []
  let fromIndex = 0
  while (fromIndex <= searchable.length - needle.length) {
    const hit = searchable.indexOf(needle, fromIndex)
    if (hit < 0) break
    const column = startCols[hit]
    const endColumn = endCols[hit + needle.length - 1]
    matches.push({ row, column, length: endColumn - column })
    fromIndex = hit + needle.length
  }
  return matches
}

export function collectTerminalBufferMatches(
  buffer: TerminalBufferLike,
  query: string,
): TerminalFindMatch[] {
  const needle = query.trim()
  if (!needle) return []
  const scratchCell = buffer.getNullCell?.()
  const matches: TerminalFindMatch[] = []
  for (let row = 0; row < buffer.length; row += 1) {
    const line = buffer.getLine(row)
    if (!line) continue
    matches.push(...collectTerminalLineMatches(line, row, needle, scratchCell))
  }
  return matches
}

/** 在全部匹配项中循环定位当前、下一个或上一个（支持同一行多处匹配与首尾回绕）。 */
export function resolveTerminalFindMatch(
  matches: readonly TerminalFindMatch[],
  current: { row: number; column: number } | null,
  mode: 'current' | 'next' | 'prev',
): { match: TerminalFindMatch; index: number } | null {
  if (matches.length === 0) return null
  if (!current) {
    const index = mode === 'prev' ? matches.length - 1 : 0
    return { match: matches[index], index }
  }
  if (mode === 'prev') {
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      const candidate = matches[i]
      if (
        candidate.row < current.row ||
        (candidate.row === current.row && candidate.column < current.column)
      ) {
        return { match: candidate, index: i }
      }
    }
    const last = matches.length - 1
    return { match: matches[last], index: last }
  }
  for (let i = 0; i < matches.length; i += 1) {
    const candidate = matches[i]
    const passes =
      mode === 'current'
        ? candidate.row > current.row ||
          (candidate.row === current.row && candidate.column >= current.column)
        : candidate.row > current.row ||
          (candidate.row === current.row && candidate.column > current.column)
    if (passes) return { match: candidate, index: i }
  }
  return { match: matches[0], index: 0 }
}

function PtyTerminal({ tab }: { tab: Tab }): React.ReactElement {
  const findKey = useCommandShortcutLabel('workbench.find')
  const containerRef = useRef<HTMLDivElement | null>(null)
  const xtermRef = useRef<XtermTerminal | null>(null)
  const fitAddonRef = useRef<FitAddon | null>(null)
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const activeFindMatchRef = useRef<{ row: number; column: number } | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findCounts, setFindCounts] = useState<{ current: number; total: number }>({
    current: 0,
    total: 0,
  })
  const [restartPending, setRestartPending] = useState(false)
  const restartPendingRef = useRef(false)
  const executeCommand = useCommandStore((state) => state.executeCommand)
  const showToast = useToastStore((state) => state.show)
  const terminal = tab.terminal
  const codexHost = terminal?.runtime.transport === 'codexhost'
  const access = useTerminalStore((state) => terminalAccess(terminal, state))
  // CodexHost：startPty 核对完原终端之前不放行输入；失败不代表远端进程已结束。
  const [attach, setAttach] = useState<'pending' | 'ready' | { error: string }>('pending')
  const [attachAttempt, setAttachAttempt] = useState(0)
  const verifyError = typeof attach === 'object' ? attach.error : undefined
  const terminalFinal = terminal
    ? isTerminalFinalStatus(terminal.status) || isTerminalAccessEnded(access)
    : false
  const inputEnabled =
    !terminalFinal && (!codexHost || (access === 'writable' && attach === 'ready'))
  const active = useTabStore((s) => s.activeTabId === tab.id)
  const committing = useWorkspaceStore((s) => s.committing)
  const reason = useTerminalReason()
  useEffect(() => {
    const record = tab.terminalRecord
    if (
      !active ||
      committing ||
      !record?.endedByApp ||
      !terminalFinal ||
      record.sessionId !== terminal?.sessionId
    )
      return
    void resumeTerminal(record, { auto: true, tabId: tab.id }).catch((error) =>
      showToast(String(error), 'error'),
    )
  }, [
    active,
    committing,
    tab.id,
    tab.terminalRecord,
    terminal?.sessionId,
    terminalFinal,
    showToast,
  ])

  const terminalEndedRef = useRef(terminalFinal)
  terminalEndedRef.current = terminalFinal

  useEffect(() => {
    // 终端在其他项目打开期间结束时，Tab 没收到状态更新；回来后补上。
    if (terminal && isTerminalAccessEnded(access) && terminal.status !== access)
      useTabStore.getState().updateTabTerminal(tab.id, { ...terminal, status: access })
  }, [access, tab.id, terminal])

  useEffect(() => {
    const xterm = xtermRef.current
    if (!xterm || (!codexHost && !terminalFinal)) return
    xterm.options.disableStdin = !inputEnabled
    xterm.options.cursorBlink = inputEnabled
    // 只读或断线期间的尺寸变化没有发给 Host，恢复可写后补一次当前尺寸。
    if (codexHost && inputEnabled && terminal?.sessionId)
      void window.cclinkStudio.terminal.resizePty({
        terminalSessionId: terminal.sessionId,
        size: { columns: xterm.cols, rows: xterm.rows },
      })
  }, [codexHost, inputEnabled, terminalFinal, terminal?.sessionId])

  useEffect(() => {
    if (!terminal?.sessionId || !terminal.runtime || !containerRef.current) return
    let disposed = false
    let started = false
    let attachFailed = false
    let queuedInput = ''
    let preparing = true
    let cleared = false
    const pendingEvents: TerminalExecutionEvent[] = []
    let dataDisposable: { dispose(): void } | undefined
    const updateTerminal = (patch: Partial<NonNullable<Tab['terminal']>>) => {
      const current = useTabStore.getState().tabs.find((t) => t.id === tab.id)?.terminal
      if (current && current.sessionId === terminal.sessionId)
        useTabStore.getState().updateTabTerminal(tab.id, { ...current, ...patch })
    }
    setAttach('pending')
    // 已有会话重新核对失败时不能当成启动失败，否则关闭 Tab 会漏掉仍在运行的远端进程。
    const established =
      codexHost &&
      (terminal.status !== 'idle' ||
        terminal.processId !== undefined ||
        terminalAccess(terminal) !== undefined)
    // 直接读 store，控制状态变化后不必等 React 重新渲染。
    const canSend = (): boolean =>
      !preparing &&
      !terminalEndedRef.current &&
      (!codexHost || (started && terminalAccess(terminal) === 'writable'))

    const xterm = new XtermTerminal({
      cursorBlink: !codexHost && !terminalEndedRef.current,
      disableStdin: codexHost || terminalEndedRef.current,
      ...terminalOptions,
    })
    const fitAddon = new FitAddon()
    xterm.loadAddon(fitAddon)
    xterm.open(containerRef.current)
    xtermRef.current = xterm
    fitAddonRef.current = fitAddon

    const store = useTerminalStore.getState()
    if (tab.terminalRecord) store.restoreOutput(terminal.sessionId, tab.terminalRecord)
    const outputLines = useTerminalStore.getState().outputBySessionId[terminal.sessionId]
    const replayOutput = (outputLines ?? EMPTY_TERMINAL_OUTPUT_LINES)
      .map((line) =>
        line.kind === 'system' || line.kind === 'error'
          ? line.text.replace(/\r?\n/g, '\r\n')
          : line.text,
      )
      .join('')
    const writeInput = (data: string): void => {
      void window.cclinkStudio.terminal
        .writePty({
          terminalSessionId: terminal.sessionId!,
          data,
        })
        .then((result) => {
          if (!result.success && !disposed) {
            xterm.write(`\r\n[Terminal 输入失败：${result.error || '执行后端不可用'}]\r\n`)
          }
        })
    }
    const snapshots = createTerminalSnapshotReplay(xterm)
    const forwardInput = (data: string) => {
      if (!canSend() || snapshots.replaying()) return
      if (!started) {
        queuedInput = `${queuedInput}${data}`.slice(-8_192)
        return
      }
      writeInput(data)
    }

    const unregisterContextSurface = registerTerminalContextSurface(terminal.sessionId, {
      getSelectionText: () => xterm.getSelection(),
      copy: () => copyTextToClipboard(xterm.getSelection()),
      paste: async () => {
        if (!canSend())
          throw new Error(terminalInputBlockReason(terminal) ?? '正在核对远端终端，暂时不能输入')
        return pasteClipboardToTerminal(terminal.sessionId!)
      },
      clear: () => {
        cleared = true
        if (terminal.resumedFromSessionId) updateTerminal({ resumedFromSessionId: undefined })
        for (let i = pendingEvents.length - 1; i >= 0; i--)
          if (pendingEvents[i].kind === 'output') pendingEvents.splice(i, 1)
        xterm.clear()
        if (preparing) xterm.write('\x1bc')
        useTerminalStore.getState().clearOutput(terminal.sessionId!)
      },
      focus: () => xterm.focus(),
      moveFind: (direction) => {
        const query = findInputRef.current?.value
        if (query) runTerminalFind(query, direction === 1 ? 'next' : 'prev')
      },
      openFind: () => {
        setFindOpen(true)
        requestAnimationFrame(() => {
          findInputRef.current?.focus()
          findInputRef.current?.select()
        })
      },
      closeFind: () => {
        setFindOpen(false)
        requestAnimationFrame(() => xterm.focus())
      },
    })

    const resizeToContainer = (): void => {
      try {
        fitAddon.fit()
        if (canSend()) {
          void window.cclinkStudio.terminal.resizePty({
            terminalSessionId: terminal.sessionId!,
            size: { columns: xterm.cols, rows: xterm.rows },
          })
        }
      } catch {
        // xterm 尚未完成布局时 fit 可能失败；下一次 ResizeObserver 会重试。
      }
    }

    xterm.attachCustomKeyEventHandler((event) => {
      const sequence = resolveTerminalAltArrowSequence(event, xterm.modes.applicationCursorKeysMode)
      if (!sequence) return true
      event.preventDefault()
      event.stopPropagation()
      if (event.type === 'keydown' && canSend()) {
        void window.cclinkStudio.terminal.writePty({
          terminalSessionId: terminal.sessionId!,
          data: sequence,
        })
      }
      return false
    })

    const resizeDisposable = xterm.onResize((size) => {
      if (!canSend()) return
      void window.cclinkStudio.terminal.resizePty({
        terminalSessionId: terminal.sessionId!,
        size: { columns: size.cols, rows: size.rows },
      })
    })

    const renderEvent = (event: TerminalExecutionEvent) => {
      if (event.kind === 'output') {
        if (event.reset) snapshots.replace(event.data)
        else xterm.write(event.data)
      } else if (event.kind === 'control') {
        // Host 重新给出控制回执，说明原终端已接回。
        if (attachFailed && event.control !== 'reconnecting') {
          attachFailed = false
          started = true
          setAttach('ready')
        }
      } else if (event.kind === 'error') {
        terminalEndedRef.current = true
        started = false
        queuedInput = ''
        xterm.options.disableStdin = true
        xterm.options.cursorBlink = false
        xterm.write(`\r\n${event.message}\r\n`)
      } else if (event.kind === 'exit') {
        terminalEndedRef.current = true
        started = false
        queuedInput = ''
        xterm.options.disableStdin = true
        xterm.options.cursorBlink = false
        xterm.write(
          `\r\n[进程已退出${typeof event.exitCode === 'number' ? `，退出码 ${event.exitCode}` : ''}${event.signal ? `，信号 ${event.signal}` : ''}]\r\n`,
        )
      }
    }
    const offExecutionEvent = window.cclinkStudio.terminal.onExecutionEvent((event) => {
      if (event.sessionId !== terminal.sessionId || event.kind === 'shell') return
      if (preparing) pendingEvents.push(event)
      else renderEvent(event)
    })

    const resizeObserver = new ResizeObserver(resizeToContainer)
    resizeObserver.observe(containerRef.current)
    requestAnimationFrame(async () => {
      if (disposed) return
      resizeToContainer()
      if (!tab.terminalRecord && !outputLines && terminal.status !== 'idle') {
        try {
          const record = await readMountedTerminal(terminal)
          if (disposed) return
          const state = useTabStore.getState()
          const current = state.tabs.find((t) => t.id === tab.id)
          if (
            !current?.terminal ||
            current.terminal.sessionId !== terminal.sessionId ||
            current.terminalRecord
          )
            return
          // Never revive a terminal that exited while readSession was in flight.
          if (
            isTerminalFinalStatus(current.terminal.status) &&
            !isTerminalFinalStatus(record.status)
          ) {
            for (const event of pendingEvents) renderEvent(event)
          } else state.reconcileTerminalSession(record)
          return
        } catch (error) {
          if (disposed) return
          if (!terminalEndedRef.current) updateTerminal({ status: 'error' })
          xterm.write('[终端恢复失败：' + String(error) + ']\r\n')
          return
        }
      }
      const start = () =>
        window.cclinkStudio.terminal
          .startPty({
            tabId: tab.id,
            resumedFromSessionId: terminal.resumedFromSessionId,
            terminalSessionId: terminal.sessionId!,
            runtime: terminal.runtime,
            size: { columns: xterm.cols, rows: xterm.rows },
          })
          .catch(
            (error): TerminalPtyStartResult => ({
              success: false,
              error: error instanceof Error ? error.message : String(error),
            }),
          )
      let receipt: Promise<TerminalPtyStartResult> | undefined
      if (terminal.resumedFromSessionId && !cleared) {
        try {
          const history = await loadTerminalHistory(terminal.resumedFromSessionId)
          if (!disposed && !cleared) {
            if (history.segments.length)
              await replayTerminalHistory(xterm, history, {
                cwd: terminal.runtime.cwd,
                launch: terminalEndedRef.current
                  ? undefined
                  : async () => {
                      if (terminalEndedRef.current) return { success: false }
                      updateTerminal({ status: 'starting' })
                      receipt = start()
                      return receipt
                    },
                cancelled: () => disposed || cleared,
              })
            else xterm.write('[历史已淘汰]\r\n')
          }
        } catch {
          if (!disposed && !cleared) xterm.write('[历史加载失败]\r\n')
        }
      }
      if (disposed) return
      dataDisposable = subscribeTerminalInputAfterReplay(
        xterm,
        cleared ? '' : replayOutput,
        forwardInput,
      )
      preparing = false
      for (const event of pendingEvents) renderEvent(event)
      pendingEvents.length = 0
      if (terminalEndedRef.current) return
      if (!established && !receipt) updateTerminal({ status: 'starting' })
      void (receipt ?? start()).then((result) => {
        if (disposed) return
        // 退出事件可能先于启动回执到达，不能再改回运行中。
        if (terminalEndedRef.current) return
        if (!result.success) {
          queuedInput = ''
          if (established) {
            attachFailed = true
            setAttach({ error: result.error || '执行后端不可用' })
            return
          }
          updateTerminal({ status: 'error' })
          xterm.write(`\r\n[Terminal 启动失败：${result.error || '执行后端不可用'}]\r\n`)
          return
        }
        updateTerminal({
          status: 'running',
          processId: result.processId ?? terminal.processId,
        })
        started = true
        setAttach('ready')
        if (queuedInput) {
          const pendingInput = queuedInput
          queuedInput = ''
          writeInput(pendingInput)
        }
        const activeElement = document.activeElement
        const focusInComposer =
          activeElement instanceof Element &&
          Boolean(activeElement.closest('[data-agent-landmark="composer"]'))
        if (useTabStore.getState().activeTabId === tab.id && !focusInComposer) xterm.focus()
      })
    })

    return () => {
      disposed = true
      resizeObserver.disconnect()
      unregisterContextSurface()
      offExecutionEvent()
      dataDisposable?.dispose()
      resizeDisposable.dispose()
      xterm.dispose()
      xtermRef.current = null
      fitAddonRef.current = null
    }
  }, [terminal?.sessionId, terminal?.runtime, tab.terminalRecord?.sessionId, attachAttempt])

  const runTerminalFind = (rawQuery: string, mode: 'current' | 'next' | 'prev'): void => {
    const xterm = xtermRef.current
    const query = rawQuery.trim()
    if (!xterm || !query) {
      activeFindMatchRef.current = null
      setFindCounts({ current: 0, total: 0 })
      xterm?.clearSelection()
      return
    }
    const matches = collectTerminalBufferMatches(xterm.buffer.active, query)
    const resolved = resolveTerminalFindMatch(matches, activeFindMatchRef.current, mode)
    if (!resolved) {
      activeFindMatchRef.current = null
      setFindCounts({ current: 0, total: 0 })
      xterm.clearSelection()
      return
    }
    activeFindMatchRef.current = {
      row: resolved.match.row,
      column: resolved.match.column,
    }
    setFindCounts({ current: resolved.index + 1, total: matches.length })
    xterm.select(resolved.match.column, resolved.match.row, resolved.match.length)
    xterm.scrollToLine(resolved.match.row)
  }

  const openFindBar = (): void => {
    setFindOpen(true)
    if (findQuery.trim()) runTerminalFind(findQuery, 'current')
    requestAnimationFrame(() => {
      findInputRef.current?.focus()
      findInputRef.current?.select()
    })
  }

  const closeFindBar = (): void => {
    setFindOpen(false)
    requestAnimationFrame(() => xtermRef.current?.focus())
  }

  const showTerminalContextMenu = (x: number, y: number, focusReturn: HTMLElement): void => {
    if (!terminal?.sessionId) return
    useContextMenuStore.getState().show({
      target: terminalContextTarget(tab),
      x,
      y,
      focusReturn,
    })
  }

  const restartTerminal = async (): Promise<void> => {
    if (!terminal?.sessionId || restartPendingRef.current) return
    restartPendingRef.current = true
    setRestartPending(true)
    try {
      const result = await executeCommand('terminal.restart', {
        source: 'toolbar',
        target: terminalContextTarget(tab),
      })
      if (!result.ok) showToast(result.message ?? 'Terminal 重新启动失败', 'error')
    } finally {
      restartPendingRef.current = false
      setRestartPending(false)
    }
  }

  const cwdLabel =
    terminal?.runtime.cwd ??
    (terminal?.runtime.location === 'remote' ? '远程 Terminal' : '本地 Terminal')
  const codexHostRef =
    codexHost && terminal?.runtime.workspaceRef.kind === 'remote'
      ? terminal.runtime.workspaceRef
      : undefined
  // CodexHost 结束后另开新 Tab，原 Tab 保留输出。
  const restartLabel = codexHost ? '另开终端' : '继续'

  return (
    <div
      className="terminal-pty-shell"
      tabIndex={0}
      onContextMenu={(event) => {
        if (isNativeEditableInputTarget(event.target)) return
        event.preventDefault()
        showTerminalContextMenu(event.clientX, event.clientY, event.currentTarget)
      }}
      onKeyDown={(event) => {
        if (isNativeEditableInputTarget(event.target)) return
        if (!isContextMenuKeyboardEvent(event.nativeEvent) || !terminal?.sessionId) return
        event.preventDefault()
        useContextMenuStore
          .getState()
          .show(buildKeyboardContextMenuInput(terminalContextTarget(tab), event.currentTarget))
      }}
    >
      <PageBar
        className="terminal-page-bar"
        title={findOpen ? undefined : cwdLabel}
        right={
          <>
            {codexHostRef && <CodexHostTerminalPermission />}
            {codexHost && verifyError && !terminalFinal && (
              <button
                type="button"
                className="page-bar-button bordered terminal-restart-button"
                onClick={() => setAttachAttempt((attempt) => attempt + 1)}
                title={`未能核对远端终端：${verifyError}`}
              >
                重新核对
              </button>
            )}
            <button
              type="button"
              className={`page-bar-button${findOpen ? ' active' : ''}`}
              aria-pressed={findOpen}
              onClick={() => {
                if (findOpen) closeFindBar()
                else openFindBar()
              }}
              title={findKey ? `查找（${findKey}）` : '查找'}
              aria-label="查找"
            >
              <IconSearch size={14} />
            </button>
            {terminalFinal && (
              <>
                {!codexHost && (
                  <span
                    className={`page-bar-status${terminal?.status === 'error' ? ' error' : ''}`}
                    title="旧会话不会再次启动"
                  >
                    {terminal?.status === 'error' ? '启动失败' : '已结束'}
                  </span>
                )}
                <button
                  type="button"
                  className="page-bar-button bordered terminal-restart-button"
                  disabled={restartPending || !!reason}
                  onClick={() => void restartTerminal()}
                  title={reason ?? restartLabel}
                  aria-label={restartLabel}
                >
                  {restartPending ? '启动中…' : restartLabel}
                </button>
              </>
            )}
          </>
        }
      >
        {findOpen ? (
          <div className="page-bar-find" role="search">
            <input
              ref={findInputRef}
              value={findQuery}
              onChange={(event) => {
                const nextValue = event.target.value
                setFindQuery(nextValue)
                runTerminalFind(nextValue, 'current')
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  runTerminalFind(findQuery, event.shiftKey ? 'prev' : 'next')
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  closeFindBar()
                }
              }}
              aria-label="查找终端输出"
              placeholder="查找终端输出…"
            />
            <span className="page-bar-find-count">
              {findQuery.trim() ? `${findCounts.current}/${findCounts.total}` : '0/0'}
            </span>
            <button
              type="button"
              className="page-bar-button"
              disabled={!findQuery.trim()}
              onClick={() => runTerminalFind(findQuery, 'prev')}
              title="上一个匹配项（Shift+Enter）"
              aria-label="上一个匹配项"
            >
              ↑
            </button>
            <button
              type="button"
              className="page-bar-button"
              disabled={!findQuery.trim()}
              onClick={() => runTerminalFind(findQuery, 'next')}
              title="下一个匹配项（Enter）"
              aria-label="下一个匹配项"
            >
              ↓
            </button>
            <button
              type="button"
              className="page-bar-button"
              onClick={closeFindBar}
              title="关闭查找（Esc）"
              aria-label="关闭查找"
            >
              <IconClose size={12} />
            </button>
          </div>
        ) : codexHostRef ? (
          <CodexHostTerminalInfo
            workspaceRef={codexHostRef}
            path={cwdLabel}
            access={access}
            verifyError={terminalFinal ? undefined : verifyError}
          />
        ) : (
          <span className="page-bar-text">{cwdLabel}</span>
        )}
      </PageBar>
      <div
        ref={containerRef}
        className="terminal-pty-surface"
        data-terminal-session-id={terminal?.sessionId}
      />
    </div>
  )
}

function TerminalCommandPanel({ tab }: { tab: Tab }): React.ReactElement {
  const terminal = tab.terminal
  const runtime = terminal?.runtime
  const workspace = runtime?.workspaceRef
  const [command, setCommand] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitResult, setSubmitResult] = useState<TerminalSubmitCommandResult | null>(null)
  const [retriedAfterRegister, setRetriedAfterRegister] = useState(false)
  const outputBySessionId = useTerminalStore((state) => state.outputBySessionId)
  const outputLines = terminal?.sessionId
    ? (outputBySessionId[terminal.sessionId] ?? EMPTY_TERMINAL_OUTPUT_LINES)
    : EMPTY_TERMINAL_OUTPUT_LINES
  const appendOutputLine = useTerminalStore((state) => state.appendOutputLine)
  const clearOutput = useTerminalStore((state) => state.clearOutput)

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (submitting) return
    const normalizedCommand = command.trim()
    if (!terminal?.sessionId || !normalizedCommand) return

    setSubmitting(true)
    setSubmitResult(null)
    setRetriedAfterRegister(false)
    appendOutputLine({
      sessionId: terminal.sessionId,
      kind: 'command',
      text: `$ ${normalizedCommand}\n`,
      timestamp: Date.now(),
    })
    try {
      const output = await submitTerminalCommand(terminal, normalizedCommand)
      setSubmitResult(output.result)
      setRetriedAfterRegister(output.retriedAfterRegister)
      if (output.result.success) setCommand('')
    } catch (error) {
      setSubmitResult({
        success: false,
        status: 'rejected',
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="conversation-shell local">
      <div className="terminal-placeholder">
        <div className="terminal-placeholder-title">Terminal 受控命令入口</div>
        <div className="terminal-placeholder-desc">
          当前命令会进入权限、确认和审计链路；本地项目会启动本机 shell。
        </div>
        <div className="terminal-placeholder-grid">
          <TerminalMeta
            label="工作空间"
            value={workspace ? workspaceRefLabel(workspace) : '未知'}
          />
          <TerminalMeta
            label="来源"
            value={workspace ? workspaceRefSourceLabel(workspace) : '未知'}
          />
          <TerminalMeta label="运行位置" value="本地" />
          <TerminalMeta label="传输" value={runtime?.transport ?? '未知'} />
          <TerminalMeta label="后端" value={runtime?.backend ?? '未知'} />
          <TerminalMeta label="cwd" value={runtime?.cwd ?? '未设置'} />
          <TerminalMeta label="权限模式" value={terminal?.permissionPolicy.mode ?? '未知'} />
          <TerminalMeta label="关闭策略" value={terminal?.closePolicy ?? '未知'} />
        </div>
        <form className="terminal-command-form" onSubmit={handleSubmit}>
          <label className="terminal-command-label" htmlFor={`terminal-command-${tab.id}`}>
            命令
          </label>
          <div className="terminal-command-row">
            <input
              id={`terminal-command-${tab.id}`}
              className="terminal-command-input"
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              placeholder="例如：ls"
              spellCheck={false}
            />
            <button type="submit" disabled={submitting || !command.trim() || !terminal?.sessionId}>
              {submitting ? '等待确认' : '提交'}
            </button>
          </div>
        </form>
        {submitResult && (
          <TerminalSubmitResultNotice
            result={submitResult}
            retriedAfterRegister={retriedAfterRegister}
          />
        )}
        <div className="terminal-output-panel">
          <div className="terminal-output-header">
            <span>输出</span>
            <button
              type="button"
              onClick={() => terminal?.sessionId && clearOutput(terminal.sessionId)}
              disabled={!terminal?.sessionId || outputLines.length === 0}
            >
              清空
            </button>
          </div>
          <pre className="terminal-output">
            {outputLines.length === 0 ? (
              <span className="terminal-output-empty">暂无输出</span>
            ) : (
              outputLines.map((line) => (
                <span key={line.id} className={`terminal-output-line ${line.kind}`}>
                  {line.text}
                </span>
              ))
            )}
          </pre>
        </div>
      </div>
    </div>
  )
}

function TerminalSubmitResultNotice({
  result,
  retriedAfterRegister,
}: {
  result: TerminalSubmitCommandResult
  retriedAfterRegister: boolean
}): React.ReactElement {
  const title = result.success ? '命令已进入审计链路' : '命令未提交'
  const message = result.success ? result.message : result.error
  const detail = result.success
    ? `风险：${result.risk} · 执行：${result.execution}`
    : result.risk
      ? `风险：${result.risk} · 状态：${result.status}`
      : `状态：${result.status}`

  return (
    <div className={`terminal-submit-result ${result.success ? 'success' : 'error'}`}>
      <strong>{title}</strong>
      <span>{message}</span>
      <code>{detail}</code>
      {retriedAfterRegister && <span>已重新登记 Terminal session 后重试。</span>}
    </div>
  )
}

function TerminalMeta({ label, value }: { label: string; value: string }): React.ReactElement {
  return (
    <div className="terminal-placeholder-meta">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function RecoveredDraft({ path }: { path: string }) {
  const file = useEditorStore((state) => state.files[path])
  if (!file?.dirty) return null
  return (
    <label>
      未保存的草稿已保留，可选中复制
      <textarea readOnly rows={8} value={file.currentContent} />
    </label>
  )
}
