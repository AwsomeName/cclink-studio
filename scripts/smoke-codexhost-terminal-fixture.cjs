/* eslint-disable @typescript-eslint/no-require-imports -- isolated Electron smoke only. */
const { dialog } = require('electron')
module.exports = (runtime) => {
  let reached, release
  return (action, value) => {
    // Hold only one environment request, after a real draft exists. Cleanup, opening
    // the shell and all other traffic still go to the isolated Host.
    if (action === 'hold-environment') {
      const provider = runtime.codexHostRemoteProvider
      const original = provider.terminalConnection
      reached = Promise.withResolvers()
      release = Promise.withResolvers()
      provider.terminalConnection = async function (ref) {
        provider.terminalConnection = original
        const connection = await original.call(this, ref)
        const request = connection.fetchImpl ?? fetch
        connection.fetchImpl = async (url, options) => {
          if (new URL(url).pathname === '/api/terminal/environment') {
            reached.resolve(true)
            const signal = options.signal
            const cancel = () => release.resolve('cancel')
            signal.addEventListener('abort', cancel, { once: true })
            try {
              const outcome = await release.promise
              signal.throwIfAborted()
              if (outcome === 'fail') throw Error('Simulated environment failure')
            } finally {
              signal.removeEventListener('abort', cancel)
            }
          }
          return request(url, options)
        }
        return connection
      }
      return true
    }
    if (action === 'environment-pending') return reached.promise
    if (action === 'fail-environment') {
      release.resolve('fail')
      return true
    }
    if (action === 'disconnect' && value) {
      // Exercise the same WebSocket teardown as a route change.
      runtime.terminalExecutionAdapter.invalidateCodexHost(value)
      return true
    }
    if (action === 'confirm' && ['终止并关闭', '关闭视图'].includes(value)) {
      // Answer only the expected native prompt once. All tab and IPC logic stays live.
      const original = dialog.showMessageBox
      dialog.showMessageBox = async (win, options) => {
        dialog.showMessageBox = original
        if (
          win !== runtime.mainWindow ||
          options.title !== '关闭远程 Terminal' ||
          options.buttons[0] !== value
        )
          throw Error('Unexpected terminal close prompt')
        return { response: 0 }
      }
      return true
    }
    throw Error('Unknown terminal fixture action')
  }
}
