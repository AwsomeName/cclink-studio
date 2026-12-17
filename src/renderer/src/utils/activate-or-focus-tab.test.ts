import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useToastStore } from '../components/common/Toast'
import { useTabStore } from '../stores/tab-store'
import { useWorkbenchWindowStore } from '../stores/workbench-window-store'
import { activateOrFocusTab } from './activate-or-focus-tab'

const focusTabWindow = vi.fn()
const detached = { page: { tabId: 'page', hostKind: 'detached' } }

describe('activateOrFocusTab', () => {
  beforeEach(() => {
    focusTabWindow.mockReset().mockResolvedValue({ success: true, data: null })
    vi.stubGlobal('window', { cclinkStudio: { workbenchWindow: { focusTabWindow } } })
    useTabStore.setState({
      tabs: ['note', 'page'].map((id) => ({ id, type: 'browser', icon: 'B', title: id })),
      activeTabId: 'note',
    })
    useWorkbenchWindowStore.setState({ placements: {} })
  })

  it('activates a page that lives in the main window', async () => {
    await activateOrFocusTab('page')
    expect(useTabStore.getState().activeTabId).toBe('page')
    expect(focusTabWindow).not.toHaveBeenCalled()
  })

  it('focuses the window of a detached page and keeps the current tab', async () => {
    useWorkbenchWindowStore.setState({ placements: detached as never })
    await activateOrFocusTab('page')
    expect(focusTabWindow).toHaveBeenCalledWith(expect.objectContaining({ tabId: 'page' }))
    expect(useTabStore.getState().activeTabId).toBe('note')
  })

  it('tells the user when the window cannot be focused', async () => {
    const show = vi.fn()
    useToastStore.setState({ show } as never)
    focusTabWindow.mockResolvedValue({ success: false, error: { message: '窗口已关闭' } })
    useWorkbenchWindowStore.setState({ placements: detached as never })
    await activateOrFocusTab('page')
    expect(show).toHaveBeenCalledWith('无法聚焦独立窗口：窗口已关闭', 'error')
  })
})
