import { useState } from 'react'
import { useToastStore } from '../../components/common/Toast'
import { HostDialog } from './HostDialog'
import { hostErrorText, loadHosts, openHostDialog, useHostsStore } from './hosts-store'

export function HostAiConfirmDialog({ id }: { id: string }): React.ReactElement | null {
  const host = useHostsStore((s) =>
    id ? s.snapshot?.hosts.find((item) => item.id === id) : undefined,
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!host) return null

  const displayName = host.name

  async function confirm(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      await window.cclinkStudio.hosts.setFlag({
        id: host!.id,
        flag: 'allowAi',
        value: true,
        riskAccepted: true,
      })
      await loadHosts()
      openHostDialog(null)
      useToastStore.getState().show(`已将 ${displayName} 交给 AI，对新的一轮对话生效`, 'success')
    } catch (reason) {
      setError(hostErrorText(reason))
      setBusy(false)
    }
  }

  return (
    <HostDialog
      title="确认将主机交给 AI 使用"
      busy={busy}
      footer={
        <>
          <button type="button" disabled={busy} onClick={() => openHostDialog(null)}>
            取消
          </button>
          <button type="button" className="primary" disabled={busy} onClick={() => void confirm()}>
            确认交给 AI
          </button>
        </>
      }
    >
      <p>
        将「{host!.name}」（{host!.address}）加入 AI 可用的主机清单：
      </p>
      <ol className="hosts-notice warn">
        <li>主机名称、地址和连接方式会进入 AI 会话，并可能发送给模型服务商。</li>
        <li>AI 读到恶意网页或文件时，可能被诱导误操作主机或滥用登录凭证。</li>
        <li>可以随时关闭，关闭后对新的一轮对话生效。</li>
      </ol>
      {host!.hasPassword && (
        <p>
          密码不会写进对话，但 AI 执行的命令可以读取环境变量 <code>{host!.passwordVariable}</code>。
        </p>
      )}
      {error && (
        <p className="hosts-error" role="alert">
          {error}
        </p>
      )}
    </HostDialog>
  )
}
