/* eslint-disable @typescript-eslint/no-require-imports -- Local login test only. */
const { webContents } = require('electron')
// During an Agent run the bridge owns the debugger. Observe only this local test form.
module.exports =
  ({ browserManager }) =>
  async (action, tabId) => {
    const id = browserManager.getViewRuntimeIdentity(tabId)?.webContentsId
    const wc = webContents.fromId(id)
    const url = new URL(wc.getURL())
    if (url.hostname !== '127.0.0.1' || url.pathname !== '/login')
      throw Error('Expected local login fixture')
    if (action === 'show')
      return wc.executeJavaScript("document.querySelector('#saved').hidden=false")
    if (action !== 'observe') throw Error('Unknown login action')
    return wc.executeJavaScript(
      "({boot:window.boot,receipts:window.receipts,draft:document.querySelector('#draft').value,loggedIn:document.cookie.includes('fixture=active')})",
    )
  }
