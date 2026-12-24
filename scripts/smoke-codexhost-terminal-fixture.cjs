/* eslint-disable @typescript-eslint/no-require-imports -- isolated Electron smoke only. */
const { dialog } = require('electron')
module.exports = (runtime) => (action, value) => {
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
