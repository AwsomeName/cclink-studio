import { editHistory } from '../runtime/composer-edit'
import {
  Menu,
  MenuItem,
  app,
  webContents,
  type BrowserWindow,
  type MenuItemConstructorOptions,
} from 'electron'
import { windowIpcEvents, type MenuCommandId, type MenuKeys } from '../../shared/ipc/window'

// Do not register duplicate native accelerators. Keyboard input is owned by the
// renderer router or BrowserManager. Keep the system text responder chain intact.
export function installMacCommandMenu(win: BrowserWindow): (keys: MenuKeys) => void {
  if (process.platform !== 'darwin') return () => {}
  const previous = Menu.getApplicationMenu()
  let current: Menu | null = null
  const update = (keys: MenuKeys) => {
    const item = (id: MenuCommandId, label: string): MenuItemConstructorOptions => ({
      label: keys[id] ? label + '　' + keys[id] : label,
      click: () => {
        if (!win.isDestroyed() && win.isFocused())
          win.webContents.send(windowIpcEvents.menuCommand, id)
      },
    })
    const separator: MenuItemConstructorOptions = { type: 'separator' }
    // Preserve Electron's platform editing roles, including the Speech submenu.
    // A native selectAll accelerator would bypass the rich editor's selection steps.
    const edit = new MenuItem({ role: 'editMenu' })
    const editItems = edit.submenu?.items.map((entry): MenuItemConstructorOptions => {
      const role = entry.role?.toLowerCase()
      if (role === 'undo' || role === 'redo')
        return {
          label: entry.label + (role === 'undo' ? '　⌘Z' : '　⇧⌘Z'),
          click: () => {
            if (win.isDestroyed() || !win.isFocused()) return
            const focused = webContents.getFocusedWebContents()
            if (focused === win.webContents) editHistory(focused, role)
            else focused?.[role]()
          },
        }
      if (entry.role?.toLowerCase() === 'selectall') {
        return {
          label: '全选　⌘A',
          click: () => {
            if (win.isDestroyed() || !win.isFocused()) return
            const focused = webContents.getFocusedWebContents()
            if (focused === win.webContents)
              win.webContents.send(windowIpcEvents.menuCommand, 'editor.selectAll')
            else focused?.selectAll()
          },
        }
      }
      return {
        type: entry.type,
        role: entry.role,
        label: entry.label,
        submenu: entry.submenu ?? undefined,
      }
    })
    current = Menu.buildFromTemplate([
      { role: 'appMenu' },
      {
        label: '文件',
        submenu: [
          item('agent.newConversation', '新建项目会话'),
          item('workbench.newTab', '新建标签'),
          item('editor.newMarkdown', '新建 Markdown'),
          item('terminal.newTab', '新建终端'),
          separator,
          item('file.openLocal', '打开文件…'),
          item('folder.browseLocal', '打开文件夹…'),
          separator,
          item('workbench.save', '保存'),
          item('workbench.saveAs', '另存为…'),
          separator,
          item('workbench.closeTab', '关闭当前标签'),
          item('workbench.reopenClosedTab', '重新打开关闭的标签'),
          separator,
          item('settings.open', 'Studio 设置…'),
          item('preferences.openKeybindings', '快捷键…'),
        ],
      },
      { role: 'editMenu', submenu: editItems },
      {
        label: '显示',
        submenu: [
          item('workbench.showCommands', '命令面板'),
          item('workbench.find', '查找当前内容'),
          separator,
          item('view.zoomIn', '放大界面'),
          item('view.zoomOut', '缩小界面'),
          item('view.zoomReset', '还原界面缩放'),
          item('view.toggleFullscreen', '切换全屏'),
          separator,
          item('window.toggleDevtools', '切换开发者工具'),
        ],
      },
      {
        label: '网页',
        submenu: [
          item('browser.reload', '刷新当前网页'),
          item('browser.zoomIn', '放大网页'),
          item('browser.zoomOut', '缩小网页'),
          item('browser.zoomReset', '网页恢复 100%'),
        ],
      },
      { role: 'windowMenu' },
      { role: 'help' },
    ])
    if (win.isFocused()) Menu.setApplicationMenu(current)
  }
  const focus = (_event: Electron.Event, focused: BrowserWindow) =>
    Menu.setApplicationMenu(focused === win ? current : previous)
  app.on('browser-window-focus', focus)
  win.once('closed', () => {
    app.removeListener('browser-window-focus', focus)
    if (Menu.getApplicationMenu() === current) Menu.setApplicationMenu(previous)
  })
  update({})
  return update
}
