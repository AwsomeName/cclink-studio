import { macKeyboard, macShortcut } from '@shared/keybindings'
import type { Command } from '../../stores/command-store'
import { useBrowserStore } from '../../stores/browser-store'
import { useTabStore } from '../../stores/tab-store'
import { useBrowserAddressBarStore } from '../../features/browser/browser-address-bar-store'

export function createBrowserCommands(): Command[] {
  const mac = macKeyboard()
  const navigation: Command[] = []
  if (mac) {
    for (const [id, label, code, method] of [
      ['browser.reload', '刷新当前网页', 'KeyR', 'reload'],
      ['browser.back', '网页后退', 'BracketLeft', 'goBack'],
      ['browser.forward', '网页前进', 'BracketRight', 'goForward'],
      ['browser.zoomReset', '网页恢复 100%', 'Digit0', 'resetZoom'],
    ] as const) {
      navigation.push({
        id,
        label,
        category: '浏览器',
        ...macShortcut('browser', { code, modifiers: ['primary'] }),
        enabled: () => {
          const tab = useTabStore.getState().getActiveTab()
          if (tab?.type !== 'browser') return { enabled: false, reason: '请先打开网页' }
          const page = useBrowserStore.getState().tabs[tab.id]
          if (!page?.ready) return { enabled: false, reason: '当前网页尚未就绪' }
          if (method !== 'resetZoom' && page.addressDraft)
            return { enabled: false, reason: '请先确认或取消正在编辑的网址' }
          const state = useBrowserAddressBarStore.getState().pages[tab.id]
          if (method === 'goBack' && !(state?.canGoBack ?? page.historyIndex > 0))
            return { enabled: false, reason: '没有上一页' }
          if (
            method === 'goForward' &&
            !(state?.canGoForward ?? page.historyIndex < page.history.length - 1)
          )
            return { enabled: false, reason: '没有下一页' }
          return true
        },
        action: () => {
          const tab = useTabStore.getState().getActiveTab()
          if (tab?.type === 'browser') return window.cclinkStudio.browser[method](tab.id)
        },
      })
    }
  }
  return [
    ...navigation,
    {
      id: 'browser.navigate',
      label: '聚焦地址栏',
      category: '浏览器',
      configurable: true,
      shortcutPolicy: {
        scope: 'browser',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'KeyL', modifiers: ['primary'] }],
      },
      action: () => {
        const tab = useTabStore.getState().getActiveTab()
        if (tab?.type === 'browser') useBrowserAddressBarStore.getState().startEditing(tab.id)
        void window.cclinkStudio.window.focusRenderer()
        // 紧凑模式下网址输入框刚从网站名展开，等这一帧布局完成再聚焦。
        requestAnimationFrame(() => {
          if (useTabStore.getState().activeTabId !== tab?.id) return
          const input = document.querySelector(
            '.editor-group.focused .url-input',
          ) as HTMLInputElement | null
          input?.focus()
          input?.select()
        })
      },
    },
    {
      id: 'browser.zoomIn',
      label: '放大浏览器',
      category: '浏览器',
      configurable: true,
      shortcutPolicy: {
        scope: 'browser',
        inputPolicy: 'allow',
        defaultBindings: mac
          ? [
              { code: 'Equal', modifiers: ['primary'] },
              { code: 'Equal', modifiers: ['primary', 'shift'] },
            ]
          : [{ code: 'Equal', modifiers: ['primary'] }],
      },
      action: () => {
        const tab = useTabStore.getState().getActiveTab()
        if (tab?.type === 'browser') window.cclinkStudio.browser.zoomIn(tab.id)
      },
    },
    {
      id: 'browser.zoomOut',
      label: '缩小浏览器',
      category: '浏览器',
      configurable: true,
      shortcutPolicy: {
        scope: 'browser',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'Minus', modifiers: ['primary'] }],
      },
      action: () => {
        const tab = useTabStore.getState().getActiveTab()
        if (tab?.type === 'browser') window.cclinkStudio.browser.zoomOut(tab.id)
      },
    },
    {
      id: 'browser.toggleDeviceMode',
      label: '切换设备模式（桌面/移动）',
      category: '浏览器',
      action: () => {
        const tab = useTabStore.getState().getActiveTab()
        if (tab?.type !== 'browser') return
        const viewMode = useBrowserStore.getState().tabs[tab.id]?.viewMode
        if (viewMode)
          window.cclinkStudio.browser.setDeviceMode(
            tab.id,
            viewMode === 'desktop' ? 'mobile' : 'desktop',
          )
      },
    },
  ]
}
