import { useState } from 'react'
import { useToastStore } from '../../components/common/Toast'
import { copyTextToClipboard } from '../../utils/clipboard'
import { HostDialog } from './HostDialog'
import { hostErrorText, loadHosts, openHostDialog, useHostsStore } from './hosts-store'

function sshCopyIdCommand(host: {
  alias?: string
  user?: string
  address: string
  port: number
}): string {
  if (host.alias) return `ssh-copy-id ${host.alias}`
  const target = host.user ? `${host.user}@${host.address}` : host.address
  return host.port === 22 ? `ssh-copy-id ${target}` : `ssh-copy-id -p ${host.port} ${target}`
}

export function SetupPasswordlessDialog({ id }: { id: string }): React.ReactElement | null {
  const host = useHostsStore((s) => s.snapshot?.hosts.find((item) => item.id === id))
  const sshpass = useHostsStore((s) => s.snapshot?.sshpass.available) ?? false
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!host) return null

  const needsPasswordInput = !host.hasPassword || host.auth !== 'password'
  const copyCmd = sshCopyIdCommand(host)

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await window.cclinkStudio.hosts.setupPasswordless({
        id: host!.id,
        ...(password ? { password } : {}),
        createKeyIfMissing: true,
      })
      await loadHosts()
      useHostsStore.setState((state) => ({
        probes: {
          ...state.probes,
          [host!.id]: { reachable: true, message: '免密登录验证通过', checkedAt: Date.now() },
        },
      }))
      openHostDialog(null)
      const details = [
        result.alreadyAuthorized ? '已验证免密可用' : '已写入公钥并验证免密登录',
        result.createdKey ? '已生成本机 id_ed25519 密钥' : null,
        result.passwordCleared ? '已清除本地保存的密码' : null,
      ]
        .filter(Boolean)
        .join('，')
      useToastStore.getState().show(`${host!.name}：${details}`, 'success')
    } catch (reason) {
      setError(hostErrorText(reason))
      setBusy(false)
    }
  }

  return (
    <HostDialog
      title={`配置免密登录 · ${host.name}`}
      busy={busy}
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void copyTextToClipboard(copyCmd).then(() =>
                useToastStore.getState().show('已复制 ssh-copy-id 命令', 'success'),
              )
            }}
          >
            复制 ssh-copy-id
          </button>
          <div className="hosts-dialog-buttons">
            <button type="button" disabled={busy} onClick={() => openHostDialog(null)}>
              取消
            </button>
            <button
              type="submit"
              form="hosts-passwordless-form"
              className="primary"
              disabled={busy}
            >
              {busy ? '正在配置…' : '开始配置免密'}
            </button>
          </div>
        </>
      }
    >
      <form id="hosts-passwordless-form" className="hosts-form" onSubmit={(e) => void submit(e)}>
        <p className="hosts-muted full">
          将本机 <code>~/.ssh</code> 公钥（若尚无密钥将自动生成 <code>id_ed25519</code>）写入远端{' '}
          <code>~/.ssh/authorized_keys</code>，验证免密登录通过后自动切换为密钥登录
          {host.hasPassword ? '并清除已保存的密码' : ''}。
        </p>

        {!sshpass && (
          <p className="hosts-notice warn full">
            未检测到 <code>sshpass</code>
            ：若这台主机已配好公钥，可直接点击验证；若需要用密码自动写入公钥，请先安装{' '}
            <code>brew install sshpass</code>，或复制下方 <code>ssh-copy-id</code>{' '}
            命令在终端手动执行。
          </p>
        )}

        <label className="full">
          <span>
            {needsPasswordInput
              ? '登录密码（仅本次使用，不保存）'
              : '临时密码（留空则使用已保存密码）'}
          </span>
          <input
            type="password"
            autoComplete="off"
            data-autofocus
            disabled={busy}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={
              needsPasswordInput
                ? '若已免密可留空直接验证；否则输入本次密码'
                : '留空直接使用已保存的密码'
            }
          />
        </label>

        {error && (
          <p className="hosts-error full" role="alert">
            {error}
          </p>
        )}
      </form>
    </HostDialog>
  )
}
