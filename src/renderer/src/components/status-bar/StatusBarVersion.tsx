import type { HTMLAttributes } from 'react'
import { APP_EDITION_LABEL, APP_EDITION_NAME, APP_VERSION } from '../../app-metadata'
import { openDefaultBrowserTab } from '../../features/web-resources/open-default-browser-tab'
import { useAppPageStore } from '../../stores/app-page-store'
import { currentTabWorkspace } from '../../stores/tab-store'
import { useToastStore } from '../common/Toast'

const REPOSITORY_URL = 'https://github.com/AwsomeName/cclink-studio'

async function openRepository(): Promise<void> {
  try {
    const workspace = currentTabWorkspace()
    useAppPageStore.getState().showWorkbench()
    const result = await openDefaultBrowserTab(workspace, {
      initialUrl: REPOSITORY_URL,
      title: 'CCLink Studio · GitHub',
    })
    // 没有标签也没有错误，表示用户主动取消了账号选择。
    if (!result.tabId && result.error) throw new Error(result.error)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    useToastStore.getState().show(`未能打开 GitHub 仓库：${reason}`, 'error')
  }
}

export function StatusBarVersion({
  contextProps,
}: {
  contextProps: HTMLAttributes<HTMLElement>
}): React.ReactElement {
  return (
    <button
      type="button"
      className="status-bar-item status-bar-edition"
      data-overflow={`${APP_EDITION_LABEL} GitHub ↗`}
      title={`${APP_EDITION_LABEL}\n点击打开 GitHub 仓库 · 右键复制版本信息`}
      aria-label={`${APP_EDITION_LABEL}，打开 GitHub 仓库`}
      onClick={() => void openRepository()}
      {...contextProps}
    >
      <span className="status-bar-text">
        <span className="status-bar-edition-name">{APP_EDITION_NAME} </span>v{APP_VERSION}
      </span>
    </button>
  )
}
