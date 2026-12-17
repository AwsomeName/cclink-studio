import { useWorkspaceStore } from '../../stores/workspace-store'
// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { describe, it, expect, vi } from 'vitest'
import { CodexHostFileViewer, splitHitLine } from './CodexHostFileViewer'
describe('read-only search location', () => {
  it('marks only the requested one-based line and preserves the original text', () => {
    expect(splitHitLine('一\n二\n三', 2)).toEqual(['一\n', '二', '\n三'])
    expect(splitHitLine('x', 1)).toEqual(['', 'x', ''])
    expect(splitHitLine('x', 2)).toBeNull()
  })
})

it('moves an existing read-only file tab to the next chosen hit', () => {
  const workspaceRef = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'm',
    workspaceId: '/project',
    path: '/project',
  } as const
  useWorkspaceStore.getState().commitActiveWorkspace(workspaceRef)
  const file = {
    serverId: 'm',
    workspaceId: '/project',
    workspacePath: '/project',
    path: '/project/file',
  }
  const options = {
    type: 'remote-file',
    title: 'file',
    icon: '',
    workspaceRef,
    filePath: file.path,
  } as const
  for (const line of [2, 5])
    useTabStore.getState().openTab({ ...options, remoteFile: { ...file, line } })
  const tabs = useTabStore.getState().tabs.filter((tab) => tab.remoteFile?.path === file.path)
  expect(tabs).toHaveLength(1)
  expect(tabs[0]?.remoteFile?.line).toBe(5)
})

vi.mock('../../components/workbench/PdfPreview', () => ({
  PdfPreview: () => <div>pdf-component</div>,
}))
vi.mock('../../components/workbench/AltiumPreview', () => ({
  AltiumPreview: () => <div>altium-component</div>,
}))
vi.mock('../../components/workbench/GerberLayerPreview', () => ({
  GerberGeometryView: () => <div>gerber-component</div>,
}))

it.each([
  [{ kind: 'pdf', content: 'fixture' }, 'pdf-component'],
  [{ kind: 'altium', drawing: {} }, 'altium-component'],
  [{ kind: 'gerber', geometry: {} }, 'gerber-component'],
  [
    { kind: 'media', mediaKind: 'video', id: 'id', url: 'studio-remote-media://preview/id' },
    'video',
  ],
  [
    { kind: 'media', mediaKind: 'audio', id: 'id', url: 'studio-remote-media://preview/id' },
    'audio',
  ],
] as const)('dispatches a remote $kind preview', async (value, target) => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const closeMedia = vi.fn(async () => {})
  const container = document.createElement('div')
  const root = createRoot(container)
  vi.stubGlobal('cclinkStudio', {
    codexHostWorkspace: { preview: async () => ({ success: true, value }), closeMedia },
  })
  try {
    await act(async () =>
      root.render(
        <CodexHostFileViewer
          tab={{ title: 'sample', remoteFile: { path: '/w/sample' } } as Tab}
          workspaceRef={{
            kind: 'remote',
            transport: 'codexhost',
            endpointId: 'm',
            workspaceId: 'w',
            path: '/w',
          }}
        />,
      ),
    )
    if (value.kind === 'media')
      expect(container.querySelector(target)?.getAttribute('src')).toBe(value.url)
    else expect(container.textContent).toContain(target)
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
  if (value.kind === 'media') expect(closeMedia).toHaveBeenCalledWith(value.id)
})
