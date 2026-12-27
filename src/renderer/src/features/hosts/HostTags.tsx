import type { HostEntry } from './host-entries'

export function HostTags({ entry }: { entry: HostEntry }): React.ReactElement {
  const { ssh, codexhost, android } = entry
  if (android) {
    return (
      <span className="hosts-tags">
        <span className={`hosts-tag ${android.transport === 'wifi' ? 'wifi' : 'usb'}`}>
          {android.transport === 'wifi' ? 'Wi-Fi ADB' : 'USB ADB'}
        </span>
        {android.active && <span className="hosts-tag active-dev">活跃</span>}
        {android.known && android.state === 'offline' && (
          <span className="hosts-tag remembered">已记忆</span>
        )}
        {android.state === 'unauthorized' && <span className="hosts-tag warn">待授权</span>}
      </span>
    )
  }
  const production = Boolean(codexhost?.policy.production ?? ssh?.production)
  const allowAi = Boolean(ssh?.allowAi)
  return (
    <span className="hosts-tags">
      {ssh && <span className="hosts-tag">SSH</span>}
      {codexhost && <span className="hosts-tag remote">CodexHost</span>}
      {entry.cclink && <span className="hosts-tag remote">CCLink</span>}
      {entry.share && <span className="hosts-tag remote">局域网共享</span>}
      {production && <span className="hosts-tag production">生产</span>}
      {ssh?.lan && !production && <span className="hosts-tag lan">局域网</span>}
      {codexhost?.policy.blockAi && <span className="hosts-tag warn">禁止 AI 申请</span>}
      {allowAi && <span className="hosts-tag ai">AI</span>}
    </span>
  )
}
