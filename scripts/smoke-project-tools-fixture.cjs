// Only installed in the isolated Electron smoke. Git remains the real local service.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Electron loads this fixture as CommonJS.
const { ipcMain } = require('electron')
module.exports = (runtime) => {
  // This isolated fixture represents the same confirmed device as the remote status stub.
  const service = runtime.cclinkRemoteService
  if (service)
    service.canActivateWorkspace = (ref) =>
      ref.transport === 'cclink' &&
      ref.endpointId === 'smoke-agent' &&
      ref.workspaceId === 'smoke-project' &&
      online &&
      compatible
  let online = true,
    compatible = true,
    filesOnly = false,
    noPty = false,
    revision = 1
  const mock = (name, fn) => {
    ipcMain.removeHandler('remote:' + name)
    ipcMain.handle('remote:' + name, (_event, input) => fn(input))
  }
  const getStatus = (ref) => ({
    ref,
    state: online ? 'online' : 'offline',
    workspacePath: ref.path,
    compatibility: compatible ? 'compatible' : 'upgrade-required',
    capabilities: {
      file: { read: true, tree: true },
      agent: { session: !filesOnly, stream: !filesOnly },
      shell: { pty: !noPty && !filesOnly && ref.transport === 'cclink' },
    },
  })
  // The session dock otherwise calls the real service.connect() and overwrites
  // the fixture's online status with an authentication error. The conversation
  // scenario installs its own session list below.
  ipcMain.removeHandler('cclink:listSessions')
  ipcMain.handle('cclink:listSessions', () => [])
  mock('getStatus', getStatus)
  mock('readFile', ({ path }) =>
    path.endsWith('/STUDIO_HOME.md')
      ? {
          success: true,
          file: {
            path,
            complete: true,
            content:
              '# 远程项目 ' + revision + '\n\n## 开发计划\n\n### 待排期 · 远端校准\n\n- 核对设备',
          },
        }
      : { success: false, remoteError: { code: 'REMOTE_FILE_NOT_FOUND' } },
  )
  mock('listFileTree', ({ path }) => ({
    success: true,
    tree: {
      type: 'directory',
      name: 'demo',
      path,
      children: [
        {
          type: 'file',
          name: 'remote-' + revision + '.md',
          path: path + '/remote-' + revision + '.md',
        },
      ],
    },
  }))
  // Only the device boundary is simulated. Studio still activates the project,
  // checks permissions, opens its PTY and writes through the production adapter.
  const inputs = []
  return (action, ref) => {
    if (action === 'conversation') {
      if (!service?.canActivateWorkspace(ref)) throw Error('Invalid test workspace')
      const router = service.getRequestRouter()
      service.getStatus = async (target) => getStatus(target)
      mock('preview', ({ ref: target, path }) => {
        if (!service.canActivateWorkspace(target) || path !== ref.path + '/STUDIO_HOME.md')
          throw Error('Unexpected remote document')
        return {
          success: true,
          value: { kind: 'text', text: '# 远程计划\n\n远程文档正文验收', complete: true },
        }
      })
      let receive
      router.attach({
        onMessage(listener) {
          receive = listener
          return () => {
            receive = null
          }
        },
        async sendMessage(agent, message) {
          if (agent !== ref.endpointId || !online || noPty) throw Error('Unexpected device')
          if (
            message.cc_type === 'terminal_pty_open' &&
            (message.workspace_id !== ref.workspaceId || message.workspace_path !== ref.path)
          )
            throw Error('Unexpected remote project')
          if (message.cc_type === 'terminal_pty_input') {
            inputs.push({ agent, data: message.data })
            receive({
              serverId: agent,
              message: {
                ...message,
                cc_type: 'terminal_pty_output',
                workspace_id: ref.workspaceId,
                workspace_path: ref.path,
                terminal_seq: message.input_seq,
                data: ref.path + '\r\n',
              },
            })
          } else if (message.request_id) {
            receive({
              serverId: agent,
              message: {
                ...message,
                cc_type: message.cc_type + '_response',
                status: 'ok',
                terminal_seq: 0,
              },
            })
          }
        },
      })
      const session = {
        id: 'remote-smoke',
        name: '文档与命令',
        status: 'idle',
        serverId: ref.endpointId,
        workspaceId: ref.workspaceId,
        workspacePath: ref.path,
        createdAt: 1,
        updatedAt: 1,
        messageCount: 2,
        contextUsage: 0,
      }
      const messages = [
        {
          id: 'tool',
          type: 'agentTool',
          timestamp: 1,
          tool: {
            name: 'Write',
            id: 'doc',
            state: 'completed',
            input: { file_path: 'STUDIO_HOME.md', content: '# 远程计划' },
          },
        },
        {
          id: 'remote-reply',
          type: 'agentText',
          timestamp: 2,
          content:
            '打开《远程计划》或 [原文](STUDIO_HOME.md)\n\n\x60pwd\x60\n\n\x60\x60\x60sh\npwd\nls\n\x60\x60\x60',
        },
      ]
      for (const [channel, value] of [
        ['listSessions', [session]],
        ['listMessages', messages],
      ]) {
        ipcMain.removeHandler('cclink:' + channel)
        ipcMain.handle('cclink:' + channel, () => value)
      }
      return session
    }
    if (action === 'inputs') return inputs
    if (action === 'no-pty') noPty = true
    else if (action === 'change') revision++
    else if (action === 'disconnect') online = false
    else if (action === 'files-only') filesOnly = true
    else if (action === 'upgrade') compatible = false
    else if (action === 'connect') {
      online = true
      compatible = true
      filesOnly = false
      noPty = false
    } else throw Error('Unexpected fixture action')
  }
}
