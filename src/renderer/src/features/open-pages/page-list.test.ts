import { describe, it, expect } from 'vitest'
import { pageList } from './page-list'
import type { Tab } from '../../types'

const tabs: Tab[] = [
  { id: 'home', type: 'workspace-home', title: '首页', icon: '' },
  {
    id: 'a',
    type: 'editor',
    title: 'readme.md',
    filePath: '/Left/readme.md',
    icon: '',
    pinned: true,
  },
  { id: 'b', type: 'editor', title: 'readme.md', filePath: '/Right/readme.md', icon: '' },
  { id: 'c', type: 'browser', title: '网页', icon: '', initialUrl: 'https://example.org/NEWS' },
]
const project = (q = '') =>
  pageList(
    tabs,
    'b',
    { right: ['a', 'b', 'c'], other: 'a', ratio: 0.5 },
    {
      c: {
        tabId: 'c',
        windowId: 'aux-1',
        workspaceKey: null,
        generation: 1,
        state: 'attached',
        active: true,
      },
    },
    [],
    q,
  )

describe('page list', () => {
  it('preserves order, omits home, keeps pins left and detached pages outside the main split', () => {
    const list = project()
    expect(list.count).toBe(3)
    expect(list.rows.map((p) => [p.tab.id, p.side, p.hint, p.detached])).toEqual([
      ['a', 'left', 'Left', false],
      ['b', 'right', 'Right', false],
      ['c', 'left', '', true],
    ])
    expect(list.groups).toMatchObject({
      split: true,
      focused: 'right',
      left: { current: { id: 'a' } },
    })
  })
  it.each([
    ['RIGHT/', ['b']],
    ['READme', ['a', 'b']],
    ['news', ['c']],
    ['missing', []],
  ])('searches %s without changing the count', (q, ids) => {
    const result = project(String(q))
    expect(result.rows.map((p) => p.tab.id)).toEqual(ids)
    expect(result.count).toBe(3)
  })
})
