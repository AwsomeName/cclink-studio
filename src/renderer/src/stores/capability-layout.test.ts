import { describe, expect, it } from 'vitest'
import {
  defaultCapabilities,
  layoutEntries,
  moveCapability,
  readCapabilities,
  setCapabilityVisible,
  type Placement,
} from './capability-layout'

const entries: Placement[] = [
  { id: 'files' },
  { id: 'handoffs', locked: true },
  { id: 'bots', locked: true },
  { id: 'writing' },
  { id: 'article-publishing', recommended: false },
  { id: 'data-sources', legacy: false, recommended: false },
]
const names = (list: Placement[]) => list.map((item) => item.id)
describe('workspace capabilities', () => {
  it('distinguishes old defaults, explicit hides, and fresh recommendations', () => {
    expect(names(layoutEntries(entries, defaultCapabilities()).pinned)).toEqual([
      'files',
      'handoffs',
      'bots',
      'writing',
    ])
    expect(names(layoutEntries(entries, readCapabilities(undefined, [])).others)).toEqual([
      'data-sources',
    ])
    const old = readCapabilities(undefined, ['writing', 'writing'])
    expect(old.hidden).toEqual(['writing'])
    expect(names(layoutEntries(entries, old).others)).toEqual(['writing', 'data-sources'])
    expect(readCapabilities(defaultCapabilities(), old.hidden)).toEqual(defaultCapabilities())
  })
  it('keeps direct actions locked and ignores malformed keys without losing future slots', () => {
    const layout = readCapabilities({
      visible: ['data-sources', 42, null, 'bad/name'],
      hidden: ['bots', 'handoffs'],
      order: ['files', 'future', 'handoffs', 'bots', 'writing', 'files'],
    })
    expect(layout.visible).toEqual(['data-sources'])
    const { pinned } = layoutEntries(entries, layout)
    const moved = moveCapability(layout, pinned, 'data-sources', 'files')
    expect(moved.order).toEqual(['data-sources', 'future', 'handoffs', 'bots', 'files', 'writing'])
    expect(names(layoutEntries(entries, moved).pinned)).toEqual([
      'data-sources',
      'handoffs',
      'bots',
      'files',
      'writing',
    ])
    const hidden = setCapabilityVisible(moved, 'files', false)
    expect(names(layoutEntries(entries, hidden).pinned)).toEqual([
      'data-sources',
      'handoffs',
      'bots',
      'writing',
    ])
    expect(
      names(layoutEntries(entries, setCapabilityVisible(hidden, 'files', true)).pinned),
    ).toEqual(['data-sources', 'handoffs', 'bots', 'writing', 'files'])
    expect(layout.order).toEqual(['files', 'future', 'handoffs', 'bots', 'writing'])
  })
})

it('pins App development second in an existing project without overriding the next drag or hide', () => {
  const id = 'app-development'
  const catalog = ['workspace-home', id, 'files', 'progress'].map((id) => ({ id }))
  const legacy = readCapabilities({ order: ['workspace-home', 'progress', 'files'] })
  const { pinned } = layoutEntries(catalog, legacy)
  expect(names(pinned)).toEqual(['workspace-home', id, 'progress', 'files'])
  const saved = moveCapability(legacy, pinned, id, 'files')
  expect(names(layoutEntries(catalog, readCapabilities(saved)).pinned)).toEqual([
    'workspace-home',
    'progress',
    'files',
    id,
  ])
  expect(names(layoutEntries(catalog, setCapabilityVisible(saved, id, false)).others)).toEqual([id])
  expect(
    names(
      layoutEntries(
        catalog.filter((x) => x.id !== id),
        saved,
      ).pinned,
    ),
  ).toEqual(['workspace-home', 'progress', 'files'])
})
