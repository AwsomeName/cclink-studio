import { openHosting } from '../personal-app/hosting-navigation'
import { useBackendList } from '../local-backends/local-backend-store'
export function AddBackend({ root }: { root: string }) {
  const { error } = useBackendList(root)
  return (
    <div className="studio-cloud local-host">
      <header>
        <h2>添加后端服务</h2>
        <small>1 选择类型　 /　2 核对配置　 /　3 保存</small>
      </header>
      <main>
        <fieldset>
          <h2>选择服务类型</h2>
          <button
            className="cloud-choice"
            aria-label="本地服务"
            disabled={!!error}
            onClick={() => openHosting(root, { platform: 'local-service', add: true })}
          >
            <strong>本地服务</strong>
            <small>识别 Node.js 项目，随项目运行</small>
          </button>
          {error && <p role="alert">{error}</p>}
          <button
            className="cloud-choice"
            aria-label="Cloudflare"
            onClick={() => openHosting(root, { platform: 'cloudflare', add: true })}
          >
            <strong>Cloudflare</strong>
            <small>关联 Worker、Pages 或 D1</small>
          </button>
          <button className="cloud-choice" disabled>
            Google Cloud Run · 二期规划
          </button>
        </fieldset>
      </main>
    </div>
  )
}
