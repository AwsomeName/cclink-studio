import { useContext, useEffect, useState } from 'react'
import { useStore } from 'zustand'
import type { InboxComponent } from '@shared/wechat-inbox'
import { useAppPageStore } from '../../stores/app-page-store'
import { useCommandStore } from '../../stores/command-store'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import {
  invoke,
  WechatConnectionContext,
  WECHAT_RISK_POINTS,
  type createWechatConnection,
} from './wechat-connection'
import { useInlineAction } from '../../components/settings/web-search-access'
import './wechat-settings.css'

const descriptions: Record<InboxComponent, string> = {
  unavailable:
    '当前版本没有适用于这台电脑的微信只读组件，暂时无法建立新连接。无需自行下载或选择程序。',
  install:
    '这是第三方开源工具，下载前请阅读风险。点「下载组件」后，Studio 会从官方源下载并校验只读组件。',
  repair: '只读组件需要修复。Studio 会重新下载并校验组件，完成后请手动连接。',
  managed: 'Studio 已下载并校验只读组件。首次使用需按下方说明在终端初始化一次，然后再连接。',
  external: '已检测到本机已有的微信读取程序。仅适用于已完成首次授权的账号，连接时请核对程序来源。',
}

function LocalConnection({
  connection,
}: {
  connection: ReturnType<typeof createWechatConnection>
}) {
  const { handle, status, message, busy, connect, end, refresh } = useStore(connection)
  const [component, setComponent] = useState<InboxComponent | 'checking' | 'failed'>('checking')
  const [checks, recheck] = useState(0)
  const [riskAction, setRiskAction] = useState<'install' | 'repair' | null>(null)
  const [initPath, setInitPath] = useState<string | null>(null)
  const action = useInlineAction<string>()
  const { prompt, show } = action
  useEffect(() => {
    if (prompt && prompt !== handle) show(null)
  }, [prompt, handle, show])
  const issue = status === '读取异常'
  const showGuide = busy === 'idle' && (!handle || issue)
  useEffect(() => {
    if (!showGuide) return
    let live = true
    setComponent('checking')
    setInitPath(null)
    void invoke({ action: 'inspect' }).then(async (result) => {
      if (!live) return
      setComponent(result.kind === 'component' ? result.state : 'failed')
      // Only resolve the managed path for the guide. Never run the program here.
      if (result.kind !== 'component' || result.state !== 'managed') return
      const location = await invoke({ action: 'locate' })
      if (live && location.kind === 'located') setInitPath(location.path)
    })
    return () => {
      live = false
    }
  }, [showGuide, checks])

  const initCommand = initPath ? `sudo "${initPath.replace(/["\\$`]/g, '\\$&')}" init` : ''
  const copyInit = () =>
    action.run('copy', async () => {
      if (!navigator.clipboard?.writeText) throw Error('剪贴板不可用，请手动复制上方命令')
      await navigator.clipboard.writeText(initCommand)
      return '已复制'
    })
  const open = useAppPageStore((s) => s.openWechat)
  const connectLabel = message ? '重试连接' : '连接微信'
  const badge =
    busy === 'preparing'
      ? '准备中'
      : busy === 'confirming'
        ? '等待确认'
        : !handle && component === 'managed'
          ? '已下载'
          : status
  const reason =
    busy === 'preparing'
      ? 'Studio 正在下载并校验组件，完成后不会自动连接。'
      : busy === 'confirming'
        ? '请在系统对话框中确认本次读取权限。'
        : handle
          ? status === '读取中'
            ? '正在检查会话和联系人是否可读…'
            : '可在收件箱中查看好友、群聊和消息。'
          : component === 'checking'
            ? '正在检查本机组件…'
            : component === 'failed'
              ? '无法检查本机组件，请稍后重试。'
              : descriptions[component]
  return (
    <div className="wx-settings-card">
      <div className="wx-settings-row">
        <strong>本机连接</strong>
        <span role="status" data-state={badge}>
          {badge}
        </span>
      </div>
      <p role={message ? 'alert' : undefined}>{message || reason}</p>
      {showGuide && component === 'managed' && initCommand && (
        <div className="wx-init-guide">
          <strong>首次使用：在终端初始化一次</strong>
          <p>
            在「终端」里运行下面这一行，会要求输入电脑管理员密码，用来读取并缓存你本机微信的数据库密钥：
          </p>
          <div className="wx-init-cmd">
            <code>{initCommand}</code>
            <button
              type="button"
              className="settings-secondary-btn"
              disabled={action.busy}
              onClick={copyInit}
            >
              复制
            </button>
          </div>
          {action.feedback('copy')}
          <ul>
            <li>必须在图形终端（终端.app / iTerm）运行，不要通过 SSH。</li>
            <li>不需要关闭 SIP，也不改动微信本身。</li>
            <li>
              若提示失败，到「系统设置 → 隐私与安全性 →
              开发者工具」勾选你的终端后重试。初始化只需一次。
            </li>
          </ul>
          <p>完成后点「{handle ? '重试读取' : connectLabel}」。</p>
        </div>
      )}
      <div className="wx-settings-actions">
        {handle ? (
          <>
            {issue && (
              <button
                type="button"
                className="settings-secondary-btn"
                onClick={() => {
                  show(null)
                  refresh()
                }}
              >
                重试读取
              </button>
            )}
            {status !== '读取中' && (
              <button type="button" className="settings-secondary-btn" onClick={open}>
                打开收件箱
              </button>
            )}
            <button type="button" className="settings-secondary-btn" onClick={() => show(handle)}>
              断开连接
            </button>
          </>
        ) : busy === 'preparing' ? (
          <button type="button" className="settings-secondary-btn" onClick={() => end()}>
            取消连接
          </button>
        ) : busy === 'idle' && component !== 'checking' ? (
          <>
            {component !== 'unavailable' && component !== 'failed' && (
              <button
                type="button"
                className="settings-secondary-btn wx-btn-primary"
                disabled={action.busy}
                onClick={() =>
                  component === 'install' || component === 'repair'
                    ? setRiskAction(component)
                    : void connect(component)
                }
              >
                {component === 'install'
                  ? '下载组件'
                  : component === 'repair'
                    ? '修复组件'
                    : connectLabel}
              </button>
            )}
            <button
              type="button"
              className="settings-secondary-btn"
              onClick={() => {
                end()
                recheck((n) => n + 1)
              }}
            >
              重新检查
            </button>
          </>
        ) : null}
      </div>
      {prompt === handle && handle && (
        <div className="st-actions" role="group">
          断开后将停止刷新，重新连接时需再次确认。
          <button type="button" onClick={() => action.show(null)}>
            取消
          </button>
          <button
            type="button"
            onClick={() => {
              action.show(null)
              if (connection.getState().handle === prompt) end()
            }}
          >
            确认断开
          </button>
        </div>
      )}
      {riskAction && (
        <div
          className="wx-risk-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="下载个人微信只读工具"
        >
          <div className="wx-risk-modal">
            <strong>下载「个人微信只读」工具</strong>
            <p>
              Studio 将从开源项目 wx-cli-again（官方 GitHub Release）下载只读查询工具（约 9
              MB），下载后校验文件指纹防止被篡改。它会读取你本机微信进程、提取数据库密钥，解密并只读你自己的聊天记录、好友和群。
            </p>
            <p className="wx-risk-lead">使用前请了解：</p>
            <ol>
              {WECHAT_RISK_POINTS.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ol>
            <p className="wx-risk-note">只在你信任该工具、且用于读取自己的数据时继续。</p>
            <div className="wx-risk-actions">
              <button
                type="button"
                className="settings-secondary-btn"
                onClick={() => setRiskAction(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="settings-secondary-btn wx-risk-confirm"
                onClick={() => {
                  setRiskAction(null)
                  void connect(riskAction)
                }}
              >
                我已了解，{riskAction === 'repair' ? '修复组件' : '下载组件'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export function WechatSettings() {
  const connection = useContext(WechatConnectionContext)
  useEffect(() => {
    function onEscape(e: KeyboardEvent) {
      if (
        e.key !== 'Escape' ||
        e.defaultPrevented ||
        e.isComposing ||
        useCommandStore.getState().paletteOpen ||
        useContextMenuStore.getState().open ||
        document.querySelector('[aria-modal="true"],[role="dialog"]:not([hidden])') ||
        (e.target instanceof HTMLElement && e.target.closest('input, textarea, select'))
      )
        return
      e.preventDefault()
      useAppPageStore.getState().showWorkbench()
    }
    window.addEventListener('keydown', onEscape)
    return () => window.removeEventListener('keydown', onEscape)
  }, [])
  return (
    <section className="settings-section wx-settings st-surface">
      <h2>个人微信</h2>
      <p className="settings-description">管理这台电脑上的微信连接和读取权限。</p>
      {connection ? (
        <LocalConnection connection={connection} />
      ) : (
        <div className="wx-settings-card">微信连接暂不可用，请重新加载工作台。</div>
      )}
      <h3>读取范围</h3>
      <dl>
        <div>
          <dt>查看内容</dt>
          <dd>好友、群聊、群成员和聊天记录。仅供查看，不发送消息。</dd>
        </div>
        <div>
          <dt>后台刷新</dt>
          <dd>返回工作台后仅刷新会话摘要，断开连接后停止刷新。</dd>
        </div>
        <div>
          <dt>授权期限</dt>
          <dd>
            本次授权在这台电脑上跨项目有效。断开连接、重载工作台、关闭窗口或退出应用后需重新确认。微信换号前请先断开。
          </dd>
        </div>
      </dl>
    </section>
  )
}
