import { useState } from 'react'

export function ChatConsentDialog({
  machineName,
  onCancel,
  onConfirmed,
}: {
  machineName: string
  onCancel(): void
  onConfirmed(): void | Promise<void>
}): React.ReactElement {
  const [checked, setChecked] = useState(false)
  return (
    <div className="chs-dialog-backdrop">
      <div
        className="chs-dialog"
        role="dialog"
        aria-label={`开启 ${machineName} 的 CodexHost 对话`}
      >
        <strong>开启 {machineName} 的 CodexHost 对话</strong>
        <p>即将允许 Studio 向 {machineName} 上的 CodexHost 发起 AI 对话。请知悉：</p>
        <ol>
          <li>
            CodexHost 登录令牌拥有这台电脑的完整控制权限，与 Web、手机端共用，无法单独吊销 Studio。
          </li>
          <li>这个开关只是 Studio 侧的确认，不是系统级的安全隔离。</li>
          <li>
            对话沿用本地权限设置。“自动”会放行可核实的常规操作，需要审核时会把本轮指令和操作交给独立
            AI 审核。
          </li>
          <li>“完全访问”下，Studio 会自动批准从这里发起的命令和文件修改，并让 AI 自行处理提问。</li>
        </ol>
        <label>
          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => setChecked(event.target.checked)}
          />
          我已了解以上风险，允许在这台电脑上发起对话
        </label>
        <div className="chs-dialog-actions">
          <button type="button" onClick={onCancel}>
            取消
          </button>
          <button type="button" disabled={!checked} onClick={onConfirmed}>
            确认开启并发送
          </button>
        </div>
      </div>
    </div>
  )
}
