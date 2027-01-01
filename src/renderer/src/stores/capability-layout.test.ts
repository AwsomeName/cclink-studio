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
  { id: 'writing' },
  { id: 'promotion-publish', legacy: false, recommended: false },
  { id: 'data-sources', legacy: false, recommended: false },
]
const names = (list: Placement[]) => list.map((item) => item.id)
describe('workspace capabilities', () => {
  it('keeps cloud storage independent of the deployment migration', () => {
    const layout = readCapabilities({
      order: ['cloud-services', 'cloud-storage'],
      hidden: ['cloud-storage'],
    })
    expect(layout.order).toEqual(['backend-hosting', 'cloud-storage'])
    expect(
      layoutEntries(
        layout.order.map((id) => ({ id })),
        layout,
      ).others,
    ).toEqual([{ id: 'cloud-storage' }])
  })
  it('keeps the default view first through legacy hides and a subsequent reorder', () => {
    const catalog = [...entries, { id: 'default', locked: true }]
    const old = readCapabilities({
      order: ['writing', 'workspace-home', 'files', 'default'],
      hidden: ['default'],
    })
    const { pinned, movable } = layoutEntries(catalog, old)
    expect(names(pinned).slice(0, 3)).toEqual(['default', 'writing', 'files'])
    expect(names(movable)).not.toContain('default')
    const moved = moveCapability(old, pinned, 'files', 'writing')
    expect(names(layoutEntries(catalog, moved).pinned).slice(0, 3)).toEqual([
      'default',
      'files',
      'writing',
    ])
  })

  it('distinguishes old defaults, explicit hides, and fresh recommendations', () => {
    expect(names(layoutEntries(entries, defaultCapabilities()).pinned)).toEqual([
      'files',
      'handoffs',
      'writing',
    ])
    expect(names(layoutEntries(entries, readCapabilities(undefined, [])).others)).toEqual([
      'promotion-publish',
      'data-sources',
    ])
    const old = readCapabilities(undefined, ['writing', 'writing'])
    expect(old.hidden).toEqual(['writing'])
    expect(names(layoutEntries(entries, old).others)).toEqual([
      'writing',
      'promotion-publish',
      'data-sources',
    ])
    expect(readCapabilities(defaultCapabilities(), old.hidden)).toEqual(defaultCapabilities())
  })
  it('keeps handoffs locked and preserves retired and future slots without rendering them', () => {
    const layout = readCapabilities({
      visible: ['data-sources', 42, null, 'bad/name'],
      hidden: ['bots', 'handoffs'],
      order: ['files', 'future', 'handoffs', 'bots', 'writing', 'files'],
    })
    expect(layout.visible).toEqual(['data-sources'])
    const { pinned, others } = layoutEntries(entries, layout)
    expect(names(others)).toEqual(['promotion-publish'])
    const moved = moveCapability(layout, pinned, 'data-sources', 'files')
    expect(moved.order).toEqual(['data-sources', 'future', 'handoffs', 'bots', 'files', 'writing'])
    expect(names(layoutEntries(entries, moved).pinned)).toEqual([
      'data-sources',
      'handoffs',
      'files',
      'writing',
    ])
    const hidden = setCapabilityVisible(moved, 'files', false)
    expect(names(layoutEntries(entries, hidden).pinned)).toEqual([
      'data-sources',
      'handoffs',
      'writing',
    ])
    expect(
      names(layoutEntries(entries, setCapabilityVisible(hidden, 'files', true)).pinned),
    ).toEqual(['data-sources', 'handoffs', 'writing', 'files'])
    expect(layout.order).toEqual(['files', 'future', 'handoffs', 'bots', 'writing'])
  })
})

it('does not reinsert optional capabilities from order alone and restores explicit pins', () => {
  const optional = ['app-development', 'progress', 'video-creation']
  const catalog = [{ id: 'files' }, ...optional.map((id) => ({ id, recommended: false }))]
  const layout = readCapabilities({ order: ['app-development', 'files', 'progress'] })
  expect(names(layoutEntries(catalog, layout).pinned)).toEqual(['files'])
  const saved = optional.reduce((next, id) => setCapabilityVisible(next, id, true), layout)
  expect(names(layoutEntries(catalog, readCapabilities(saved)).pinned)).toEqual([
    'files',
    ...optional,
  ])
})

it('places recommended App development second without overriding the next drag or hide', () => {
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

it('merges legacy hosting placements with explicit pins taking precedence', () => {
  const next = readCapabilities({
    order: ['services', 'files', 'apps', 'cloud-services'],
    visible: ['cloud-services'],
    hidden: ['services', 'apps'],
  })
  expect(next).toEqual({
    legacy: false,
    order: ['backend-hosting', 'files', 'frontend-hosting'],
    visible: ['backend-hosting'],
    hidden: ['frontend-hosting'],
  })
  expect(readCapabilities(next)).toEqual(next)
})

it.each([
  ['terminal', 'new-terminal'],
  ['new-terminal', 'terminal'],
])('migrates terminal ids once, preferring visible %s over hidden %s', (show, hide) => {
  expect(
    readCapabilities({ visible: [show], hidden: [hide], order: [show, 'files', hide] }),
  ).toMatchObject({ visible: ['terminal'], hidden: [], order: ['terminal', 'files'] })
})
