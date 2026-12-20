/* eslint-disable @typescript-eslint/no-require-imports -- Disposable Electron fixture. */
const { BrowserWindow, webContents } = require('electron')
const assert = require('node:assert/strict')
module.exports = ({ toolHost, browserManager, browserTaskRuntime, mainWindow }) => {
  const tools = toolHost.modules.get('browser')
  const sessions = new Map()
  require('electron').app.once('before-quit', () => {
    for (const token of sessions.values()) toolHost.releaseToolSession(token)
  })
  let foreground,
    foregroundBlurs = 0,
    blurs = 0
  function localView({ tabId, url }) {
    const wc = webContents.fromId(browserManager.getViewRuntimeIdentity(tabId)?.webContentsId)
    assert(wc && wc.getURL() === url && new URL(url).hostname === '127.0.0.1')
    return wc
  }
  // The Agent owns the debugger. Observe only the fixed local input.
  return async (action, arg) => {
    switch (action) {
      case 'invoke': {
        const run = arg.context.agentRunId
        if (!sessions.has(run)) sessions.set(run, toolHost.createToolSession(arg.context))
        const context = toolHost.toolSessions.get(sessions.get(run))
        assert(context?.sessionEndSignal && context.conversationId === arg.context.conversationId)
        return tools.execute('browser_' + arg.name, arg.params, context)
      }
      case 'focused':
        return webContents.getFocusedWebContents()?.id
      case 'insert':
        return webContents.getFocusedWebContents().insertText('继续')
      case 'list':
        return browserManager.listViewsForWorkspace(arg)
      case 'observe': {
        const observed = await localView(arg).executeJavaScript(
          "({url:location.href,hits:Number(document.querySelector('#b')?.dataset.hits||0),size:[innerWidth,innerHeight,visualViewport.scale],input:Array.from(document.querySelectorAll('#q'),el=>[el.value,el.selectionStart,el.selectionEnd])[0]})",
        )
        return { ...observed, attached: browserManager.isViewVisible(arg.tabId) }
      }
      case 'select': {
        const wc = localView(arg)
        wc.focus()
        await wc.executeJavaScript("document.querySelector('#q').select()")
        wc.insertText('我在前台')
        return wc.executeJavaScript("document.querySelector('#q').setSelectionRange(1,3)")
      }
      case 'compose':
        return mainWindow.webContents.debugger.sendCommand('Input.imeSetComposition', {
          text: 'zhong',
          selectionStart: 5,
          selectionEnd: 5,
        })
      case 'commit':
        return mainWindow.webContents.debugger.sendCommand('Input.insertText', { text: '中' })
      case 'front': {
        const win = new BrowserWindow({
          width: 320,
          height: 160,
          show: false,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        })
        foreground = win
        await win.loadURL('data:text/html,<textarea autofocus></textarea>')
        win.on('blur', () => foregroundBlurs++)
        win.show()
        win.focus()
        return win.id
      }
      case 'frontId':
        return BrowserWindow.getFocusedWindow()?.id
      case 'frontBlurs':
        return foregroundBlurs
      case 'destroyFront':
        return foreground.destroy()
      case 'watch':
        webContents.getFocusedWebContents().on('blur', () => blurs++)
        return
      case 'stillVisible':
        return (
          webContents.fromId(arg)?.isFocused() &&
          BrowserWindow.getFocusedWindow()?.contentView.children.some(
            (v) => v.webContents?.id === arg,
          )
        )
      case 'blurs':
        return blurs
      case 'finish':
        browserTaskRuntime.finishTask(browserTaskRuntime.getActiveTaskForConversation(arg).id)
        return
      default:
        throw Error('Unknown background fixture action')
    }
  }
}
