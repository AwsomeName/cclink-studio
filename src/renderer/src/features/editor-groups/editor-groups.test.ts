import { describe, expect, it } from 'vitest'
import type { Tab } from '../../types'
import {
  EMPTY_LAYOUT,
  focusGroup,
  followTabListChange,
  moveTabToGroup,
  resolveGroups,
  type GroupLayout,
} from './editor-groups'

const tab = (id: string, extra: Partial<Tab> = {}): Tab =>
  ({ id, type: 'file-preview', title: id, icon: '▧', ...extra }) as Tab

const home = tab('home', { type: 'workspace-home', pinned: true })
const sch = tab('sch')
const pcb = tab('pcb')
const mcu = tab('mcu')
const all = [home, sch, pcb, mcu]

describe('editor groups', () => {
  it('shows one group until a Tab sits on the right', () => {
    expect(resolveGroups(all, 'sch', undefined)).toEqual({ split: false, tabs: all })
    expect(resolveGroups(all, 'sch', EMPTY_LAYOUT).split).toBe(false)
  })

  it('focuses the group that holds the active Tab; the other keeps showing its own', () => {
    const layout: GroupLayout = { right: ['pcb'], other: 'sch', ratio: 0.4 }
    const groups = resolveGroups(all, 'pcb', layout)
    expect(groups.split && groups.focused).toBe('right')
    expect(groups.split && groups.left.current?.id).toBe('sch')
    expect(groups.split && groups.right.current?.id).toBe('pcb')
    expect(groups.split && groups.left.tabs.map((t) => t.id)).toEqual(['home', 'sch', 'mcu'])
  })

  it('keeps the project home and pinned Tabs on the left', () => {
    expect(moveTabToGroup(all, 'home', undefined, 'home', 'right')).toBeNull()
    const groups = resolveGroups(all, 'sch', { right: ['home'], other: null, ratio: 0.5 })
    expect(groups.split).toBe(false)
  })

  it('moving a Tab right opens the right group and leaves its neighbour on the left', () => {
    const moved = moveTabToGroup(all, 'pcb', undefined, 'pcb', 'right')
    expect(moved).toEqual({
      layout: { right: ['pcb'], other: 'sch', ratio: 0.5 },
      activeTabId: 'pcb',
    })
  })

  it('moving the last Tab back closes the right group', () => {
    const layout: GroupLayout = { right: ['pcb'], other: 'sch', ratio: 0.3 }
    const moved = moveTabToGroup(all, 'pcb', layout, 'pcb', 'left')
    expect(moved?.layout.right).toEqual([])
    expect(moved?.layout.ratio).toBe(0.3)
    expect(resolveGroups(all, 'pcb', moved!.layout).split).toBe(false)
  })

  it('focusing the other group swaps which Tab is active and which is remembered', () => {
    const layout: GroupLayout = { right: ['pcb'], other: 'sch', ratio: 0.5 }
    expect(focusGroup(all, 'pcb', layout, 'left')).toEqual({
      layout: { ...layout, other: 'pcb' },
      activeTabId: 'sch',
    })
    expect(focusGroup(all, 'pcb', layout, 'right')).toBeNull()
  })

  it('a Tab opened while the right group has focus joins the right group', () => {
    const layout: GroupLayout = { right: ['pcb'], other: 'sch', ratio: 0.5 }
    const next = followTabListChange(layout, {
      prevTabs: all,
      prevActiveTabId: 'pcb',
      nextTabs: [...all, tab('pdf')],
      nextActiveTabId: 'pdf',
    })
    expect(next?.layout.right).toEqual(['pcb', 'pdf'])
    expect(next?.activeTabId).toBe('pdf')
  })

  it('a project switch (many Tabs at once) does not pull Tabs into the right group', () => {
    const layout: GroupLayout = { right: ['pcb'], other: 'sch', ratio: 0.5 }
    const other = [tab('a'), tab('b')]
    const next = followTabListChange(layout, {
      prevTabs: all,
      prevActiveTabId: 'pcb',
      nextTabs: other,
      nextActiveTabId: 'a',
    })
    expect(next?.layout.right ?? layout.right).toEqual(['pcb'])
  })

  it('closing the focused Tab shows its neighbour in the same group', () => {
    const layout: GroupLayout = { right: ['pcb', 'mcu'], other: 'sch', ratio: 0.5 }
    // The Tab list picks the last Tab (sch on the left would be wrong); stay on the right.
    const next = followTabListChange(layout, {
      prevTabs: all,
      prevActiveTabId: 'mcu',
      nextTabs: [home, sch, pcb],
      nextActiveTabId: 'sch',
    })
    expect(next?.activeTabId).toBe('pcb')
    expect(next?.layout.right).toEqual(['pcb'])
  })

  it('closing the right group’s last Tab gives focus back to the left', () => {
    const layout: GroupLayout = { right: ['pcb'], other: 'sch', ratio: 0.5 }
    const next = followTabListChange(layout, {
      prevTabs: all,
      prevActiveTabId: 'pcb',
      nextTabs: [home, sch, mcu],
      nextActiveTabId: 'mcu',
    })
    expect(next?.activeTabId).toBe('sch')
    expect(resolveGroups([home, sch, mcu], 'sch', next!.layout).split).toBe(false)
  })

  it('activating a Tab of the other group remembers what the old group showed', () => {
    const layout: GroupLayout = { right: ['pcb'], other: 'sch', ratio: 0.5 }
    const next = followTabListChange(layout, {
      prevTabs: all,
      prevActiveTabId: 'pcb',
      nextTabs: all,
      nextActiveTabId: 'mcu',
    })
    expect(next?.layout.other).toBe('pcb')
    const groups = resolveGroups(all, 'mcu', next!.layout)
    expect(groups.split && groups.right.current?.id).toBe('pcb')
  })
})
