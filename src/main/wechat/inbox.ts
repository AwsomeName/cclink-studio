import { dialog, type WebContents } from 'electron'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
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

async function selectExecutable(browse: boolean): Promise<string | undefined> {
  if (!browse) {
    for (const dir of [
      '/opt/homebrew/bin',
      '/usr/local/bin',
      join(homedir(), '.cargo/bin'),
      join(homedir(), '.local/bin'),
    ]) {
      try {
        return await realpath(join(dir, 'wx'))
      } catch {
        /* not installed here */
      }
    }
  }
  const selection = await dialog.showOpenDialog({
    title: '选择已完成连接的 wx-cli-again 程序',
    properties: ['openFile'],
    buttonLabel: '选择 wx',
  })
  if (selection.canceled || !selection.filePaths[0]) return
  return realpath(selection.filePaths[0])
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
            ? '本机查询超时，请检查 wx 连接后重试。'
            : error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
              ? '查询结果过大，未显示不完整内容。'
              : 'wx 查询失败。请检查所选程序及本机已有连接是否可用。'
          resolve({ kind: 'error', message })
          return
        }
        try {
          resolve(parseInboxOutput(request, JSON.parse(stdout)))
        } catch {
          resolve({
            kind: 'error',
            message: '无法识别 wx 的返回格式，请核对 wx-cli-again 版本（按 0.6.4 接入）。',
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

export class InboxReader {
  private leases = new Map<string, Lease>()
  private connecting = false
  private disposed = false
  dispose(): void {
    this.disposed = true
    for (const lease of this.leases.values()) lease.release()
  }

  private async connect(sender: WebContents, browse: boolean): Promise<InboxResult> {
    if (this.connecting || this.leases.size >= 4)
      return { kind: 'error', message: '请先完成或关闭其他连接。' }
    this.connecting = true
    try {
      const executable = await selectExecutable(browse)
      if (!executable) return { kind: 'cancelled' }
      if (!/^(wx|wx-cli-again|wx-macos-(arm64|x86_64))$/.test(basename(executable)))
        return { kind: 'error', message: '请选择 wx、wx-cli-again 或 macOS 版 wx 可执行文件。' }
      const stamp = await fingerprint(executable)
      const result = await dialog.showMessageBox({
        type: 'question',
        title: '允许本次只读查询？',
        message: '确认这是你信任的 wx-cli-again 程序',
        detail:
          executable +
          '\n\n该程序将以当前用户身份运行。Studio 只请求会话、联系人、群成员和消息，返回工作台后仍会刷新会话。点击「断开」或切换项目可停止查询。换号前请先断开。',
        buttons: ['取消', '允许本次读取'],
        defaultId: 0,
        cancelId: 0,
      })
      if (result.response !== 1 || sender.isDestroyed() || this.disposed)
        return { kind: 'cancelled' }
      const handle = randomUUID()
      const abort = new AbortController()
      const release = () => {
        if (!this.leases.delete(handle)) return
        abort.abort()
        sender.off('destroyed', release)
        sender.off('did-start-loading', release)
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
      sender.once('destroyed', release)
      sender.once('did-start-loading', release)
      return { kind: 'connected', handle }
    } catch {
      return { kind: 'error', message: '该文件不可执行或权限不安全，请重新选择已安装的 wx。' }
    } finally {
      this.connecting = false
    }
  }

  async request(sender: WebContents, q: InboxRequest): Promise<InboxResult> {
    if (this.disposed || !sender?.id) return expired
    if (q.action === 'connect') return this.connect(sender, q.browse)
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
