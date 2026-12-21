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
    revision = 1
  const mock = (name, fn) => {
    ipcMain.removeHandler('remote:' + name)
    ipcMain.handle('remote:' + name, (_event, input) => fn(input))
  }
  mock('getStatus', (ref) => ({
    ref,
    state: online ? 'online' : 'offline',
    workspacePath: ref.path,
    compatibility: compatible ? 'compatible' : 'upgrade-required',
    capabilities: {
      file: { read: true, tree: true },
      agent: { session: !filesOnly },
      shell: { pty: !filesOnly && ref.transport === 'cclink' },
    },
  }))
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
  return (action) => {
    if (action === 'change') revision++
    else if (action === 'disconnect') online = false
    else if (action === 'files-only') filesOnly = true
    else if (action === 'upgrade') compatible = false
    else if (action === 'connect') {
      online = true
      compatible = true
      filesOnly = false
    } else throw Error('Unexpected fixture action')
  }
}
