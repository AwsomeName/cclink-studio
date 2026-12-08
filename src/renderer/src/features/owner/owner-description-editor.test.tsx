import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { useDescriptionDrafts } from './owner-description-drafts'
import { OwnerDescriptionEditor } from './owner-description-editor'

// Server rendering normally sees Zustand's initial state. Read this test's in-memory drafts.
vi.mock('./owner-description-drafts', async (original) => {
  const mod = await original<typeof import('./owner-description-drafts')>()
  const store = mod.useDescriptionDrafts
  return {
    ...mod,
    useDescriptionDrafts: Object.assign(
      (select: (s: ReturnType<typeof store.getState>) => unknown) => select(store.getState()),
      store,
    ),
  }
})

const render = (ownerId: string) =>
  renderToStaticMarkup(<OwnerDescriptionEditor ownerId={ownerId} visible />)
afterEach(() => {
  useDescriptionDrafts.setState({ byOwner: {} })
  vi.unstubAllGlobals()
})

it('reopens the original draft and conflict for its owner and previews external Markdown as text', async () => {
  vi.stubGlobal('React', React)
  const descriptionSnapshot = vi.fn(async (id: string) => ({ content: 'base-' + id, hash: id }))
  const current = { content: '<b>external</b>', hash: 'disk' }
  const saveDescription = vi
    .fn()
    .mockResolvedValueOnce({ status: 'conflict', current })
    .mockResolvedValueOnce({ status: 'saved', hash: 'saved' })
  vi.stubGlobal('window', {
    cclinkStudio: { ownerProfiles: { descriptionSnapshot, saveDescription } },
  })
  const { load, edit, save } = useDescriptionDrafts.getState()
  await load('a')
  edit('a', 'unsaved-A')
  await load('b')
  expect(render('b')).not.toContain('unsaved-A')
  await load('a')
  expect(descriptionSnapshot).toHaveBeenCalledTimes(2)
  await save('a', 'a')
  expect(saveDescription).toHaveBeenCalledWith('a', 'unsaved-A', 'a')
  await load('a')
  const html = render('a')
  expect(html).toContain('unsaved-A')
  expect(html).toMatch(/<textarea readOnly="">[\s\S]*?&lt;b&gt;external&lt;\/b&gt;/i)
  expect(render('b')).not.toContain('外部版本（只读）')
  await save('a', 'disk')
  expect(render('a')).toContain('已保存')
  expect(render('a')).not.toContain('外部版本（只读）')
})
