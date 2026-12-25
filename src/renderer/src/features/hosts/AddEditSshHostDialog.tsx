import { useState } from 'react'
import { isLanAddress, type HostProbeResult, type SshHost } from '@shared/hosts'
import { useToastStore } from '../../components/common/Toast'
import { useCclinkStore } from '../../stores/cclink-store'
import { HostDialog } from './HostDialog'
import { hostErrorText, loadHosts, openHostDialog, probeHost, useHostsStore } from './hosts-store'
import { selectHost } from './navigation'

type Environment = 'lan' | 'normal' | 'production'

function environmentOf(host: SshHost): Environment {
  if (host.production) return 'production'
  return host.lan ? 'lan' : 'normal'
}

export function AddEditSshHostDialog({
  id,
  name: initialName,
  links: initialLinks,
}: {
  id?: string
  name?: string
  links?: SshHost['links']
}): React.ReactElement {
  const hosts = useHostsStore((s) => s.snapshot?.hosts) ?? []
  const sshpass = useHostsStore((s) => s.snapshot?.sshpass.available)
  const machines = useHostsStore((s) => s.collab.machines)
  const servers = useCclinkStore((s) => s.servers)
  const [host] = useState(() => hosts.find((item) => item.id === id))
  const [name, setName] = useState(host?.name ?? initialName ?? '')
  const [address, setAddress] = useState(host?.address ?? '')
  const [user, setUser] = useState(host?.user ?? '')
  const [port, setPort] = useState(String(host?.port ?? 22))
  const [auth, setAuth] = useState(host?.auth ?? 'key')
  const [password, setPassword] = useState('')
  const [clearPassword, setClearPassword] = useState(false)
  const [environment, setEnvironment] = useState<Environment>(host ? environmentOf(host) : 'normal')
  const [note, setNote] = useState(host?.note ?? '')
  const [links, setLinks] = useState<SshHost['links']>(host?.links ?? initialLinks ?? {})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [test, setTest] = useState<'testing' | HostProbeResult | null>(null)

  const imported = !!host?.alias
  const lanAddress = isLanAddress(address)
  const portNumber = Number(port)
  const validPort = Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535
  const ready = !!name.trim() && !!address.trim() && validPort
  // Main decides the same way; a changed address needs a new hand-over unless it is on the LAN.
  const revokesAi = !!host?.allowAi && address.trim() !== host.address && !lanAddress
  const freeMachines = machines.filter(
    (item) => !hosts.some((other) => other.id !== id && other.links.codexhost === item.id),
  )
  const freeServers = servers.filter(
    (item) => !hosts.some((other) => other.id !== id && other.links.cclink === item.id),
  )

  function changeAddress(value: string): void {
    setAddress(value)
    setTest(null)
    if (environment !== 'production') setEnvironment(isLanAddress(value) ? 'lan' : 'normal')
  }

  async function runTest(): Promise<void> {
    setTest('testing')
    setError('')
    try {
      setTest(
        await window.cclinkStudio.hosts.probe(
          // An imported host may sit behind a jump host that only the alias knows.
          imported ? { id: host!.id } : { address: address.trim(), port: portNumber },
        ),
      )
    } catch (reason) {
      setTest(null)
      setError(hostErrorText(reason))
    }
  }

  async function save(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!ready || busy) return
    setBusy(true)
    setError('')
    const resolvedLan =
      environment === 'lan'
        ? true
        : environment === 'production'
          ? host && address.trim() === host.address
            ? host.lan
            : lanAddress
          : false
    const baseInput = {
      name: name.trim(),
      address: address.trim(),
      port: portNumber,
      ...(user.trim() ? { user: user.trim() } : {}),
      auth,
      lan: resolvedLan,
      production: environment === 'production',
      note: note.trim(),
      links,
    }
    try {
      const saved = host
        ? await window.cclinkStudio.hosts.update({
            id: host.id,
            ...baseInput,
            ...(auth === 'password'
              ? clearPassword
                ? { password: null }
                : password
                  ? { password }
                  : {}
              : {}),
          })
        : await window.cclinkStudio.hosts.create({
            ...baseInput,
            ...(auth === 'password' && password ? { password } : {}),
          })
      await loadHosts()
      openHostDialog(null)
      selectHost(saved.id, saved.name)
      if (host) {
        void probeHost(saved.id)
        useToastStore.getState().show(`已保存 ${saved.name}`, 'success')
      } else
        useToastStore.getState().show(
          saved.allowAi
            ? `已添加 ${saved.name}。局域网主机默认交给 AI 使用`
            : `已添加 ${saved.name}`,
          'success',
          saved.allowAi
            ? {
                durationMs: 10_000,
                action: { label: '不交给 AI', run: () => void withdrawAi(saved.id) },
              }
            : undefined,
        )
    } catch (reason) {
      setError(hostErrorText(reason))
      setBusy(false)
    }
  }

  return (
    <HostDialog
      title={host ? '编辑 SSH 主机' : '添加 SSH 主机'}
      busy={busy}
      footer={
        <>
          <button
            type="button"
            disabled={!address.trim() || !validPort || test === 'testing' || busy}
            onClick={() => void runTest()}
          >
            {test === 'testing' ? '正在测试…' : '测试连接'}
          </button>
          <span className="hosts-dialog-buttons">
            <button type="button" disabled={busy} onClick={() => openHostDialog(null)}>
              取消
            </button>
            <button
              type="submit"
              form="hosts-edit-form"
              className="primary"
              disabled={!ready || busy}
            >
              {busy ? '正在保存…' : host ? '保存' : '保存并查看'}
            </button>
          </span>
        </>
      }
    >
      <form id="hosts-edit-form" className="hosts-form" onSubmit={(event) => void save(event)}>
        <label>
          主机名称 *
          <input
            data-autofocus
            value={name}
            maxLength={80}
            placeholder="例如：gpu-worker-02"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          主机地址 / IP *
          <input
            value={address}
            disabled={imported}
            spellCheck={false}
            placeholder="例如：192.168.1.88"
            onChange={(event) => changeAddress(event.target.value)}
          />
        </label>
        <label>
          用户名
          <input
            value={user}
            disabled={imported}
            spellCheck={false}
            placeholder="留空则用本机用户名"
            onChange={(event) => setUser(event.target.value)}
          />
        </label>
        <label>
          端口
          <input
            value={port}
            disabled={imported}
            inputMode="numeric"
            aria-invalid={!validPort}
            onChange={(event) => {
              setPort(event.target.value)
              setTest(null)
            }}
          />
        </label>
        <label>
          认证方式
          <select value={auth} onChange={(event) => setAuth(event.target.value as SshHost['auth'])}>
            <option value="key">系统 SSH 密钥（~/.ssh 默认）</option>
            <option value="password">登录密码</option>
          </select>
        </label>
        <label>
          环境标注
          <select
            value={environment}
            onChange={(event) => setEnvironment(event.target.value as Environment)}
          >
            <option value="lan">局域网（首次自动接受指纹）</option>
            <option value="normal">普通主机</option>
            <option value="production">生产主机（AI 命令逐次确认）</option>
          </select>
        </label>
        {auth === 'password' && (
          <label className="full">
            登录密码
            <input
              type="password"
              value={clearPassword ? '' : password}
              disabled={clearPassword}
              maxLength={1024}
              autoComplete="off"
              placeholder={
                clearPassword
                  ? '保存后将清除已保存密码，登录时手动输入'
                  : host?.hasPassword
                    ? '已保存，留空则不修改'
                    : '留空则每次在终端里输入'
              }
              onChange={(event) => setPassword(event.target.value)}
            />
            <small>
              保存在本机权限收紧的文件里，不写入系统钥匙串，也不会拼进命令。
              {sshpass === false && ' 本机没有 sshpass，登录时仍需手动输入密码。'}
              {host?.hasPassword && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="hosts-link"
                    onClick={() => {
                      setClearPassword((prev) => !prev)
                      setPassword('')
                    }}
                  >
                    {clearPassword ? '撤销清除' : '清除已保存密码'}
                  </button>
                </>
              )}
            </small>
          </label>
        )}
        <label className="full">
          用途备注
          <input
            value={note}
            maxLength={500}
            placeholder="帮助自己和 AI 理解这台机器"
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        {freeMachines.length > 0 && (
          <label>
            关联 CodexHost
            <select
              value={links.codexhost ?? ''}
              onChange={(event) =>
                setLinks(({ codexhost: _old, ...rest }) =>
                  event.target.value ? { ...rest, codexhost: event.target.value } : rest,
                )
              }
            >
              <option value="">不关联</option>
              {freeMachines.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {freeServers.length > 0 && (
          <label>
            关联 CCLink 设备
            <select
              value={links.cclink ?? ''}
              onChange={(event) =>
                setLinks(({ cclink: _old, ...rest }) =>
                  event.target.value ? { ...rest, cclink: event.target.value } : rest,
                )
              }
            >
              <option value="">不关联</option>
              {freeServers.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </form>
      {imported && (
        <p className="hosts-notice">
          地址、端口和用户名来自 ~/.ssh/config 的 <code>{host!.alias}</code>，请在该文件里修改。
        </p>
      )}
      {!host && address.trim() && (
        <p className={`hosts-notice ${lanAddress ? '' : 'warn'}`}>
          {environment === 'production'
            ? '生产主机不会默认交给 AI，需要保存后在概览页确认。'
            : lanAddress
              ? '识别为局域网地址，保存后默认交给 AI 使用，可随时关闭。'
              : '不是局域网地址，不会默认交给 AI，需要保存后在概览页确认。'}
        </p>
      )}
      {revokesAi && (
        <p className="hosts-notice warn">地址已改为另一台主机，保存后需要重新确认是否交给 AI。</p>
      )}
      {test && test !== 'testing' && (
        <p className={`hosts-notice ${test.reachable ? 'ok' : 'warn'}`} role="status">
          {test.message}
          {test.latencyMs !== undefined && `（${test.latencyMs} ms）`}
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

async function withdrawAi(id: string): Promise<void> {
  try {
    await window.cclinkStudio.hosts.setFlag({ id, flag: 'allowAi', value: false })
    await loadHosts()
    useToastStore.getState().show('已关闭，这台主机不会进入 AI 会话清单', 'success')
  } catch (error) {
    useToastStore.getState().show(hostErrorText(error), 'error')
  }
}
