import { hostScope } from '@shared/hosts'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { RemoteDesktopLaunchButton } from '../remote-desktop/RemoteDesktopLaunchButton'
import { hostDesktopTarget } from '../remote-desktop/open-host-desktop'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useEffect, useRef, useState } from 'react'
import { useToastStore } from '../../components/common/Toast'
import { Toggle } from '../../components/common/Toggle'
import { useAppPageStore } from '../../stores/app-page-store'
import { copyTextToClipboard } from '../../utils/clipboard'
import { useWorkspaceOpenStore } from '../workspace-open/workspace-open-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { visitConversation } from '../agent-conversations/visit-conversation'
import { KAGGLE_HOST } from '@shared/kaggle-compute'
import { KaggleHostOverview } from './KaggleHostOverview'
import { MODAL_HOST } from '@shared/modal-compute'
import { COLAB_HOST } from '@shared/colab-compute'
import { ModalHostOverview } from './ModalHostOverview'
import { ColabHostOverview } from './ColabHostOverview'
import { AndroidHostOverview } from './AndroidHostOverview'
import { sshTarget, useHostProjects, useSelectedHostEntry, type HostEntry } from './host-entries'
import { closeHostTerminals, openCurrentHostTerminal } from './host-terminals'
import { hostErrorText, loadHosts, openHostDialog, probeHost, useHostsStore } from './hosts-store'
import { selectHost, TRANSFER_SCOPE_ID, selectTransfer } from './navigation'
import { browse } from './transfer-view'
import { HostTransferPage } from './HostTransferPage'
import './hosts.css'

const toast = useToastStore.getState().show
const settings = (section: string) => useAppPageStore.getState().openSettings(section)

/** Runs one action at a time and reports its failure next to nothing else: the shared toast. */
function useAction(): [boolean, (action: () => Promise<unknown>) => void] {
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return [
    busy,
    (action) => {
      if (busy) return
      setBusy(true)
      void action()
        .catch((error) => toast(hostErrorText(error), 'error'))
        .finally(() => {
          if (mounted.current) setBusy(false)
        })
    },
  ]
}

export function HostOverview(): React.ReactElement {
  const transfer = useHostsStore((s) => s.selectedId === TRANSFER_SCOPE_ID)
  const entry = useSelectedHostEntry()
  const loaded = useHostsStore((s) => s.snapshot !== null)
  const error = useHostsStore((s) => s.error)
  if (transfer) return <HostTransferPage />
  return (
    <main className="hosts-overview">
      {entry ? (
        <Overview key={entry.id} entry={entry} />
      ) : (
        <p role="status">{error ?? (loaded ? '这台主机暂时不在列表里。' : '正在读取主机…')}</p>
      )}
    </main>
  )
}

function Overview({ entry }: { entry: HostEntry }): React.ReactElement {
  const { ssh, sshChannel, codexhost, cclink, share } = entry
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const target = hostDesktopTarget(entry.id, ref)
  const [busy, run] = useAction()
  if (entry.id === KAGGLE_HOST) return <KaggleHostOverview busy={busy} run={run} />
  if (entry.id === MODAL_HOST) return <ModalHostOverview busy={busy} run={run} />
  if (entry.id === COLAB_HOST) return <ColabHostOverview busy={busy} run={run} />
  if (entry.android) {
    return <AndroidHostOverview entry={entry} busy={busy} run={run} />
  }
  const terminal = () => run(() => openCurrentHostTerminal())

  async function remove(): Promise<void> {
    const tabs = useTabStore.getState().tabs.filter((tab) => tab.tabScope === hostScope(entry.id))
    const terminals = tabs.filter((tab) => tab.type === 'terminal').length
    const desktops = tabs.filter((tab) => tab.type === 'remote-desktop')
    const { response } = await window.cclinkStudio.dialog.showMessageBox({
      type: 'warning',
      title: '移除主机',
      message: `从列表移除“${entry.name}”吗？`,
      detail:
        `将一并关闭这台主机的 ${terminals} 个终端和 ${desktops.length} 个远程桌面。` +
        (ssh?.hasPassword ? '已保存的密码会同时删除。' : '') +
        '不会改动 ~/.ssh/config 和远端主机。',
      buttons: ['移除', '取消'],
      defaultId: 1,
      cancelId: 1,
    })
    if (response !== 0) return
    await closeHostTerminals(entry.id)
    await window.cclinkStudio.hosts.remove(entry.id)
    for (const tab of desktops) useTabStore.getState().closeTab(tab.id)
    await loadHosts()
    selectHost('local', '本机')
    toast(`已移除 ${entry.name}`, 'success')
  }

  return (
    <>
      <header className="hosts-hero">
        <div>
          <div className="hosts-hero-title">
            <h1>{entry.name}</h1>
            <span className={`hosts-pill ${entry.status}`} role="status">
              {entry.statusText}
            </span>
            {(codexhost?.policy.production ?? ssh?.production) && (
              <span className="hosts-tag production">生产主机</span>
            )}
            {ssh?.lan && <span className="hosts-tag lan">局域网</span>}
          </div>
          <p className="hosts-muted">{ssh ? ssh.note || '未填写用途备注' : entry.subtitle}</p>
        </div>
        <div className="hosts-buttons">
          {(target || entry.local) && (
            <button type="button" className="hosts-btn primary" disabled={busy} onClick={terminal}>
              &gt;_ {target ? '打开 SSH 终端' : '打开本机终端'}
            </button>
          )}
          {(ssh || entry.local) && (
            <button
              className="hosts-btn"
              onClick={() => {
                browse('left', entry.id)
                selectTransfer()
              }}
            >
              ⇄ 文件互传
            </button>
          )}
          {target && <RemoteDesktopLaunchButton target={target} compact={false} />}
          {ssh && (
            <>
              <button
                type="button"
                className="hosts-btn"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const result = await probeHost(ssh.id)
                    if (!result) return
                    if (result.reachable) toast(result.message, 'success')
                    else toast('SSH 未连通：' + result.message, 'error')
                  })
                }
              >
                测试 SSH 连接
              </button>
              {ssh.auth === 'password' && (
                <button
                  type="button"
                  className="hosts-btn"
                  disabled={busy}
                  onClick={() => openHostDialog({ kind: 'setup-passwordless', id: ssh.id })}
                >
                  配置免密
                </button>
              )}
              <button
                type="button"
                className="hosts-btn"
                onClick={() =>
                  run(async () => {
                    await copyTextToClipboard(ssh.command)
                    toast('已复制 SSH 命令', 'success')
                  })
                }
              >
                复制命令
              </button>
              <button
                type="button"
                className="hosts-btn"
                onClick={() => openHostDialog({ kind: 'edit', id: ssh.id })}
              >
                编辑
              </button>
              <button
                type="button"
                className="hosts-btn danger"
                disabled={busy}
                onClick={() => run(remove)}
              >
                移除
              </button>
            </>
          )}
          {!ssh && (codexhost || cclink) && (
            <button
              type="button"
              className="hosts-btn"
              disabled={busy}
              onClick={() => run(() => openCurrentHostTerminal(false))}
            >
              补充 SSH 信息
            </button>
          )}
        </div>
      </header>

      {ssh && (
        <section className="hosts-card">
          <div className="hosts-line">
            <h2>
              SSH 连接通道
              <small>来源：{ssh.source === 'ssh-config' ? '~/.ssh/config' : '手工登记'}</small>
            </h2>
            {sshChannel && (
              <span className={`hosts-pill ${sshChannel.status}`}>{sshChannel.statusText}</span>
            )}
            {ssh.auth === 'key' && (
              <button
                type="button"
                className="hosts-btn"
                disabled={busy}
                onClick={() => openHostDialog({ kind: 'setup-passwordless', id: ssh.id })}
              >
                配置免密
              </button>
            )}
          </div>
          {sshChannel?.status === 'offline' && entry.status === 'online' && (
            <p className="hosts-notice warn">
              远程项目走其他通道，不受影响。SSH
              终端和文件互传暂不可用，请核对目标地址是否已变化，以及对方是否开启了远程登录。
            </p>
          )}
          <dl>
            <div>
              <dt>目标地址</dt>
              <dd>
                <code>{sshTarget(ssh)}</code>
              </dd>
            </div>
            <div>
              <dt>{ssh.alias ? '配置别名 / 认证方式' : '认证方式'}</dt>
              <dd>
                {ssh.alias && (
                  <>
                    <code>{ssh.alias}</code> ·{' '}
                  </>
                )}
                {ssh.auth === 'key'
                  ? '系统 SSH 密钥（~/.ssh）'
                  : ssh.hasPassword
                    ? '已保存的密码（经环境变量）'
                    : '密码（登录时输入）'}
              </dd>
            </div>
            <div>
              <dt>主机指纹策略</dt>
              <dd>{ssh.lan ? '首次自动接受，变化时拒绝' : '首次需在终端里确认'}</dd>
            </div>
          </dl>
          <div className="hosts-command">
            <span className="hosts-muted">终端启动命令</span>
            <code>{ssh.command}</code>
          </div>
        </section>
      )}

      {codexhost && (
        <Channel
          title="CodexHost"
          text={
            codexhost.probe?.kind === 'online'
              ? `${codexhost.probe.data.hostname} · ${codexhost.probe.data.version}`
              : '远程项目与 AI 对话，状态由 CodexHost 连接维护'
          }
          action="管理连接"
          onAction={() => settings('codexhost:' + codexhost.machine.id)}
        />
      )}
      {cclink && (
        <Channel
          title="CCLink"
          text={[
            cclink.stale ? '状态待核实' : cclink.server.status === 'online' ? '在线' : '不在线',
            cclink.server.hostname,
            cclink.server.os,
          ]
            .filter(Boolean)
            .join(' · ')}
          action="查看配对"
          onAction={() => settings('cclink:' + cclink.server.id)}
        />
      )}
      {share && (
        <Channel
          title="局域网目录共享"
          text={`${share.incoming ? '对方访问本机目录' : '本机访问对方目录'} · ${share.root}`}
          action="管理共享"
          onAction={() => settings('studio-pairing')}
        />
      )}
      {entry.local && (
        <section className="hosts-card">
          <h2>本机对外能力</h2>
          <div className="hosts-buttons">
            <button type="button" className="hosts-btn" onClick={() => settings('studio-pairing')}>
              局域网目录共享
            </button>
            <button type="button" className="hosts-btn" onClick={() => settings('codexhost')}>
              CodexHost
            </button>
            <button type="button" className="hosts-btn" onClick={() => settings('cclink')}>
              CCLink 托管
            </button>
          </div>
        </section>
      )}

      <Projects entry={entry} />
      {(ssh || codexhost) && (
        <AiProtection
          entryName={entry.name}
          ssh={ssh}
          codexhost={codexhost}
          run={run}
          busy={busy}
        />
      )}
    </>
  )
}

function Channel({
  title,
  text,
  action,
  onAction,
}: {
  title: string
  text: string
  action: string
  onAction: () => void
}): React.ReactElement {
  return (
    <section className="hosts-card">
      <div className="hosts-line">
        <h2>{title}</h2>
        <span className="hosts-muted">{text}</span>
        <button type="button" className="hosts-btn" onClick={onAction}>
          {action}
        </button>
      </div>
    </section>
  )
}

function Projects({ entry }: { entry: HostEntry }): React.ReactElement {
  const projects = useHostProjects(entry)
  const [busy, run] = useAction()
  const machine = entry.codexhost?.machine
  const server = entry.cclink?.server
  const picker = useWorkspaceOpenStore.getState
  const open = entry.local
    ? () => picker().show()
    : machine
      ? () => picker().show('codexhost', { initialMachineId: machine.id })
      : server
        ? () => picker().showRemote(server.id)
        : null
  return (
    <section className="hosts-card">
      <div className="hosts-line">
        <h2>这台主机上的项目（{projects.length}）</h2>
        {open && (
          <button type="button" className="hosts-btn" onClick={open}>
            + 打开项目
          </button>
        )}
      </div>
      {projects.length ? (
        <div className="hosts-projects">
          {projects.map((project) => (
            <button
              key={workspaceRefKey(project.ref)}
              type="button"
              disabled={busy}
              title={project.path}
              onClick={() => run(() => openWorkspaceRef(project.ref))}
            >
              <strong>{project.name}</strong>
              <code>{project.path}</code>
              <span className="hosts-muted">{project.open ? '切换到项目' : '最近用过 · 打开'}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="hosts-muted">
          {open ? '还没有打开过这台主机上的项目。' : '这台主机只登记了 SSH，没有远程项目通道。'}
        </p>
      )}
    </section>
  )
}

function AiProtection({
  entryName,
  ssh,
  codexhost,
  busy,
  run,
}: {
  entryName: string
  ssh?: HostEntry['ssh']
  codexhost?: HostEntry['codexhost']
  busy: boolean
  run: (action: () => Promise<unknown>) => void
}): React.ReactElement {
  const sshpassAvailable = useHostsStore((s) => s.snapshot?.sshpass.available) ?? true
  const setSsh = (flag: 'allowAi' | 'production', value: boolean, message: string) =>
    run(async () => {
      if (!ssh) return
      await window.cclinkStudio.hosts.setFlag({ id: ssh.id, flag, value })
      await loadHosts()
      toast(message, 'success')
    })
  const conversations = useAgentStore((s) => s.conversations)
  const usage =
    useHostsStore((s) => s.snapshot?.codexHostUsage)?.filter(
      (u) => u.machineId === codexhost?.machine.id,
    ) ?? []
  const setCodexHost = (value: boolean) =>
    run(async () => {
      if (!codexhost) return
      await window.cclinkStudio.hosts.setCodexHostFlag({
        machineId: codexhost.machine.id,
        flag: 'blockAi',
        value,
      })
      await loadHosts()
      toast(value ? '已禁止 AI 申请，已有授权已失效' : '已解除禁止 AI 申请', 'success')
    })
  const setProduction = (value: boolean) =>
    run(async () => {
      if (ssh) await window.cclinkStudio.hosts.setFlag({ id: ssh.id, flag: 'production', value })
      if (codexhost) {
        await window.cclinkStudio.hosts.setCodexHostFlag({
          machineId: codexhost.machine.id,
          flag: 'production',
          value,
        })
      }
      await loadHosts()
      toast(value ? '已标为生产主机，AI 执行将逐次确认' : '已取消生产主机标注', 'success')
    })

  const ownCodexHost = codexhost?.machine.originKind === 'loopback'
  const production = Boolean(codexhost?.policy.production ?? ssh?.production)
  const needsSshpass = Boolean(
    ssh && ssh.auth === 'password' && ssh.hasPassword && !sshpassAvailable,
  )
  const previewCommand = ssh
    ? needsSshpass
      ? ssh.command.replace(/^SSHPASS="[^"]*"\s+sshpass\s+-e\s+/, '')
      : ssh.command
    : ''
  return (
    <section className="hosts-card">
      <h2>AI 协作与安全保护</h2>
      {codexhost &&
        (ownCodexHost ? (
          <p className="hosts-muted">这是本机的 CodexHost 地址，不能跨主机委派给自己。</p>
        ) : (
          <>
            <strong>正在使用的会话（{new Set(usage.map((u) => u.conversationId)).size}）</strong>
            {usage.map((u) => (
              <div className="hosts-toggle" key={u.grantId}>
                <div>
                  <button
                    type="button"
                    className="hosts-link"
                    disabled={busy}
                    onClick={() =>
                      run(() =>
                        visitConversation(u.conversationId, { workspaceKey: u.callerPath || null }),
                      )
                    }
                  >
                    {conversations[u.conversationId]?.title || u.conversationId}
                  </button>
                  <p className="hosts-muted">
                    {u.project} · {u.source === 'full' ? '完全访问' : '本会话按次允许'}
                  </p>
                  <pre className="hosts-preview">{u.task}</pre>
                </div>
                <button
                  type="button"
                  className="hosts-btn danger"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await window.cclinkStudio.hosts.revokeUsage(u.grantId)
                      await loadHosts()
                      toast('已撤销该会话在本机的授权，远程任务未停止', 'success')
                    })
                  }
                >
                  撤销
                </button>
              </div>
            ))}
            {usage.length > 0 ? (
              <p className="hosts-notice warn">
                撤销会阻止该会话后续操作，不会停止远程任务。如需停止，请在远程会话中中断。此后即使完全访问也须重新申请。
              </p>
            ) : (
              <p className="hosts-muted">暂无有效授权。远程任务状态请在远程会话中查看。</p>
            )}
            <div className="hosts-toggle">
              <div>
                <strong>禁止 AI 申请</strong>
                <p className="hosts-muted">
                  所有权限档位均禁止使用此 CodexHost，已有授权立即失效。Studio
                  远程对话许可仍由你在远程项目中单独开启。
                </p>
              </div>
              <Toggle
                aria-label="禁止 AI 申请"
                checked={codexhost.policy.blockAi}
                disabled={busy}
                onChange={setCodexHost}
              />
            </div>
          </>
        ))}
      {ssh && (
        <div className="hosts-toggle">
          <div>
            <strong>{codexhost ? '交给 AI 使用（SSH）' : '交给 AI 使用'}</strong>
            <p className="hosts-muted">
              开启后，本机 Agent 可通过工具按需查询这台主机的 SSH
              连接方式和环境变量名，不会自动注入所有会话，也看不到密码。
            </p>
          </div>
          <Toggle
            aria-label="交给 AI 使用"
            checked={ssh.allowAi}
            disabled={busy}
            onChange={(value) =>
              value
                ? openHostDialog({ kind: 'confirm-ai', id: ssh.id })
                : setSsh('allowAi', false, '已关闭，对新的一轮对话生效')
            }
          />
        </div>
      )}
      <div className="hosts-toggle">
        <div>
          <strong>生产主机保护</strong>
          <p className="hosts-muted">
            开启后，AI 对这台主机发起跨主机委派或执行 ssh / scp / rsync
            前，每次都要你确认，完全访问档也一样。
          </p>
        </div>
        <Toggle
          aria-label="生产主机保护"
          checked={production}
          disabled={busy}
          onChange={setProduction}
        />
      </div>
      {codexhost && !ownCodexHost && (
        <div>
          <p className="hosts-muted">未授权时 AI 可见的信息</p>
          <pre className="hosts-preview">
            {'名称：' + codexhost.machine.name + '\n用途：' + (codexhost.policy.note || '未填写')}
          </pre>
        </div>
      )}
      {ssh?.allowAi && (
        <div>
          <p className="hosts-muted">AI 按需查询时会看到的信息（不含任何密码或令牌）：</p>
          <pre className="hosts-preview">
            {[
              `名称：${entryName}${production ? '（生产主机，逐次确认）' : ''}`,
              (ssh?.note || codexhost?.policy.note) &&
                `用途：${ssh?.note || codexhost?.policy.note}`,
              ssh?.allowAi && `SSH 地址：${ssh.address}`,
              ssh?.allowAi && `SSH 用法：${previewCommand}`,
              ssh?.allowAi &&
                ssh.passwordVariable &&
                !needsSshpass &&
                `密码环境变量：${ssh.passwordVariable}`,
              ssh?.allowAi && needsSshpass && '限制：本机未安装 sshpass，AI 无法自动使用已保存密码',
            ]
              .filter(Boolean)
              .join('\n')}
          </pre>
        </div>
      )}
    </section>
  )
}
