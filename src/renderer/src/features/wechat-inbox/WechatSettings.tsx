import { useContext, useEffect, useState } from 'react'
import { useStore } from 'zustand'
import type { InboxComponent } from '@shared/wechat-inbox'
import { useAppPageStore } from '../../stores/app-page-store'
import { useCommandStore } from '../../stores/command-store'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { invoke, WechatConnectionContext, type createWechatConnection } from './wechat-connection'
import './wechat-settings.css'

const descriptions: Record<InboxComponent, string> = {
  unavailable:
    '当前版本没有适用于这台电脑的微信只读组件，暂时无法建立新连接。无需自行下载或选择程序。',
  install: '连接时，Studio 会自动下载并校验只读组件。准备完成后再向你确认读取权限。',
  repair: '只读组件需要修复。Studio 会重新下载并校验组件，然后请求读取权限。',
  managed: 'Studio 已准备好只读组件。连接前需要确认本次读取范围。',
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
  useEffect(() => {
    if (handle || busy !== 'idle') return
    let live = true
    setComponent('checking')
    void invoke({ action: 'inspect' }).then((result) => {
      if (live) setComponent(result.kind === 'component' ? result.state : 'failed')
    })
    return () => {
      live = false
    }
  }, [handle, busy, checks])

  const open = useAppPageStore((s) => s.openWechat)
  const issue = status === '读取异常'
  const badge = busy === 'preparing' ? '准备中' : busy === 'confirming' ? '等待确认' : status
  const reason =
    busy === 'preparing'
      ? 'Studio 正在准备并校验组件。取消连接不会启动微信读取。'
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
      <div className="wx-settings-actions">
        {handle ? (
          <>
            {issue && (
              <button type="button" className="settings-secondary-btn" onClick={refresh}>
                重试读取
              </button>
            )}
            {status !== '读取中' && (
              <button type="button" className="settings-secondary-btn" onClick={open}>
                打开收件箱
              </button>
            )}
            <button type="button" className="settings-secondary-btn" onClick={() => end()}>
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
                className="settings-secondary-btn"
                onClick={() => void connect(component)}
              >
                {component === 'repair' ? '修复并连接' : message ? '重试连接' : '连接微信'}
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
    <section className="settings-section wx-settings">
      <h2>个人微信</h2>
      <p className="settings-description">管理这台电脑上的微信连接和读取权限。</p>
      {connection ? (
        <LocalConnection connection={connection} />
      ) : (
        <div className="wx-settings-card">请先切换到本地项目，再设置个人微信。</div>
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
          <dd>只在当前本地项目有效。切换项目或重载工作台后需重新确认，微信换号前请先断开。</dd>
        </div>
      </dl>
    </section>
  )
}
