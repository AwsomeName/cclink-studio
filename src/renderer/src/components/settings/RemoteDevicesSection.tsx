import { IconCloud, IconFolder } from '../common/Icons'
import './remote-devices.css'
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
  const [aiRequested, setAiRequested] = useState(false)
  const [tab, setTab] = useState<'codexhost' | 'cclink' | null>(null)
  return (
    <section className="settings-section rd-section">
      <CodexHostHostsPanel
        onOpenQuota={onOpenQuota}
        addDialog={{ open: tab === 'codexhost', change: setTab }}
      />
      <div className="rd-title">
        <IconCloud size={18} />
        <h3>CCLink 远程服务</h3>
        <span>读写文件 · 远程 AI 对话 · 终端</span>
      </div>
      <div className="rd-card">
        <CclinkPanel configuration />
        <div className="rd-columns">
          <div>
            <strong>我连接其他电脑</strong>
            <p>在这里生成 CCLink 配对码，交给另一台电脑输入。</p>
            <button
              className="settings-secondary-btn"
              type="button"
              onClick={() => setTab('cclink')}
            >
              ＋ 添加 CCLink 主机
            </button>
          </div>
          <CclinkAgentHostPanel />
        </div>
      </div>
      <details className="rd-card rd-lan">
        <summary>
          <IconFolder size={16} /> 局域网目录共享 <span>Studio 电脑配对 · 6 位数字码</span>
          {aiRequested && <strong role="status"> · 有 AI 访问请求待确认</strong>}
        </summary>
        <StudioPairingPanel onRequestChange={setAiRequested} />
      </details>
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
