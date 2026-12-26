import { IconHosts } from '../../components/common/Icons'
import { useSelectedHostEntry } from './host-entries'
import { useHostTerminalCounts } from './host-terminals'
import { useInHosts } from './HostsRuntime'

const LABEL = {
  online: '在线',
  offline: '离线',
  checking: '检测中',
  unauthorized: '待授权',
  unknown: '未检测',
}

function Item(): React.ReactElement | null {
  const entry = useSelectedHostEntry()
  const counts = useHostTerminalCounts()
  if (!entry) return null
  const active = Object.values(counts).reduce((sum, count) => sum + count, 0)
  return (
    <span className="status-bar-item" title={`${entry.name} · ${entry.statusText}`}>
      <IconHosts size={12} />
      <span className="status-bar-text">
        主机 · {entry.name}（{LABEL[entry.status]}） · 终端 {active} 活跃
      </span>
    </span>
  )
}

export function HostStatusItem(): React.ReactElement | null {
  return useInHosts() ? <Item /> : null
}
