import { useState } from 'react'
import { useToastStore } from '../../components/common/Toast'
import { HostDialog } from './HostDialog'
import { hostErrorText, loadHosts, openHostDialog, useHostsStore } from './hosts-store'

export function HostAiConfirmDialog({
  id,
  codexHost,
}: {
  id?: string
  codexHost?: { machineId: string; name: string }
}): React.ReactElement | null {
  const host = useHostsStore((s) =>
    id ? s.snapshot?.hosts.find((item) => item.id === id) : undefined,
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!codexHost && !host) return null

  const displayName = codexHost ? codexHost.name : host!.name

  async function confirm(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      if (codexHost) {
        await window.cclinkStudio.hosts.setCodexHostFlag({
          machineId: codexHost.machineId,
          flag: 'allowAi',
          value: true,
          riskAccepted: true,
        })
      } else {
        await window.cclinkStudio.hosts.setFlag({
          id: host!.id,
          flag: 'allowAi',
          value: true,
          riskAccepted: true,
        })
      }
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
      title={codexHost ? '确认开启 CodexHost 跨主机 AI 协作' : '确认将主机交给 AI 使用'}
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
      {codexHost ? (
        <>
          <p>允许本机 Agent 通过 CodexHost 跨主机委派任务到「{codexHost.name}」：</p>
          <ol className="hosts-notice warn">
            <li>
              本机 AI 会看到该主机名称与项目列表，并可在其上新建或复用远程 Codex / 其他 Agent
              会话执行任务。
            </li>
            <li>
              AI
              读到恶意网页或外部内容时，可能被诱导在远程主机上执行非预期操作；建议对关键机器同时开启「生产主机保护」。
            </li>
            <li>
              开启时会同步允许本机 Studio
              与该主机对话；可随时关闭，关闭后对新调用立即生效，且凭据始终隔离在主进程。
            </li>
          </ol>
        </>
      ) : (
        <>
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
              密码不会写进对话，但 AI 执行的命令可以读取环境变量{' '}
              <code>{host!.passwordVariable}</code>。
            </p>
          )}
        </>
      )}
      {error && (
        <p className="hosts-error" role="alert">
          {error}
        </p>
      )}
    </HostDialog>
  )
}
