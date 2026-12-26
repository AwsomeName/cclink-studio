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
  if (entry.android) {
    if (entry.android.active) {
      return (
        <div className="hosts-banner">
          <strong>当前活跃手机：{entry.name}</strong>
          <span>已设为全局活跃真机，对话按 Studio 统一权限档位协同操控。</span>
        </div>
      )
    }
    return (
      <div className="hosts-banner warn">
        <strong>当前手机：{entry.name}（未设为活跃）</strong>
        <span>
          {entry.android.state === 'device'
            ? '为防误踢断其他设备，请在概览页点击「设为活跃（给 AI）」或「连接并打开投屏」。'
            : entry.android.state === 'unauthorized'
              ? '请先在手机端允许 USB 调试后再激活使用。'
              : '设备当前离线，请在概览页重连后再激活使用。'}
        </span>
      </div>
    )
  }
  const codexhost = entry.codexhost?.machine.originKind === 'loopback' ? undefined : entry.codexhost
  if (!entry.ssh && !codexhost)
    return (
      <div className="hosts-banner">
        <strong>当前主机：{entry.name}</strong>
        <span>当前没有可授权给本地 AI 的 SSH 或 CodexHost 通道。可打开它的远程项目再对话。</span>
      </div>
    )
  const sshAllow = Boolean(entry.ssh?.allowAi)
  const codexAllow = Boolean(entry.codexhost?.policy.allowAi)
  const production = Boolean(entry.ssh?.production || entry.codexhost?.policy.production)
  if (!sshAllow && !codexAllow)
    return (
      <div className="hosts-banner warn">
        <strong>{entry.name} 未交给 AI</strong>
        <span>这台主机不会进入 AI 会话清单。</span>
        <button
          type="button"
          className="hosts-link"
          onClick={() =>
            codexhost
              ? openHostDialog({
                  kind: 'confirm-codexhost-ai',
                  machineId: codexhost.machine.id,
                  name: entry.name,
                })
              : openHostDialog({ kind: 'confirm-ai', id: entry.ssh!.id })
          }
        >
          交给 AI 使用…
        </button>
      </div>
    )
  const modes = [codexAllow && 'CodexHost 跨主机协作', sshAllow && 'SSH']
    .filter(Boolean)
    .join(' + ')
  return (
    <div className="hosts-banner">
      <strong>当前主机：{entry.name}</strong>
      <span>
        {production
          ? codexAllow
            ? `生产主机（${modes}）：每次委派或远程命令都要你确认后才执行。`
            : '生产主机：每条远程命令都要你确认后才执行。'
          : `已交给 AI，可通过 ${modes} 协作与操作。`}
      </span>
    </div>
  )
}
