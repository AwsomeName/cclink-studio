import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useToastStore } from '../../components/common/Toast'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  extractIndexableRootsFromResources,
  resetAltiumPartIndexForTests,
} from './altium-part-index'
import type { PartCandidate } from './altium-part-matcher'
import {
  PENDING_LOCATE_TTL_MS,
  cancelPendingAltiumLocateIntent,
  consumePendingAltiumLocateIntent,
  getPendingAltiumLocateIntent,
  navigateToAltiumPart,
  resetAltiumPartNavigationForTests,
  stagePendingAltiumLocateIntent,
} from './altium-part-navigation'

const CANDIDATE_POWER: PartCandidate = {
  designator: 'U6',
  comment: 'EA3059C',
  side: 'unknown',
  path: '/ws/power_audio.SchDoc',
  fileName: 'power_audio.SchDoc',
  documentKind: 'schematic',
  isOpenTab: false,
  isDirectlyMountedFile: true,
}

describe('altium-part-navigation pending locate intent lifecycle', () => {
  beforeEach(() => {
    resetAltiumPartNavigationForTests()
    resetAltiumPartIndexForTests()
    useToastStore.getState().dismiss()
    useWorkspaceStore.setState({
      activeWorkspaceRef: { kind: 'local', path: '/ws' },
    })
    useTabStore.setState({ tabs: [], activeTabId: null })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    resetAltiumPartNavigationForTests()
  })

  it('overwrites older pending intents with an incremented requestId and expires after 10s TTL', () => {
    const first = stagePendingAltiumLocateIntent({
      workspaceKey: '/ws',
      filePath: '/ws/a.SchDoc',
      designator: 'U1',
      candidates: [CANDIDATE_POWER],
      now: 1_000,
    })
    const second = stagePendingAltiumLocateIntent({
      workspaceKey: '/ws',
      filePath: '/ws/power_audio.SchDoc',
      designator: 'U6',
      candidates: [CANDIDATE_POWER],
      now: 1_500,
    })

    expect(second.requestId).toBeGreaterThan(first.requestId)
    expect(getPendingAltiumLocateIntent(2_000)?.designator).toBe('U6')

    // Expired after 10s TTL
    expect(getPendingAltiumLocateIntent(1_500 + PENDING_LOCATE_TTL_MS + 1)).toBeNull()
  })

  it('consumes matching intent once and symmetrically discards on tab switch, tab close, workspace switch, or load error', async () => {
    const statSpy = vi.fn(async () => ({
      name: 'power_audio.SchDoc',
      path: '/ws/power_audio.SchDoc',
      type: 'file' as const,
      size: 1024,
      modifiedAt: 1,
      createdAt: 1,
    }))
    vi.stubGlobal('window', {
      cclinkStudio: { fs: { stat: statSpy } },
      localStorage: { getItem: () => null, setItem: () => undefined },
    })

    const ok = await navigateToAltiumPart(CANDIDATE_POWER)
    expect(ok).toBe(true)
    expect(useTabStore.getState().tabs.some((t) => t.filePath === '/ws/power_audio.SchDoc')).toBe(
      true,
    )
    expect(getPendingAltiumLocateIntent()?.designator).toBe('U6')

    // Consume once -> clears slot
    const consumed = consumePendingAltiumLocateIntent('/ws/power_audio.SchDoc', '/ws')
    expect(consumed?.designator).toBe('U6')
    expect(getPendingAltiumLocateIntent()).toBeNull()

    // Stage again, then user switches to another Tab while cold-loading -> discarded!
    stagePendingAltiumLocateIntent({
      workspaceKey: '/ws',
      filePath: '/ws/power_audio.SchDoc',
      designator: 'LW2',
      candidates: [CANDIDATE_POWER],
    })
    useTabStore.getState().openTab({
      type: 'file-preview',
      icon: '📄',
      title: 'other.pdf',
      filePath: '/ws/other.pdf',
    })
    expect(getPendingAltiumLocateIntent()).toBeNull()

    // Stage again, then workspace switches -> discarded!
    stagePendingAltiumLocateIntent({
      workspaceKey: '/ws',
      filePath: '/ws/power_audio.SchDoc',
      designator: 'R35',
      candidates: [CANDIDATE_POWER],
    })
    useWorkspaceStore.setState({
      activeWorkspaceRef: { kind: 'local', path: '/ws-other' },
    })
    expect(getPendingAltiumLocateIntent()).toBeNull()

    // Stage again, then file preview errors -> discarded!
    useWorkspaceStore.setState({
      activeWorkspaceRef: { kind: 'local', path: '/ws' },
    })
    stagePendingAltiumLocateIntent({
      workspaceKey: '/ws',
      filePath: '/ws/broken.SchDoc',
      designator: 'U9',
      candidates: [CANDIDATE_POWER],
    })
    cancelPendingAltiumLocateIntent({ filePath: '/ws/broken.SchDoc' })
    expect(getPendingAltiumLocateIntent()).toBeNull()
  })

  it('shows a clear Toast and refuses to open a broken blank Tab when the target file was deleted', async () => {
    vi.stubGlobal('window', {
      cclinkStudio: {
        fs: {
          stat: vi.fn(async () => {
            throw new Error('ENOENT: file deleted')
          }),
        },
      },
      localStorage: { getItem: () => null, setItem: () => undefined },
    })

    const ok = await navigateToAltiumPart(CANDIDATE_POWER)
    expect(ok).toBe(false)
    expect(useTabStore.getState().tabs).toHaveLength(0)
    expect(getPendingAltiumLocateIntent()).toBeNull()
    expect(useToastStore.getState().visible).toBe(true)
    expect(useToastStore.getState().message).toContain('图纸文件已移动或删除')
  })

  it('ignores an older cold-open stat that finishes after a newer click', async () => {
    let finishStat!: (value: { type: string }) => void
    const slowStat = new Promise<{ type: string }>((resolve) => {
      finishStat = resolve
    })
    vi.stubGlobal('window', {
      cclinkStudio: {
        fs: { stat: vi.fn().mockReturnValueOnce(slowStat).mockResolvedValue({ type: 'file' }) },
      },
      localStorage: { getItem: () => null, setItem: () => undefined },
    })
    const older = navigateToAltiumPart(CANDIDATE_POWER)
    const newer = { ...CANDIDATE_POWER, path: '/ws/lcd.PcbDoc', fileName: 'lcd.PcbDoc' }
    expect(await navigateToAltiumPart(newer)).toBe(true)
    finishStat({ type: 'file' })
    expect(await older).toBe(false)
    expect(getPendingAltiumLocateIntent()?.filePath).toBe(newer.path)
    expect(useTabStore.getState().tabs.map((tab) => tab.filePath)).toEqual([newer.path])
  })

  it('extracts indexable roots from @ project, folder, Altium file and selected folder while skipping non-Altium files', () => {
    const extracted = extractIndexableRootsFromResources([
      {
        id: 'project:/Users/apple/Desktop/生产',
        kind: 'project',
        label: '生产',
        ref: { type: 'project', workspaceKey: '/Users/apple/Desktop/生产' },
      },
      {
        id: 'folder:/Users/apple/Desktop/生产/20260210_pcb_原理图',
        kind: 'folder',
        label: '20260210_pcb_原理图',
        ref: { type: 'folder', path: '/Users/apple/Desktop/生产/20260210_pcb_原理图' },
      },
      {
        id: 'file:/Users/apple/Desktop/生产/Hardware',
        kind: 'file',
        label: 'Hardware',
        ref: { type: 'file', path: '/Users/apple/Desktop/生产/Hardware' },
      },
      {
        id: 'file:/Users/apple/Desktop/生产/power_audio.SchDoc',
        kind: 'file',
        label: 'power_audio.SchDoc',
        ref: { type: 'file', path: '/Users/apple/Desktop/生产/power_audio.SchDoc' },
      },
      {
        id: 'file:/Users/apple/Desktop/生产/README.md',
        kind: 'file',
        label: 'README.md',
        ref: { type: 'file', path: '/Users/apple/Desktop/生产/README.md' },
      },
      {
        id: 'file:/Users/apple/Desktop/生产/Makefile',
        kind: 'file',
        label: 'Makefile',
        ref: { type: 'file', path: '/Users/apple/Desktop/生产/Makefile' },
      },
    ])

    expect(extracted.roots).toEqual([
      '/Users/apple/Desktop/生产',
      '/Users/apple/Desktop/生产/20260210_pcb_原理图',
      '/Users/apple/Desktop/生产/Hardware',
      '/Users/apple/Desktop/生产/power_audio.SchDoc',
    ])
    expect([...extracted.directFiles]).toEqual(['/Users/apple/Desktop/生产/power_audio.SchDoc'])
  })
})
