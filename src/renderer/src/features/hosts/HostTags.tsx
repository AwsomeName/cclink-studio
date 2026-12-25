import type { HostEntry } from './host-entries'

export function HostTags({ entry }: { entry: HostEntry }): React.ReactElement {
  const { ssh } = entry
  return (
    <span className="hosts-tags">
      {ssh && <span className="hosts-tag">SSH</span>}
      {entry.codexhost && <span className="hosts-tag remote">CodexHost</span>}
      {entry.cclink && <span className="hosts-tag remote">CCLink</span>}
      {entry.share && <span className="hosts-tag remote">局域网共享</span>}
      {ssh?.production && <span className="hosts-tag production">生产</span>}
      {ssh?.lan && !ssh.production && <span className="hosts-tag lan">局域网</span>}
      {ssh?.allowAi && <span className="hosts-tag ai">AI</span>}
    </span>
  )
}
