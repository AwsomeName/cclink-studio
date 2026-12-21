import { describe, expect, it } from 'vitest'
import {
  appendClosedBatch,
  captureClosedTabEntry,
  describeClosedEntries,
  normalizeRecentlyClosedSection,
  removeClosedEntries,
  serializeRecentlyClosed,
  MAX_CLOSED_BATCHES,
  MAX_CLOSED_ENTRIES,
  type ClosedTabBatch,
  type ClosedTabEntry,
} from './recently-closed-model'

function entry(id: string, tabType: ClosedTabEntry['tabType'] = 'browser'): ClosedTabEntry {
  return tabType === 'browser'
    ? { id, tabType, title: id, icon: '🌐', url: `https://example.com/${id}`, index: 1 }
    : { id, tabType, title: id, icon: '📄', filePath: `/ws/${id}.md`, index: 1 }
}

function batch(id: string, count: number): ClosedTabBatch {
  return {
    id,
    reason: 'close-others',
    closedAt: 1,
    activeTabIdBefore: null,
    entries: Array.from({ length: count }, (_, index) => entry(`${id}-${index}`)),
  }
}

describe('recently closed model', () => {
  it('round-trips project settings and skips ordinary settings', () => {
    const tab = {
      id: 'settings',
      type: 'settings' as const,
      title: '项目设置',
      icon: '⚙',
      workspaceRef: { kind: 'local' as const, path: '/ws' },
    }
    expect(captureClosedTabEntry(tab, 1, undefined)).toBeNull()
    const captured = captureClosedTabEntry({ ...tab, settingsSection: 'workspace' }, 1, undefined)!
    const stored = serializeRecentlyClosed([{ ...batch('settings', 0), entries: [captured] }])
    expect(normalizeRecentlyClosedSection(stored)[0].entries[0]).toMatchObject({
      tabType: 'settings',
      snapshot: { settingsSection: 'workspace' },
    })
  })

  it('keeps the newest batches within both limits', () => {
    let batches: ClosedTabBatch[] = []
    for (let index = 0; index < MAX_CLOSED_BATCHES + 5; index++) {
      batches = appendClosedBatch(batches, batch(`b${index}`, 1))
    }
    expect(batches).toHaveLength(MAX_CLOSED_BATCHES)
    expect(batches[0].id).toBe(`b${MAX_CLOSED_BATCHES + 4}`)

    batches = appendClosedBatch(batches, batch('big', MAX_CLOSED_ENTRIES - 3))
    expect(batches.reduce((sum, item) => sum + item.entries.length, 0)).toBe(MAX_CLOSED_ENTRIES)
    expect(batches[0].id).toBe('big')
  })

  it('round-trips through the persisted section and drops invalid records', () => {
    const stored = serializeRecentlyClosed([batch('a', 2), batch('b', 1)])
    const raw = JSON.parse(JSON.stringify(stored)) as { batches: unknown[] }
    raw.batches.push({ id: 'bad', reason: 'explode', closedAt: 1, entries: [] })
    ;(raw.batches[0] as ClosedTabBatch).entries.push({ id: 'x' } as ClosedTabEntry)

    const restored = normalizeRecentlyClosedSection({ version: 1, batches: raw.batches })

    expect(restored.map((item) => item.id)).toEqual(['a', 'b'])
    expect(restored[0].entries.map((item) => item.id)).toEqual(['a-0', 'a-1'])
    expect(normalizeRecentlyClosedSection({ version: 2, batches: [] })).toEqual([])
  })

  it('removes single entries and drops empty batches', () => {
    const batches = [batch('a', 2)]
    expect(removeClosedEntries(batches, 'a', ['a-0'])[0].entries.map((item) => item.id)).toEqual([
      'a-1',
    ])
    expect(removeClosedEntries(batches, 'a', ['a-0', 'a-1'])).toEqual([])
  })

  it('describes mixed batches for the undo prompt', () => {
    expect(describeClosedEntries([entry('a'), entry('b'), entry('c', 'editor')])).toBe(
      '3 个 Tab（2 个网页、1 个文件）',
    )
    expect(describeClosedEntries([entry('a'), entry('b')])).toBe('2 个网页')
  })

  it('keeps snapshots of other tab types across a restart', () => {
    const terminal: ClosedTabEntry = {
      id: 't',
      tabType: 'terminal',
      title: 'zsh',
      icon: '>',
      snapshot: { terminalRecord: undefined },
      index: 2,
    }
    const restored = normalizeRecentlyClosedSection(
      JSON.parse(
        JSON.stringify(
          serializeRecentlyClosed([
            {
              id: 'a',
              reason: 'close',
              closedAt: 1,
              activeTabIdBefore: null,
              entries: [
                terminal,
                { ...terminal, id: 'no-snapshot', snapshot: undefined },
                { ...terminal, id: 'home', tabType: 'workspace-home' },
              ],
            },
          ]),
        ),
      ),
    )
    expect(restored[0].entries.map((item) => item.id)).toEqual(['t'])
    expect(describeClosedEntries([terminal, entry('a')])).toBe('2 个 Tab（1 个网页、1 个其他 Tab）')
  })
})

it.each(['editor', 'browser'] as const)(
  'records the original HTML %s instead of the unavailable placeholder',
  (original) => {
    const captured = captureClosedTabEntry(
      {
        id: 'html',
        title: 'page.html',
        icon: '',
        filePath: '/external/page.html',
        localExternal: true,
        type: 'file-preview',
        localOriginalType: original,
        localOpenError: 'missing',
      },
      0,
      undefined,
    )
    expect(captured).toMatchObject({
      tabType: original,
      localExternal: true,
      filePath: '/external/page.html',
    })
  },
)
