import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useAppPageStore } from '../../stores/app-page-store'
import { useFsStore } from '../../stores/fs-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { openRecordingLocation } from './recording-location'

const folder = { name: '录屏', path: '/a/录屏', type: 'directory' as const }
const clip = {
  phase: 'saved' as const,
  id: 'recording-id',
  fileName: 'clip.mp4',
  workspacePath: '/a',
  speed: 1 as const,
  elapsedMs: 1000,
  frames: 30,
}

describe('recording sidebar', () => {
  const readDir = vi.fn()
  const recording = vi.fn()
  beforeEach(() => {
    vi.stubGlobal('window', { cclinkStudio: { fs: { readDir }, window: { recording } } })
    readDir.mockReset().mockResolvedValueOnce([folder]).mockResolvedValue([])
    recording.mockReset().mockResolvedValue(clip)
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/a'), generation: 1 })
    useOpenProjectsStore.setState({ openProjectPaths: ['/a'] })
    useFsStore.setState({
      workspacePath: '/a',
      tree: [],
      expandedPaths: [],
      selectedPath: null,
      selectionRevision: 0,
    })
    useUIStore.setState({ sidebarVisible: false })
    useAppPageStore.getState().openSettings()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('returns from settings and expands an existing empty folder without a saved session', async () => {
    await openRecordingLocation('/a')
    expect(useAppPageStore.getState().page).toBe('workbench')
    expect(useUIStore.getState()).toMatchObject({ sidebarVisible: true, activePanel: 'files' })
    expect(useFsStore.getState()).toMatchObject({
      selectedPath: folder.path,
      expandedPaths: [folder.path],
    })
    expect(recording).not.toHaveBeenCalled()
  })

  it('does not follow or request access to a linked folder', async () => {
    readDir.mockReset().mockResolvedValue([{ ...folder, symbolicLink: { target: '/b' } }])
    await expect(openRecordingLocation('/a')).rejects.toThrow('普通文件夹')
    expect(readDir).toHaveBeenCalledTimes(1)
    expect(useUIStore.getState().sidebarVisible).toBe(false)
  })

  it('renews a same-folder reveal even when neither path nor tree changes', async () => {
    readDir.mockReset().mockImplementation(async (path) => (path === '/a' ? [folder] : []))
    await openRecordingLocation('/a')
    const first = useFsStore.getState()
    await openRecordingLocation('/a')
    const second = useFsStore.getState()
    expect(second.tree).toBe(first.tree)
    expect(second.selectedPath).toBe(first.selectedPath)
    expect(second.selectionRevision).toBeGreaterThan(first.selectionRevision)
    second.hydrateFromWorkspaceState({ selectedPath: folder.path, expandedPaths: [folder.path] })
    expect(useFsStore.getState().selectionRevision).toBe(0)
  })

  it('rejects a vanished directory and leaves the previous selection in place', async () => {
    useFsStore.getState().setSelectedPath('/a/notes.md')
    readDir.mockReset().mockResolvedValue([])
    await expect(openRecordingLocation('/a')).rejects.toThrow('目录不存在')
    expect(useFsStore.getState().selectedPath).toBe('/a/notes.md')
    expect(useAppPageStore.getState().page).toBe('settings')
  })

  it('rejects a different saved session before switching to the original workspace', async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/b') })
    recording.mockResolvedValueOnce({ ...clip, id: 'new-session' })
    await expect(openRecordingLocation(clip)).rejects.toThrow('结果已更新')
    expect(readDir).not.toHaveBeenCalled()
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(localWorkspaceRef('/b'))
  })

  it('does not reopen a closed workspace', async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/b') })
    useOpenProjectsStore.setState({ openProjectPaths: ['/b'] })
    await expect(openRecordingLocation(clip)).rejects.toThrow('项目已关闭')
    expect(readDir).not.toHaveBeenCalled()
  })

  it('discards a pending selection after switching away and back to the same path', async () => {
    readDir.mockResolvedValue([{ name: clip.fileName, path: '/a/录屏/clip.mp4', type: 'file' }])
    recording.mockImplementationOnce(async () => {
      useWorkspaceStore.setState({ generation: 3 })
      return clip
    })
    await expect(openRecordingLocation(clip)).rejects.toThrow('项目已改变')
    expect(useFsStore.getState().selectedPath).toBeNull()
    expect(useUIStore.getState().sidebarVisible).toBe(false)
  })
})
