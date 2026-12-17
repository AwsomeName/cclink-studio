import { DiarySyncPage } from '../space-host/ui'
import { spaceServices } from '../space-host/services'

/** Transfer and credentials stay in the trusted Studio settings. */
export function DiarySyncView({ path }: { path: string }): React.ReactElement {
  if (!spaceServices.isolated) return <DiarySyncPage path={path} />
  return (
    <section className="diary-source-form diary-sync-panel" aria-label="我的空间同步">
      <h3>同步位置</h3>
      <p>进入空间时自动接收和上传；留在前台，每小时整点再同步。</p>
      <button className="primary" onClick={spaceServices.openSync}>
        查看同步状态和设置
      </button>
    </section>
  )
}
