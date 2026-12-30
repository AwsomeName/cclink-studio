// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentImageAttachment } from '@shared/ipc/agent'
import type { AgentMountedResource } from '../../types'
import { ComposerAttachments, FileAttachmentCard } from './composer-attachments'
import { UserMessageText } from './pasted-text-cards'
import { withMessageParts } from '@shared/message-parts'

let root: Root | null = null
let host: HTMLDivElement | null = null

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

async function render(node: React.ReactElement): Promise<HTMLDivElement> {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
  return host
}

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = null
  host = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

function sampleImage(id = 'img-1', name = 'screen.png'): AgentImageAttachment {
  return {
    id,
    name,
    mediaType: 'image/png',
    data: 'iVBORw0KGgo=',
    size: 1024,
    preparation: {
      width: 1280,
      height: 720,
      originalWidth: 1600,
      originalHeight: 900,
      originalSize: 2048,
      firstFrameOnly: false,
    },
  }
}

function sampleFile(filePath = '/tmp/报价单.pdf'): AgentMountedResource {
  const label = filePath.split('/').pop() ?? filePath
  return {
    id: `file:${filePath}`,
    kind: 'file',
    label,
    detail: filePath,
    messageOnly: true,
    ref: { type: 'file', path: filePath },
  }
}

describe('ComposerAttachments unified tray', () => {
  it('returns null when there are no attachments and no image preparation state', async () => {
    const el = await render(<ComposerAttachments />)
    expect(el.innerHTML).toBe('')
  })

  it('renders file references, pasted text, and images together in one unified tray', async () => {
    const onOpenFile = vi.fn()
    const onRemoveFile = vi.fn()
    const onRemoveText = vi.fn()
    const onRestoreText = vi.fn()
    const onRemoveImage = vi.fn()
    const file = sampleFile('/tmp/报价单.pdf')
    const img = sampleImage('img-1', 'board.png')

    const el = await render(
      <ComposerAttachments
        files={[file]}
        onOpenFile={onOpenFile}
        onRemoveFile={onRemoveFile}
        pastedText={{
          key: 'conv-1',
          files: [{ id: 1, text: 'line1\nline2' }],
          onRemove: onRemoveText,
          onRestore: onRestoreText,
        }}
        images={{
          items: [img],
          onRemove: onRemoveImage,
        }}
      />,
    )

    const tray = el.querySelector('.composer-attachments')
    expect(tray).toBeTruthy()
    expect(el.querySelector('.agent-file-attachments')).toBeNull()
    expect(el.querySelector('.agent-image-attachment-strip')).toBeNull()

    // All three attachment kinds are direct children of the single flex-wrap tray.
    const children = Array.from(tray!.children)
    expect(children.map((child) => child.className)).toEqual([
      'composer-att-file',
      'pasted-text-card',
      'agent-image-attachment',
    ])
    expect(el.querySelector('.composer-att-badge')?.textContent).toBe('PDF')

    await act(async () => el.querySelector<HTMLButtonElement>('.composer-att-open')!.click())
    expect(onOpenFile).toHaveBeenCalledWith(file)

    await act(async () => el.querySelector<HTMLButtonElement>('.composer-att-remove')!.click())
    expect(onRemoveFile).toHaveBeenCalledWith(file.id)

    await act(async () => el.querySelector<HTMLButtonElement>('.pasted-text-remove')!.click())
    expect(onRemoveText).toHaveBeenCalledWith(1)

    await act(async () => el.querySelector<HTMLButtonElement>('.agent-image-remove')!.click())
    expect(onRemoveImage).toHaveBeenCalledWith('img-1')
  })

  it('keeps image preparation status bar above the unified attachment tray', async () => {
    const cancel = vi.fn()
    const el = await render(
      <ComposerAttachments
        files={[sampleFile('/tmp/报价跟踪.csv')]}
        images={{
          items: [],
          onRemove: vi.fn(),
          preparation: { busy: true, cancel },
        }}
      />,
    )

    const shell = el.querySelector('.composer-attachments-shell')!
    expect(shell.children[0].className).toBe('agent-image-preparation')
    expect(shell.children[1].className).toBe('composer-attachments')

    await act(async () =>
      el.querySelector<HTMLButtonElement>('.agent-image-preparation button')!.click(),
    )
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('places sent message file references alongside pasted text cards above the prose', async () => {
    const onOpen = vi.fn()
    const file = sampleFile('/tmp/报价跟踪.csv')
    const longLog = Array.from({ length: 42 }, (_, idx) => `log line ${idx + 1}`).join('\n')
    const el = await render(
      <UserMessageText
        text={withMessageParts({
          body: '帮我核对这两份',
          refs: [],
          files: [{ id: 1, text: longLog }],
        })}
        leadingAttachments={<FileAttachmentCard file={file} variant="sent" onOpen={onOpen} />}
      />,
    )

    const row = el.querySelector('.pasted-text-cards')!
    expect(row.querySelector('.pasted-text-card')).toBeTruthy()
    expect(row.querySelector('.sent-file-attachment-card')).toBeTruthy()
    expect(el.querySelector('.content-text')?.textContent).toBe('帮我核对这两份')

    await act(async () =>
      row.querySelector<HTMLButtonElement>('.sent-file-attachment-card')!.click(),
    )
    expect(onOpen).toHaveBeenCalledWith(file)
  })

  it('resets image preview state when switching conversation scope', async () => {
    const img = sampleImage('img-1', 'board.png')
    await render(
      <ComposerAttachments
        images={{
          items: [img],
          onRemove: vi.fn(),
          preparation: { scope: 'conv-a', busy: false, cancel: vi.fn() },
        }}
      />,
    )

    await act(async () =>
      host!.querySelector<HTMLButtonElement>('.agent-image-preview-button')!.click(),
    )
    expect(document.querySelector('.agent-image-preview')).toBeTruthy()

    await act(async () =>
      root!.render(
        <ComposerAttachments
          images={{
            items: [],
            onRemove: vi.fn(),
            preparation: { scope: 'conv-b', busy: false, cancel: vi.fn() },
          }}
        />,
      ),
    )
    expect(document.querySelector('.agent-image-preview')).toBeNull()

    // Switching back to conv-a must not unexpectedly reopen the old preview.
    await act(async () =>
      root!.render(
        <ComposerAttachments
          images={{
            items: [img],
            onRemove: vi.fn(),
            preparation: { scope: 'conv-a', busy: false, cancel: vi.fn() },
          }}
        />,
      ),
    )
    expect(document.querySelector('.agent-image-preview')).toBeNull()
  })
})
