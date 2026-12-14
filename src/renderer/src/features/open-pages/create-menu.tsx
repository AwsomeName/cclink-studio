import { flushSync } from 'react-dom'
import { EntryMenu } from '../../components/activity-bar/ActivityBar'
import { IconPlus } from '../../components/common/Icons'
import { useFoldedTabStrip } from '../../components/workbench/TabBar'
import { useUIStore, useCommandStore } from '../../stores'
import { useRecentlyClosedStore } from '../tab-recovery/recently-closed-store'

export function CreateMenu({ workspaceKey }: { workspaceKey: string | null }) {
  const handlers = useFoldedTabStrip((s) => s.handlers)
  const centered = useUIStore((s) => s.agentPanelMode === 'center')
  const create = (key: keyof NonNullable<typeof handlers>) => {
    if (centered) flushSync(() => useUIStore.getState().setAgentPanelMode('right', 'user'))
    useFoldedTabStrip.getState().handlers?.[key]()
  }
  const canReopen = useRecentlyClosedStore(
    (s) => s.workspaceKey === workspaceKey && s.batches.length > 0,
  )
  const panel = (name: 'browser' | 'terminal') => {
    const ui = useUIStore.getState()
    if (ui.agentPanelMode === 'center') ui.setAgentPanelMode('right', 'user')
    ui.showPanel(name)
  }
  return (
    <EntryMenu
      label="新建页面"
      className="open-pages-add"
      active={false}
      trigger={<IconPlus size={14} />}
    >
      {(
        [
          ['网页', 'onNewBrowser'],
          ['Markdown 草稿', 'onNewDocument'],
          ['终端', 'onNewTerminal'],
          ['远程桌面', 'onNewDesktop'],
        ] as const
      ).map(([name, key]) => (
        <button
          className="activity-bar-icon"
          key={key}
          disabled={!handlers && !centered}
          onClick={() => create(key)}
        >
          {name}
        </button>
      ))}
      <hr />
      <button
        className="activity-bar-icon"
        disabled={!canReopen}
        onClick={() =>
          void useCommandStore
            .getState()
            .executeCommand('workbench.reopenClosedTab', { source: 'toolbar' })
        }
      >
        重新打开关闭的页面
      </button>
      <hr />
      <button className="activity-bar-icon" onClick={() => panel('browser')}>
        收藏与浏览记录
      </button>
      <button className="activity-bar-icon" onClick={() => panel('terminal')}>
        终端管理
      </button>
    </EntryMenu>
  )
}
