import { useUpdateStore } from '../../stores/update-store'

const descriptions = {
  official: ['官方签名版本', '检测到新版本并下载后，支持在确认工作现场后自动安装并重启。'],
  unofficial: [
    '非官方签名版本',
    '当前安装不是官方签名版本，无法自动重启替换。你仍可在应用内下载并通过安全检查后打开安装包，将「CCLink Studio 开源版」拖入“应用程序”替换一次，之后即可恢复自动更新。',
  ],
  unknown: [
    '暂时无法确认',
    '暂时无法确认当前安装，本次请手工替换。你仍可在应用内下载并通过安全检查后打开安装包，将「CCLink Studio 开源版」拖入“应用程序”完成一次替换。',
  ],
}

export function UpdateInstallationRow() {
  const snapshot = useUpdateStore((s) => s.snapshot)
  const open = useUpdateStore((s) => s.openPanel)
  const check = useUpdateStore((s) => s.check)
  const trust = snapshot.installationTrust ?? 'unknown'
  const [badge, description] = descriptions[trust]
  return (
    <div className="settings-row">
      <div className="settings-label">
        <span>
          当前安装状态 <span className={`update-trust ${trust}`}>{badge}</span>
        </span>
        <span className="settings-description">
          当前版本 v{snapshot.currentVersion}。{description}
        </span>
      </div>
      <div className="settings-control">
        <button
          type="button"
          className="update-settings-check"
          disabled={snapshot.phase === 'disabled'}
          onClick={() => {
            open()
            void check()
          }}
        >
          检查更新
        </button>
      </div>
    </div>
  )
}
