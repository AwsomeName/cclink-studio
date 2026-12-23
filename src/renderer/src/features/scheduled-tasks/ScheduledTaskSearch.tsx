import { useWebSearchStatus } from '../../components/settings/use-web-search-usage'
import {
  scheduledSearchSummary,
  searchReasons,
  type ScheduledSearchReport,
} from '@shared/scheduled-task/scheduled-search'
import { SEARCH_NAMES, type SearchProviderId } from '@shared/web-search/web-search-types'
import { useAppPageStore } from '../../stores/app-page-store'
import { useTabStore } from '../../stores/tab-store'

function openSearchSettings() {
  useAppPageStore.getState().openSettings('connections:web-search')
}

export function ScheduledTaskSearch({
  tabId,
  checked,
  shared,
  onChange,
}: {
  tabId: string
  checked: boolean
  shared: boolean
  onChange: (checked: boolean) => void
}) {
  const workbench = useAppPageStore((state) => state.page === 'workbench')
  const active = useTabStore((state) => state.activeTabId === tabId) && workbench
  return (
    <div className="scheduled-task-search">
      <label>
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        允许联网搜索
      </label>
      {checked && active && <SearchDetails shared={shared} />}
    </div>
  )
}

function SearchDetails({ shared }: { shared: boolean }) {
  const { status, failed } = useWebSearchStatus()
  const info =
    failed || status
      ? scheduledSearchSummary(failed ? undefined : (status ?? undefined))
      : undefined
  return (
    <div className="scheduled-task-search-details">
      <div>
        <span role="status">
          {info?.reason
            ? searchReasons[info.reason] + '，当前仅在本地执行'
            : (info?.summary ?? '正在读取联网搜索设置…')}
        </span>
        <button type="button" onClick={openSearchSettings}>
          联网搜索设置
        </button>
      </div>
      <p>每次运行读取全局设置，按需搜索和读取公开网页。搜索词和网址会发给服务商，可能产生费用。</p>
      {shared && <p>联网授权仅在本机有效，不随项目同步。</p>}
    </div>
  )
}

const names = (ids: SearchProviderId[]) => ids.map((id) => SEARCH_NAMES[id]).join('、') || '无'

export function ScheduledTaskSearchHistory({ report }: { report: ScheduledSearchReport }) {
  return (
    <div className="scheduled-task-search-history">
      <span>Agent 可见的搜索服务 · {names(report.visible)}</span>
      <span>本次实际使用 · {names(report.used)}</span>
      {report.succeeded.length > 0 && <span>获取到内容 · {names(report.succeeded)}</span>}
      {report.empty.length > 0 && <span>无结果 · {names(report.empty)}</span>}
      {report.failed.length > 0 && <span>调用失败 · {names(report.failed)}</span>}
      {report.reason && (
        <span>
          {report.used.length === 0 ? '未联网 · ' : ''}
          {searchReasons[report.reason]}
        </span>
      )}
    </div>
  )
}
