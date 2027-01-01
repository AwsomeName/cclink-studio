// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
import { UploadDialog } from './UploadDialog'
import { selectUpload, useUpload } from './upload-command'
import { useWorkspaceStore } from '../../stores/workspace-store'
vi.mock('./navigation', () => ({ openDrive: vi.fn(), openDriveSettings: vi.fn() }))
it.each(['file', 'archive', 'tree'] as const)(
  'submits a pinned %s selection with explicit options',
  async (mode) => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const old = useWorkspaceStore.getState()
    const el = document.createElement('div'),
      view = createRoot(el)
    const status = { revision: 2, binding: 'work', authorized: true, email: 'account@example.test' }
    const command = vi.fn().mockResolvedValue({
      ok: true,
      status,
      source: {
        size: '123',
        stamp: 'checked',
        directory: mode !== 'file',
        archiveAvailable: mode === 'archive',
      },
    })
    const original = HTMLDialogElement.prototype.showModal
    HTMLDialogElement.prototype.showModal = vi.fn()
    try {
      useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/workspace' } })
      vi.stubGlobal('cclinkStudio', {
        cloudStorage: { command, query: vi.fn().mockResolvedValue({ ok: true, status }) },
      })
      await act(async () => {
        view.render(<UploadDialog />)
        await selectUpload('/workspace', '/workspace/file', () => true, mode !== 'file')
      })
      expect(el.textContent).toContain('123 字节')
      expect(el.querySelector('input')?.checked).toBe(mode !== 'file')
      const folder = el.querySelector<HTMLSelectElement>('select[aria-label="目录上传方式"]')
      if (mode === 'file') expect(folder).toBeNull()
      else {
        expect(folder?.value).toBe(mode)
        expect(folder?.options[0].disabled).toBe(mode === 'tree')
        if (mode === 'tree') expect(el.textContent).toContain('打包不可用')
      }
      expect(command).toHaveBeenCalledTimes(1)
      expect(command).toHaveBeenCalledWith(expect.objectContaining({ action: 'inspect' }))
      await act(async () => {
        el.querySelectorAll('footer button')[1].dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        )
      })
      expect(command).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: 'upload',
          policy: 'update',
          moveToTrash: mode !== 'file',
          ...(mode === 'file' ? {} : { folderMode: mode }),
          sourceStamp: 'checked',
          expectedBinding: 'work',
          filePath: '/workspace/file',
          revision: 2,
        }),
      )
      expect(el.querySelector('dialog')).toBeNull()
    } finally {
      await act(async () => view.unmount())
      useUpload.setState({ selection: undefined })
      useWorkspaceStore.setState(old)
      HTMLDialogElement.prototype.showModal = original
      vi.unstubAllGlobals()
    }
  },
)
