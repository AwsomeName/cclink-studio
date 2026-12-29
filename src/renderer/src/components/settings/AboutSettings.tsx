import { APP_EDITION_NAME, APP_VERSION } from '../../app-metadata'
import { ensureWorkbenchFromSettings } from '../../stores/app-page-store'
import { currentTabWorkspace } from '../../stores/tab-store'
import { openDefaultBrowserTab } from '../../features/web-resources/open-default-browser-tab'
import { copyTextToClipboard } from '../../utils/clipboard'
import { useInlineAction } from './web-search-access'
import './updates-about-settings.css'

export function AboutSettings({
  navigate,
}: {
  navigate: (section: 'diagnostics' | 'updates') => void
}) {
  const { run, busy, feedback } = useInlineAction()
  const copy = () =>
    run('about', async () => {
      try {
        await copyTextToClipboard(APP_EDITION_NAME + ' v' + APP_VERSION + ' · GPL-3.0-only')
      } catch {
        throw Error('复制失败，请手动复制版本信息。')
      }
      return '已复制版本信息'
    })
  const repository = () =>
    run('about', async () => {
      if (!(await ensureWorkbenchFromSettings())) throw Error('工作台尚未恢复，请重试。')
      const result = await openDefaultBrowserTab(currentTabWorkspace(), {
        initialUrl: 'https://github.com/AwsomeName/cclink-studio',
        title: 'CCLink Studio · GitHub',
      })
      if (result.error) throw Error(result.error)
    })
  return (
    <section className="settings-section st-surface about-settings">
      <h2>关于</h2>
      <section className="st-card">
        <h3>
          {APP_EDITION_NAME} · v{APP_VERSION}
        </h3>
        <div className="st-actions">
          <strong className="license">GPL-3.0-only</strong>
          <button disabled={busy} onClick={() => void copy()}>
            复制版本信息
          </button>
          <button disabled={busy} onClick={() => void repository()}>
            GitHub 开源仓库 ↗
          </button>
        </div>
        {feedback('about')}
      </section>
      <section className="st-card">
        <h3>本地优先</h3>
        <p>
          本地工作空间、浏览器、编辑器、本地 Agent、项目 Bot、终端、只读数据源、KiCad 与
          CAD、Android 真机连接均免费，免登录即可使用。
        </p>
        <p>
          Studio
          保存的第三方凭证存放在本机受限文件中，不依赖系统钥匙串。远程连接按需开启，登录账号不会自动登记远程设备。
        </p>
        <div className="st-actions">
          <button onClick={() => navigate('diagnostics')}>运行状态与诊断 →</button>
          <button onClick={() => navigate('updates')}>检查版本更新 →</button>
        </div>
      </section>
    </section>
  )
}
