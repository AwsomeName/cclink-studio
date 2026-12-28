import { dialog, type WebContents } from 'electron'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { RuntimeComponentManager } from '../runtime-components/runtime-component-manager'
import type { InboxRequest, InboxResult } from '../../shared/wechat-inbox'
import { parseInboxOutput, queryArgs, type Query } from './inbox-output'

type Lease = {
  sender: WebContents
  executable: string
  stamp: string
  abort: AbortController
  busy: number
  contacts: Set<string>
  sessions: Map<string, boolean>
  release: () => void
}

async function fingerprint(path: string): Promise<string> {
  const s = await stat(path)
  if (!s.isFile() || (s.mode & 0o6002) !== 0) throw new Error()
  await access(path, constants.X_OK)
  return [s.dev, s.ino, s.size, s.ctimeMs].join('/')
}

// Compatibility only. Inspect fixed locations without executing anything or prompting for a file.
async function existingReader(): Promise<string | undefined> {
  for (const dir of [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(homedir(), '.cargo/bin'),
    join(homedir(), '.local/bin'),
  ]) {
    try {
      const file = await realpath(join(dir, 'wx'))
      if (!/^(wx|wx-cli-again|wx-macos-(arm64|x86_64))$/.test(basename(file))) continue
      await fingerprint(file)
      return file
    } catch {
      // Missing or unsafe installations are never launched.
    }
  }
}

type Components = Pick<RuntimeComponentManager, 'listRuntimeResources' | 'acquireRuntimeResource'>
const componentId = 'wechat-readonly'
const unavailable: InboxResult = {
  kind: 'error',
  message: '当前版本没有适用于这台电脑的微信只读组件，暂时无法建立新连接。',
}

function read(lease: Lease, request: Query): Promise<InboxResult> {
  return new Promise((resolve) => {
    const child = execFile(
      lease.executable,
      queryArgs(request),
      {
        cwd: homedir(),
        shell: false,
        windowsHide: true,
        timeout: 20000,
        signal: lease.abort.signal,
        maxBuffer: 12 * 1024 * 1024,
        encoding: 'utf8',
        env: {
          HOME: homedir(),
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          LANG: 'en_US.UTF-8',
          TMPDIR: process.env.TMPDIR,
        },
      },
      (error, stdout) => {
        if (error) {
          const message = error.killed
            ? '本机查询超时，请在个人微信设置中重试。'
            : error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
              ? '查询结果过大，未显示不完整内容。'
              : '无法读取微信，请确认本机微信已登录且已有连接可用。'
          resolve({ kind: 'error', message })
          return
        }
        try {
          resolve(parseInboxOutput(request, JSON.parse(stdout)))
        } catch {
          resolve({
            kind: 'error',
            message: '微信组件返回的数据格式不兼容，请在个人微信设置中重新检查。',
          })
        }
      },
    )
    child.stdin?.end()
  })
}

const expired: InboxResult = {
  kind: 'error',
  message: '本次授权已失效，请重新连接。',
  disconnected: true,
}

// A subframe loading a preview does not replace the trusted workbench document.
function watchWorkbench(sender: WebContents, invalidate: () => void) {
  const navigate = (event: Electron.WebContentsDidStartNavigationEventParams) => {
    if (event.isMainFrame && !event.isSameDocument) invalidate()
  }
  sender.on('did-start-navigation', navigate)
  sender.once('render-process-gone', invalidate)
  sender.once('destroyed', invalidate)
  return () => {
    sender.off('did-start-navigation', navigate)
    sender.off('render-process-gone', invalidate)
    sender.off('destroyed', invalidate)
  }
}

export class InboxReader {
  private leases = new Map<string, Lease>()
  private connecting = false
  private disposed = false
  constructor(private readonly components?: Components | null) {}

  private managed() {
    return this.components
      ?.listRuntimeResources()
      .find((item) => item.componentId === componentId && item.activation === 'domain-managed')
  }

  private async inspect(): Promise<InboxResult> {
    const resource = this.managed()
    if (resource) {
      const state =
        resource.health === 'healthy'
          ? 'managed'
          : resource.health === 'damaged'
            ? 'repair'
            : 'install'
      return { kind: 'component', state }
    }
    return { kind: 'component', state: (await existingReader()) ? 'external' : 'unavailable' }
  }

  // Resolves the reader's path for the first-run guidance only. Reads the path and releases at
  // once; never launches the binary. Used by settings to show `sudo "<path>" init`.
  private async locate(): Promise<InboxResult> {
    const resource = this.managed()
    if (resource?.health === 'healthy') {
      const lease = await this.components?.acquireRuntimeResource(componentId)
      const path = lease?.files['wechat-readonly']
      lease?.release()
      if (path) return { kind: 'located', path }
    }
    const external = await existingReader()
    if (external) return { kind: 'located', path: external }
    return unavailable
  }

  dispose(): void {
    this.disposed = true
    for (const lease of this.leases.values()) lease.release()
  }

  private async connect(sender: WebContents): Promise<InboxResult> {
    if (this.connecting || this.leases.size >= 4)
      return { kind: 'error', message: '请先完成或关闭其他连接。' }
    this.connecting = true
    let releaseComponent: (() => void) | undefined
    let retained = false
    let invalidated = false
    const stopWatching = watchWorkbench(sender, () => {
      invalidated = true
    })
    try {
      const managed = this.managed()
      let executable: string | undefined
      if (managed) {
        // Only an active entry in Studio's verified read-only catalog can supply this file.
        const resource = await this.components?.acquireRuntimeResource(componentId)
        releaseComponent = resource?.release
        executable = resource?.files['wechat-readonly']
        if (!executable)
          return { kind: 'error', message: '组件校验失败或正在更新，请重新检查后重试。' }
      } else {
        executable = await existingReader()
        if (!executable) return unavailable
      }
      const stamp = await fingerprint(executable)
      if (invalidated || sender.isDestroyed() || this.disposed) return { kind: 'cancelled' }
      const result = await dialog.showMessageBox({
        type: 'question',
        title: '个人微信',
        message: '允许 Studio 本次只读访问个人微信吗？',
        detail:
          (managed
            ? 'Studio 已校验本机只读组件。'
            : '将运行本机已有的外部程序。请仅在信任此程序时允许。\n' + executable) +
          '\n\n读取好友、会话、群成员和消息。返回工作台后仅刷新会话摘要。本次授权在这台电脑上跨项目有效。在个人微信设置中断开、重载工作台、关闭窗口或退出应用后失效。',
        buttons: ['取消', '允许本次读取'],
        defaultId: 0,
        cancelId: 0,
      })
      if (result.response !== 1 || invalidated || sender.isDestroyed() || this.disposed)
        return { kind: 'cancelled' }
      const handle = randomUUID()
      const abort = new AbortController()
      const release = () => {
        if (!this.leases.delete(handle)) return
        abort.abort()
        releaseComponent?.()
        stopLeaseWatch()
      }
      this.leases.set(handle, {
        sender,
        executable,
        stamp,
        abort,
        busy: 0,
        contacts: new Set(),
        sessions: new Map(),
        release,
      })
      const stopLeaseWatch = watchWorkbench(sender, release)
      retained = true
      return { kind: 'connected', handle }
    } catch {
      return { kind: 'error', message: '微信组件不可用，请在个人微信设置中重新检查。' }
    } finally {
      stopWatching()
      if (!retained) releaseComponent?.()
      this.connecting = false
    }
  }

  async request(sender: WebContents, q: InboxRequest): Promise<InboxResult> {
    if (this.disposed || !sender?.id) return expired
    if (q.action === 'inspect') return this.inspect()
    if (q.action === 'locate') return this.locate()
    if (q.action === 'connect') return this.connect(sender)
    const lease = this.leases.get(q.handle)
    if (!lease || lease.sender !== sender) return expired
    if (q.action === 'disconnect') {
      lease.release()
      return { kind: 'closed' }
    }
    if (q.action === 'members' && !lease.sessions.get(q.id))
      return { kind: 'error', message: '请从已读取的群聊中选择。' }
    if (q.action === 'history' && !lease.contacts.has(q.id) && !lease.sessions.has(q.id))
      return { kind: 'error', message: '该会话已不在列表中，请刷新。' }
    if (lease.busy >= 4) return { kind: 'error', message: '正在读取，请稍后重试。' }
    lease.busy++
    try {
      if ((await fingerprint(lease.executable)) !== lease.stamp) {
        lease.release()
        return expired
      }
      if (lease.abort.signal.aborted) return expired
      const result = await read(lease, q)
      if (lease.abort.signal.aborted) return expired
      if (result.kind === 'sessions')
        lease.sessions = new Map(result.rows.map((s) => [s.id, s.group]))
      if (result.kind === 'contacts') lease.contacts = new Set(result.rows.map((s) => s.id))
      return result
    } catch {
      lease.release()
      return expired
    } finally {
      lease.busy--
    }
  }
}
