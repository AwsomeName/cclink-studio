import { useSelectedHostEntry } from './host-entries'
import { openHostDialog } from './hosts-store'
import './hosts.css'

/** Above the chat on the hosts page: which host "this host" means, and whether AI may use it. */
export function HostAgentBanner(): React.ReactElement | null {
  const entry = useSelectedHostEntry()
  if (!entry) return null
  if (entry.local)
    return (
      <div className="hosts-banner">
        <strong>当前主机：本机</strong>
        <span>对话按当前权限档位在这台电脑上执行。</span>
      </div>
    )
  if (!entry.ssh)
    return (
      <div className="hosts-banner">
        <strong>当前主机：{entry.name}</strong>
        <span>没有 SSH 信息，AI 不能从这里操作它。可打开它的远程项目再对话。</span>
      </div>
    )
  const { id, allowAi, production } = entry.ssh
  if (!allowAi)
    return (
      <div className="hosts-banner warn">
        <strong>{entry.name} 未交给 AI</strong>
        <span>这台主机不会进入 AI 会话清单。</span>
        <button
          type="button"
          className="hosts-link"
          onClick={() => openHostDialog({ kind: 'confirm-ai', id })}
        >
          交给 AI 使用…
        </button>
      </div>
    )
  return (
    <div className="hosts-banner">
      <strong>当前主机：{entry.name}</strong>
      <span>
        {production
          ? '生产主机：每条远程命令都要你确认后才执行。'
          : '已交给 AI，可通过 SSH 查询和操作。'}
      </span>
    </div>
  )
}
