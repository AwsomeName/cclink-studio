import type { HostEntry } from './host-entries'

export function HostTags({ entry }: { entry: HostEntry }): React.ReactElement {
  const { ssh, codexhost } = entry
  const production = Boolean(ssh?.production || codexhost?.policy.production)
  const allowAi = Boolean(ssh?.allowAi || codexhost?.policy.allowAi)
  return (
    <span className="hosts-tags">
      {ssh && <span className="hosts-tag">SSH</span>}
      {codexhost && <span className="hosts-tag remote">CodexHost</span>}
      {entry.cclink && <span className="hosts-tag remote">CCLink</span>}
      {entry.share && <span className="hosts-tag remote">局域网共享</span>}
      {production && <span className="hosts-tag production">生产</span>}
      {ssh?.lan && !production && <span className="hosts-tag lan">局域网</span>}
      {allowAi && <span className="hosts-tag ai">AI</span>}
    </span>
  )
}
