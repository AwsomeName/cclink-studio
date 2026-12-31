import { stateLabels, type BackendItem } from '@shared/local-backends'
import { AutoStart } from './LocalBackendSettings'
import { LocalBackendLogs } from './LocalBackendLogs'
export function LocalBackendOverview({
  item: i,
  root,
  ask,
  toggle,
}: {
  item: BackendItem
  root: string
  ask: () => void
  toggle: (enabled: boolean) => void
}) {
  const duration = i.since ? Math.max(0, Math.floor((Date.now() - i.since) / 1000)) : undefined
  return (
    <>
      <div className="cloud-stats">
        <section>
          <small>运行状态</small>
          <strong>{stateLabels[i.state]}</strong>
          <small>
            {duration === undefined
              ? '时长未取得'
              : Math.floor(duration / 60) + ' 分 ' + (duration % 60) + ' 秒'}
          </small>
        </section>
        <section>
          <small>CPU · 进程组</small>
          <strong>{i.cpu === undefined ? '未取得' : i.cpu.toFixed(1) + '%'}</strong>
          <small>
            内存 {i.rss === undefined ? '未取得' : (i.rss / 1048576).toFixed(1) + ' MB'}
          </small>
        </section>
        <section>
          <small>监听端口</small>
          <strong>{i.port ? ':' + i.port : '未配置端口'}</strong>
          <small>
            {i.health ? i.health.path + ' · ' + (i.healthStatus ?? '未取得') : '未配置健康检查'}
          </small>
        </section>
        <section>
          <small>连续异常退出</small>
          <strong>{i.crashes} / 3</strong>
          <small>连续 3 次停止重试</small>
        </section>
      </div>
      {i.state === 'failed' && <LocalBackendLogs root={root} id={i.id} ask={ask} tail />}
      <section>
        <h3>启动与停止</h3>
        <AutoStart value={i.autoStart} onChange={toggle} />
        <dl>
          <dt>运行时</dt>
          <dd>Node.js {i.nodeVersion}</dd>
          <dt>启动命令</dt>
          <dd>
            <pre>{i.approved?.command ?? '未取得'}</pre>
          </dd>
          <dt>工作目录</dt>
          <dd>
            {root}/{i.start.cwd}
          </dd>
          <dt>打开方式</dt>
          <dd>
            {i.open.mode === 'isolated' ? '隔离页' : '普通页'} · {i.open.path}
          </dd>
        </dl>
      </section>
      <section>
        <h3>最近事件</h3>
        {i.events.length ? (
          i.events.map((e, k) => (
            <div className="local-event" key={k}>
              {e}
            </div>
          ))
        ) : (
          <p>本次会话暂无事件</p>
        )}
        <button onClick={ask}>请助手排障</button>
      </section>
    </>
  )
}
