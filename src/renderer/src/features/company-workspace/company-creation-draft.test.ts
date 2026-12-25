import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyDraft, loadCreationDraft, saveCreationDraft } from './company-creation-draft'

describe('creation draft', () => {
  const store = new Map<string, string>()
  const setItem = vi.fn((k: string, v: string) => void store.set(k, v))
  beforeEach(() => {
    store.clear()
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem })
  })
  afterEach(() => void vi.unstubAllGlobals())

  it('restores everything per workspace', () => {
    const draft = {
      ...emptyDraft(),
      title: '标题',
      body: '# 正文',
      checked: ['csdn' as const],
      fields: { csdn: { title: 'T', summary: '', tags: ['a'] } },
      candidates: [{ id: '1', label: '角度', title: 'T', body: 'B' }],
      suggestions: { zhihu: { title: 'Z', summary: '', tags: [] } },
    }
    expect(saveCreationDraft('/a', draft)).toBe(true)
    expect(loadCreationDraft('/a')).toEqual(draft)
    expect(loadCreationDraft('/b')).toEqual(emptyDraft())
  })

  it('drops only the damaged field, never the working text', () => {
    store.set(
      'cclink.companyCreation.draft:/a',
      JSON.stringify({ body: '还在', checked: ['已下线平台'], candidates: 3 }),
    )
    expect(loadCreationDraft('/a')).toEqual({ ...emptyDraft(), body: '还在' })
    store.set('cclink.companyCreation.draft:/a', '{坏')
    expect(loadCreationDraft('/a')).toEqual(emptyDraft())
  })

  it('reports a failed write instead of pretending it was saved', () => {
    setItem.mockImplementationOnce(() => {
      throw new Error('quota')
    })
    expect(saveCreationDraft('/a', emptyDraft())).toBe(false)
  })
})
