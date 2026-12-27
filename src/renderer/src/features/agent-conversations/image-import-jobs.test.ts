import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cancelImageImport,
  imageImportBlockReason,
  startImageImport,
  useImageImportJobs,
} from './image-import-jobs'
import type { ImageAttachmentImportResult } from './image-attachments'
import type { AgentImageAttachment } from '@shared/ipc/agent'

const picture = (id: string): AgentImageAttachment => ({
  id,
  name: `${id}.png`,
  mediaType: 'image/png',
  data: 'AQID',
  size: 3,
})

afterEach(() => {
  for (const scope of Object.keys(useImageImportJobs.getState().jobs)) cancelImageImport(scope)
})

describe('conversation-scoped image preparation', () => {
  it('registers and starts capture synchronously behind a paste, reserving the final slot', async () => {
    const images = [picture('a'), picture('b'), picture('c')]
    const get = () => images
    const add = (next: AgentImageAttachment[]) => images.push(...next)
    let finish!: () => void
    const paste = startImageImport('a', [new File([], 'paste')], get, add, async () => {
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      return { attachments: [picture('paste')], errors: [] }
    })
    const acquire = vi.fn(async () => {
      expect(useImageImportJobs.getState().jobs.a).toMatchObject({ busy: true, pending: 2 })
      return new File(['png'], 'shot.png')
    })
    const shot = startImageImport('a', acquire, get, add, async (files) => {
      expect(Array.from(files).map((file) => file.name)).toEqual(['shot.png'])
      return { attachments: [picture('shot')], errors: [] }
    })
    expect(acquire).toHaveBeenCalledOnce()
    expect(await startImageImport('a', acquire, get, add)).toBe(0)
    expect(acquire).toHaveBeenCalledOnce()
    finish()
    expect(await Promise.all([paste, shot])).toEqual([1, 1])
    expect(images.map((image) => image.id)).toEqual(['a', 'b', 'c', 'paste', 'shot'])
    expect(await startImageImport('a', acquire, get, add)).toBe(0)
    expect(acquire).toHaveBeenCalledOnce()
    expect(useImageImportJobs.getState().jobs.a.error).toContain('最多发送 5 张')
  })

  it('handles early capture rejection while an older batch is still decoding', async () => {
    const images: AgentImageAttachment[] = []
    const get = () => images
    const add = (next: AgentImageAttachment[]) => images.push(...next)
    let finish!: () => void
    const paste = startImageImport('a', [], get, add, async () => {
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      return { attachments: [picture('paste')], errors: [] }
    })
    const shot = startImageImport(
      'a',
      async () => {
        throw Error('截图失败')
      },
      get,
      add,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    finish()
    expect(await Promise.all([paste, shot])).toEqual([1, 0])
    expect(images).toEqual([picture('paste')])
    expect(useImageImportJobs.getState().jobs.a).toMatchObject({
      busy: false,
      error: '截图失败',
      pending: 0,
    })
  })

  it('blocks sending until all batches settle and cancels queued imports', async () => {
    let finish!: (result: ImageAttachmentImportResult) => void
    const accept = vi.fn()
    const importer = vi.fn(
      () =>
        new Promise<ImageAttachmentImportResult>((resolve) => {
          finish = resolve
        }),
    )
    startImageImport('local:a', [], () => [], accept, importer)
    await Promise.resolve()
    expect(imageImportBlockReason('local:a')).toContain('正在处理')
    expect(imageImportBlockReason('local:b')).toBeNull()
    const queued = startImageImport('local:a', [], () => [], accept, importer)
    expect(useImageImportJobs.getState().jobs['local:a'].pending).toBe(2)
    cancelImageImport('local:a')
    finish({ attachments: [], errors: [] })
    await Promise.resolve()
    expect(await queued).toBe(0)
    expect(importer).toHaveBeenCalledOnce()
    expect(accept).not.toHaveBeenCalled()
    expect(imageImportBlockReason('local:a')).toBeNull()
  })

  it('keeps partial failures visible until the user acknowledges the remaining attachments', async () => {
    startImageImport(
      'remote:a',
      [],
      () => [],
      vi.fn(),
      async () => ({
        attachments: [],
        errors: ['broken.png：图片损坏'],
      }),
    )
    await vi.waitFor(() => expect(useImageImportJobs.getState().jobs['remote:a'].busy).toBe(false))
    expect(useImageImportJobs.getState().jobs['remote:a'].error).toContain('broken.png')
    expect(imageImportBlockReason('remote:a')).toContain('未添加')
    startImageImport(
      'remote:a',
      [],
      () => [],
      vi.fn(),
      async () => ({ attachments: [], errors: [] }),
    )
    await vi.waitFor(() => expect(useImageImportJobs.getState().jobs['remote:a'].busy).toBe(false))
    expect(useImageImportJobs.getState().jobs['remote:a'].error).toContain('broken.png')
    cancelImageImport('remote:a')
    expect(imageImportBlockReason('remote:a')).toBeNull()
  })

  it('commits pastes in order and bounds the number of pending images', async () => {
    const images: AgentImageAttachment[] = []
    const slots: number[] = []
    const enqueue = (id: string) =>
      startImageImport(
        'local:a',
        [new File(['abc'], id)],
        () => images,
        (added) => images.push(...added),
        async (_, available) => {
          slots.push(available!)
          return { attachments: [picture(id)], errors: [] }
        },
      )
    expect(await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map(enqueue))).toEqual([
      1, 1, 1, 1, 1, 0,
    ])
    expect(slots).toEqual([5, 4, 3, 2, 1])
    expect(images.map((image) => image.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(useImageImportJobs.getState().jobs['local:a'].error).toContain('最多发送 5 张')
  })

  it('reports images that no longer fit after a failed Run restores a draft during processing', async () => {
    let images: AgentImageAttachment[] = []
    let finish!: (result: ImageAttachmentImportResult) => void
    const accept = vi.fn((added: AgentImageAttachment[]) => {
      images.push(...added)
    })
    startImageImport(
      'local:a',
      [],
      () => images,
      accept,
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await Promise.resolve()
    images = [0, 1, 2, 3].map((i) => picture(`restored-${i}`))
    finish({ attachments: [picture('new-1'), picture('new-2')], errors: [] })
    await vi.waitFor(() => expect(useImageImportJobs.getState().jobs['local:a'].busy).toBe(false))
    expect(images).toHaveLength(5)
    expect(accept).toHaveBeenCalledWith([picture('new-1')])
    expect(useImageImportJobs.getState().jobs['local:a'].error).toContain('new-2.png')
  })

  it('does not resurrect a cancelled job if accepting results changes the active surface', async () => {
    startImageImport(
      'local:a',
      [],
      () => [],
      () => cancelImageImport('local:a'),
      async () => ({ attachments: [picture('good')], errors: ['bad.png'] }),
    )
    await vi.waitFor(() => expect(useImageImportJobs.getState().jobs['local:a']).toBeUndefined())
  })

  it('cleans state before abort listeners start a replacement job', () => {
    startImageImport(
      'local:a',
      [],
      () => [],
      vi.fn(),
      () => new Promise(() => {}),
    )
    const oldJob = useImageImportJobs.getState().jobs['local:a']
    oldJob.controller.signal.addEventListener('abort', () => {
      startImageImport(
        'local:a',
        [],
        () => [],
        vi.fn(),
        () => new Promise(() => {}),
      )
    })
    cancelImageImport('local:a')
    expect(useImageImportJobs.getState().jobs['local:a'].id).not.toBe(oldJob.id)
  })

  it('surfaces synchronous preparation failures instead of leaving a busy job', async () => {
    startImageImport(
      'local:a',
      [],
      () => [],
      vi.fn(),
      () => {
        throw new Error('无法启动')
      },
    )
    await vi.waitFor(() => expect(useImageImportJobs.getState().jobs['local:a'].busy).toBe(false))
    expect(useImageImportJobs.getState().jobs['local:a'].error).toContain('无法启动')
  })
})
