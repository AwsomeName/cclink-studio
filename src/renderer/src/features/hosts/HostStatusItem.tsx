import { MODAL_HOST } from '@shared/modal-compute'
import { RemoteHostIcon } from '../../components/common/RemoteHostIcon'
import { useAgentHostStatusStore } from '../cclink-remote/cclink-agent-host-status'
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
  const localAgentId = useAgentHostStatusStore((s) => s.status?.agentId)
  if (!entry) return null
  const { codexhost, cclink } = entry
  const machine = codexhost?.machine
  const server = cclink?.server
  const active = Object.values(counts).reduce((sum, count) => sum + count, 0)
  return (
    <span className="status-bar-item" title={`${entry.name} · ${entry.statusText}`}>
      {machine && !server && machine.originKind !== 'loopback' ? (
        <RemoteHostIcon host={{ transport: 'codexhost', endpointId: machine.id }} size={12} />
      ) : server && !machine && server.id !== localAgentId ? (
        <RemoteHostIcon host={{ transport: 'cclink', endpointId: server.id }} size={12} />
      ) : (
        <IconHosts size={12} />
      )}
      <span className="status-bar-text">
        主机 · {entry.name}（{entry.id === MODAL_HOST ? entry.statusText : LABEL[entry.status]}）
        {entry.id !== MODAL_HOST && <> · 终端 {active} 活跃</>}
      </span>
    </span>
  )
}

export function HostStatusItem(): React.ReactElement | null {
  return useInHosts() ? <Item /> : null
}
