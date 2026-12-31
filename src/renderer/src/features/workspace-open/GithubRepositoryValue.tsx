import { useToastStore } from '../../components/common/Toast'
import { currentTabWorkspace } from '../../stores/tab-store'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'

/** 项目设置（本地）与项目配置（远程）共用的 GitHub 地址；点击后在 Studio 浏览器打开。 */
export function GithubRepositoryValue({
  repository,
  loading,
}: {
  repository: string | null | undefined
  loading: boolean
}): React.ReactElement {
  if (!repository)
    return (
      <span className="muted">
        {repository === null
          ? '未关联 GitHub 仓库'
          : loading
            ? '正在读取…'
            : '未读取到 GitHub 地址'}
      </span>
    )
  const url = 'https://github.com/' + repository
  const open = async () => {
    try {
      const result = await openDefaultBrowserTab(currentTabWorkspace(), {
        initialUrl: url,
        title: repository + ' · GitHub',
      })
      if (result.error) throw Error(result.error)
    } catch (e) {
      useToastStore.getState().show('无法打开 GitHub 地址：' + String(e), 'error')
    }
  }
  return (
    <button type="button" className="project-sync-link" onClick={() => void open()}>
      {url}
    </button>
  )
}
