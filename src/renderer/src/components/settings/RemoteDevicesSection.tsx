import { StudioPairingPanel } from './StudioPairingPanel'
import { useState } from 'react'
import { CclinkAgentHostPanel } from '../../features/cclink-remote/CclinkAgentHostPanel'
import { CclinkPanel } from '../../features/cclink-remote/CclinkPanel'
import { CclinkPairingDialog } from '../../features/cclink-remote/CclinkPairingDialog'
import { useWorkspaceOpenStore } from '../../features/workspace-open/workspace-open-store'
import { CodexHostHostsPanel } from './compute-slots/CodexHostHostsPanel'

export function RemoteDevicesSection({
  onOpenQuota,
}: {
  onOpenQuota: () => void
}): React.ReactElement {
  const [tab, setTab] = useState<'codexhost' | 'cclink' | null>(null)
  return (
    <section className="settings-section">
      <h2>远程设备与主机</h2>
      <p className="settings-description">
        连接其他电脑，或允许电脑和手机远程使用这台电脑。配对信息不会写入项目文件或 Git。
      </p>
      <StudioPairingPanel />
      <CodexHostHostsPanel
        onOpenQuota={onOpenQuota}
        addDialog={{ open: tab === 'codexhost', change: setTab }}
      />
      <div className="cc-pair-line">
        <h3>CCLink 账号与设备</h3>
        <button
          className="cclink-primary cc-add-host"
          type="button"
          onClick={() => setTab('cclink')}
        >
          ＋ 添加 CCLink 主机
        </button>
      </div>
      <CclinkPanel configuration />
      <CclinkAgentHostPanel />
      {tab === 'cclink' && (
        <CclinkPairingDialog
          onClose={() => setTab(null)}
          onCodexHost={() => setTab('codexhost')}
          onBrowse={(id) => {
            setTab(null)
            useWorkspaceOpenStore.getState().showRemote(id)
          }}
        />
      )}
    </section>
  )
}
