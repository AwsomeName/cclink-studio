import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useFsStore } from '../stores/fs-store'
import { resolveDraftSavePath } from './draft-save-location'

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() })
  useFsStore.setState({
    workspacePath: '/project',
    selectedPath: null,
    lastSelectedPath: null,
    tree: [
      {
        name: 'letters',
        path: '/project/letters',
        type: 'directory',
        children: [{ name: 'a.md', path: '/project/letters/a.md', type: 'file' }],
      },
    ],
  })
})

describe('resolveDraftSavePath', () => {
  it('keeps using the selected folder after the tree loses focus', () => {
    useFsStore.getState().setSelectedPath('/project/letters')
    useFsStore.getState().setSelectedPath(null)
    expect(resolveDraftSavePath('未命名.md')).toBe('/project/letters/未命名.md')
  })

  it('uses the folder containing a selected file', () => {
    useFsStore.getState().setSelectedPath('/project/letters/a.md')
    expect(resolveDraftSavePath('未命名.md')).toBe('/project/letters/未命名.md')
  })

  it('falls back to the project root without a usable selection', () => {
    expect(resolveDraftSavePath('未命名.md')).toBe('/project/未命名.md')
    useFsStore.setState({ lastSelectedPath: '/other-project/letters' })
    expect(resolveDraftSavePath('未命名.md')).toBe('/project/未命名.md')
  })

  it('leaves the directory to the system when no local project is open', () => {
    useFsStore.setState({ workspacePath: null })
    expect(resolveDraftSavePath('未命名.md')).toBe('未命名.md')
  })
})
