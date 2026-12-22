import { IconCloud, IconFolder, IconMonitor } from '../common/Icons'
import './remote-devices.css'
import { StudioPairingPanel } from './StudioPairingPanel'
import { useState } from 'react'
import { CclinkAgentHostPanel } from '../../features/cclink-remote/CclinkAgentHostPanel'
import { CclinkPanel } from '../../features/cclink-remote/CclinkPanel'
import { CclinkPairingDialog } from '../../features/cclink-remote/CclinkPairingDialog'
import { useWorkspaceOpenStore } from '../../features/workspace-open/workspace-open-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { CodexHostHostsPanel } from './compute-slots/CodexHostHostsPanel'
import { LoginStartupRow } from './LoginStartupRow'

export function RemoteDevicesSection({
  service,
  onOpenQuota,
  initialIncoming = false,
  onManageHost,
}: {
  service: 'cclink' | 'codexhost' | 'studio-pairing'
  onOpenQuota: () => void
  initialIncoming?: boolean
  onManageHost?: () => void
}) {
  const [incoming, setIncoming] = useState(initialIncoming)
  const [pair, setPair] = useState(false)
  const [requested, setRequested] = useState(false)
  if (service === 'studio-pairing')
    return (
      <section className="settings-section rd-section">
        <h2>
          <IconFolder size={18} /> 局域网目录共享
        </h2>
        <p>Studio 电脑配对 · 6 位数字码 {requested && <strong>有 AI 访问请求待确认</strong>}</p>
        <div className="rd-card rd-lan">
          <StudioPairingPanel onManageHost={onManageHost} onRequestChange={setRequested} />
        </div>
      </section>
    )
  const cc = service === 'cclink'
  return (
    <section className="settings-section rd-section">
      <div className="rd-row rd-heading">
        <span className="rd-mark">{cc ? <IconCloud size={22} /> : <IconMonitor size={22} />}</span>
        <div>
          <h2>{cc ? 'CCLink' : 'CodexHost'}</h2>
          <span>
            {cc
              ? '远程读写文件、运行 AI 任务和使用终端。'
              : '免登录 · 只读浏览远程文件，使用远程 AI 对话。'}
          </span>
        </div>
      </div>
      <div className="rd-directions">
        {['我连接的主机', '允许访问本机'].map((label, i) => (
          <button key={label} aria-pressed={incoming === !!i} onClick={() => setIncoming(!!i)}>
            {label}
          </button>
        ))}
      </div>
      {!cc ? (
        <CodexHostHostsPanel
          incoming={incoming}
          onManageHost={onManageHost}
          onOpenQuota={onOpenQuota}
        />
      ) : incoming ? (
        <>
          <div className="rd-card rd-access">
            <CclinkAgentHostPanel />
          </div>
          <h3>重启后恢复访问</h3>
          <LoginStartupRow target="studio" />
        </>
      ) : (
        <>
          <div className="rd-row rd-access">
            <div className="rd-grow">
              <strong>已配对主机</strong>
              <p>本机生成完整配对码，由另一台电脑输入并授权。</p>
            </div>
            <button className="settings-secondary-btn rd-primary" onClick={() => setPair(true)}>
              ＋ 配对新主机
            </button>
          </div>
          <div className="rd-card">
            <CclinkPanel configuration />
          </div>
          {pair && (
            <CclinkPairingDialog
              onClose={() => setPair(false)}
              onBrowse={(id) => {
                setPair(false)
                useAppPageStore.getState().showWorkbench()
                useWorkspaceOpenStore.getState().showRemote(id)
              }}
            />
          )}
        </>
      )}
      {!incoming && (
        <div className="rd-row rd-access">
          <span className="rd-grow">想让其他设备连接这台电脑？</span>
          <button className="settings-secondary-btn" onClick={() => setIncoming(true)}>
            设置本机访问 →
          </button>
        </div>
      )}
    </section>
  )
}
