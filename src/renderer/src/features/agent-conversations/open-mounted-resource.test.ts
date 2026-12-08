import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentMountedResource } from '../../types'
import { useFsStore } from '../../stores/fs-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useToastStore } from '../../components/common/Toast'

const reveal = vi.hoisted(() => vi.fn(async (_path: string) => {}))
vi.mock('../workspace-open/diary-files', () => ({ revealInFileTree: reveal }))

const { openMountedResource } = await import('./open-mounted-resource')

function resource(
  kind: AgentMountedResource['kind'],
  ref: Partial<AgentMountedResource['ref']> = {},
): AgentMountedResource {
  return { id: `${kind}:x`, kind, label: 'x', ref: { type: kind, ...ref } }
}

describe('openMountedResource', () => {
  beforeEach(() => {
    reveal.mockClear()
    useFsStore.setState({ workspacePath: '/ws' })
    useUIStore.setState({ activePanel: 'workspace-home', sidebarVisible: false, leftView: 'bots' })
    useToastStore.setState({ visible: false, message: '' })
  })

  it('opens the files panel and reveals a mounted folder in the tree', () => {
    openMountedResource(resource('folder', { path: '/ws/生产' }))
    const ui = useUIStore.getState()
    expect(ui.activePanel).toBe('files')
    expect(ui.sidebarVisible).toBe(true)
    expect(ui.leftView).toBe('project')
    expect(reveal).toHaveBeenCalledWith('/ws/生产')
  })

  it('reveals a mounted file in the tree', () => {
    openMountedResource(resource('file', { path: '/ws/生产/LCD.PcbDoc' }))
    expect(useUIStore.getState().activePanel).toBe('files')
    expect(reveal).toHaveBeenCalledWith('/ws/生产/LCD.PcbDoc')
  })

  it('does not jump the sidebar for a path outside the current project', () => {
    openMountedResource(resource('file', { path: '/elsewhere/a.md' }))
    expect(useUIStore.getState().sidebarVisible).toBe(false)
    expect(reveal).not.toHaveBeenCalled()
    expect(useToastStore.getState().visible).toBe(true)
  })

  it('activates the tab of an unsaved draft instead of the tree', () => {
    useTabStore.setState({
      tabs: [{ id: 'draft-1', type: 'editor', title: '未命名.md', icon: '📄' }],
      activeTabId: null,
    })
    openMountedResource(resource('file', { path: 'virtual:draft-1' }))
    expect(useTabStore.getState().activeTabId).toBe('draft-1')
    expect(reveal).not.toHaveBeenCalled()
  })

  it('activates the referenced Android device tab', () => {
    useTabStore.setState({
      tabs: [{ id: 'device-1', type: 'android', title: 'Pixel', icon: 'device' }],
      activeTabId: null,
    })
    openMountedResource(resource('android', { tabId: 'device-1' }))
    expect(useTabStore.getState().activeTabId).toBe('device-1')
  })

  it('opens the data sources panel for data resources', () => {
    openMountedResource(resource('saved-query', { sourceId: 's' }))
    expect(useUIStore.getState().activePanel).toBe('data-sources')
    expect(useUIStore.getState().sidebarVisible).toBe(true)
  })
})
