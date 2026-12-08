import { describe, expect, it } from 'vitest'
import {
  MAX_PART_LINKS_PER_MESSAGE,
  buildDrawingPartCatalog,
  matchInlineCodePart,
  resolvePartToken,
  segmentTextWithPartLinks,
} from './altium-part-matcher'

function createPowerAudioCatalog() {
  return buildDrawingPartCatalog([
    {
      source: {
        path: '/Users/apple/Desktop/生产/20260210_pcb_原理图/power_audio.SchDoc',
        fileName: 'power_audio.SchDoc',
        documentKind: 'schematic',
        isOpenTab: false,
        isDirectlyMountedFile: false,
        projectPath: '/Users/apple/Desktop/生产/20260210_pcb_原理图/TYPEC_DP_TO_MIPI_V2_0.PrjPcb',
        projectOrder: 0,
      },
      parts: [
        { designator: 'U6', comment: 'EA3059C', footprint: 'QFN-24-EP(4x4)', side: 'unknown' },
        { designator: 'LW1', comment: '1.5uH', side: 'unknown' },
        { designator: 'LW2', comment: '1.5uH', side: 'unknown' },
        { designator: 'LW3', comment: '1.5uH', side: 'unknown' },
        { designator: 'R35', comment: '430K', side: 'unknown' },
        { designator: 'R36', comment: '93.1K', side: 'unknown' },
        // Real ferrite bead FB1 colliding with U6 pin FB1!
        { designator: 'FB1', comment: '600R@100MHz', side: 'unknown' },
      ],
      pinNames: [
        'LX1',
        'LX2',
        'LX3',
        'FB1',
        'FB2',
        'FB3',
        'EN1',
        'EN2',
        'EN3',
        'VIN1',
        'VIN2',
        'VIN3',
        'GND1',
        'GND2',
        'GND3',
      ],
    },
    {
      source: {
        path: '/Users/apple/Desktop/生产/20260210_pcb_原理图/LCD.PcbDoc',
        fileName: 'LCD.PcbDoc',
        documentKind: 'pcb',
        isOpenTab: false,
        isDirectlyMountedFile: false,
        projectPath: '/Users/apple/Desktop/生产/20260210_pcb_原理图/TYPEC_DP_TO_MIPI_V2_0.PrjPcb',
        projectOrder: 3,
      },
      parts: [
        { designator: 'U6', comment: 'EA3059C', footprint: 'QFN24', side: 'top' },
        { designator: 'LW2', comment: '1.5uH', footprint: 'IND-4020', side: 'top' },
        { designator: 'R35', comment: '430K', footprint: 'R0603', side: 'top' },
        { designator: 'FB1', comment: '600R', footprint: 'L0603', side: 'top' },
      ],
    },
  ])
}

describe('altium-part-matcher recognition & counterexample rules', () => {
  it('links real designators (U6, LW2, R35) and rejects LX1, FB1 (as pin), EN1, VIN3, GND1, PMIC_10W, 3.3V', () => {
    const catalog = createPowerAudioCatalog()
    const reply = [
      '中间是一颗三路降压电源芯片 EA3059C（EA3059CQDR），位号 U6，标注 PMIC_10W 并不代表 10W。',
      '第一路：LX1、FB1 | 右下 LW2 | 3.3V；使能脚 EN1、供电 VIN3、接地 GND1。',
      '反馈分压由 R35-R36 组成（旧注释 R62/R63 不存在），不能拆出 EA3059-U6 或 U60 里的前缀。',
    ].join('\n')

    const segments = segmentTextWithPartLinks(reply, catalog)
    const linkedTokens = segments.filter((s) => s.kind === 'part').map((s) => s.text)

    expect(linkedTokens).toEqual(['U6', 'LW2', 'R35', 'R36'])
  })

  it('distinguishes FB1 used as an IC pin vs FB1 used as a ferrite bead component', () => {
    const catalog = createPowerAudioCatalog()

    // Pin contexts -> NOT linked
    for (const pinSentence of [
      '第一路：LX1、FB1 输出 3.3V',
      '分压后送回 FB1 反馈脚',
      '测量 U6.FB1 和 FB1 引脚电压',
      '检查 Pin FB1 与 LX1/FB1 波形',
      'U6 的 FB1 为 0.6V 基准',
    ]) {
      const parts = segmentTextWithPartLinks(pinSentence, catalog).filter((s) => s.kind === 'part')
      expect(
        parts.filter((p) => p.match.normalizedKey === 'FB1'),
        `should suppress FB1 in: ${pinSentence}`,
      ).toHaveLength(0)
    }

    // Component contexts -> IS linked to ferrite bead FB1
    const beadSentence = '电源入口经过磁珠 FB1 滤波后送入后级'
    const beadParts = segmentTextWithPartLinks(beadSentence, catalog).filter(
      (s) => s.kind === 'part',
    )
    expect(beadParts.map((p) => p.text)).toEqual(['FB1'])
    expect(beadParts[0].match.candidates[0].comment).toBe('600R@100MHz')
  })

  it('normalizes case and full-width ASCII while preserving original text and blocking pure-letter stopwords', () => {
    const catalog = buildDrawingPartCatalog([
      {
        source: {
          path: '/ws/power.SchDoc',
          fileName: 'power.SchDoc',
          documentKind: 'schematic',
          isOpenTab: true,
          isDirectlyMountedFile: false,
        },
        parts: [
          { designator: 'U6', side: 'unknown' },
          { designator: 'LW2', side: 'unknown' },
          { designator: 'R35', side: 'unknown' },
          { designator: 'USB', side: 'unknown' }, // Stopword -> must never turn normal prose blue!
          { designator: ' JTAG ', side: 'unknown' }, // Non-stopword pure-alpha -> exact case only
        ],
      },
    ])

    const segments = segmentTextWithPartLinks(
      '小写 u6、lw2，全角 Ｕ６、ＬＷ２、Ｒ３５，普通词 USB 和小写 jtag vs 大写 JTAG。',
      catalog,
    )
    const linked = segments.filter((s) => s.kind === 'part').map((s) => s.text)
    expect(linked).toEqual(['u6', 'lw2', 'Ｕ６', 'ＬＷ２', 'Ｒ３５', 'JTAG'])
  })

  it('matches inline code ONLY when the entire code span is a single valid designator', () => {
    const catalog = createPowerAudioCatalog()
    expect(matchInlineCodePart('U6', catalog)?.normalizedKey).toBe('U6')
    expect(matchInlineCodePart(' lw2 ', catalog)?.normalizedKey).toBe('LW2')
    expect(matchInlineCodePart('Ｕ６', catalog)?.normalizedKey).toBe('U6')

    expect(matchInlineCodePart('PMIC_10W', catalog)).toBeNull()
    expect(matchInlineCodePart('0.6*(R35/R36+1)', catalog)).toBeNull()
    expect(matchInlineCodePart('U6 LW2', catalog)).toBeNull()
    expect(matchInlineCodePart('LX1', catalog)).toBeNull()
  })

  it('enforces the 200-link per-message cap', () => {
    const catalog = createPowerAudioCatalog()
    const many = Array.from({ length: 230 }, () => 'U6').join('、')
    const segments = segmentTextWithPartLinks(many, catalog)
    expect(segments.filter((s) => s.kind === 'part')).toHaveLength(MAX_PART_LINKS_PER_MESSAGE)
  })
})

describe('altium-part-matcher D-1 multi-candidate ranking', () => {
  it('offers equal standalone sheets for U3 and resolves explicit multi-part suffixes', () => {
    const catalog = buildDrawingPartCatalog(
      [1, 2].map((partId) => ({
        source: {
          path: `/ws/v${partId}/main.SchDoc`,
          fileName: 'main.SchDoc',
          documentKind: 'schematic',
          isOpenTab: false,
          isDirectlyMountedFile: false,
        },
        parts: [{ designator: 'U3', side: 'unknown', partCount: 2, partId }],
      })),
    )
    expect(resolvePartToken('U3', catalog)?.requiresDisambiguation).toBe(true)
    expect(resolvePartToken('U3B', catalog)?.candidates.map((part) => part.path)).toEqual([
      '/ws/v2/main.SchDoc',
    ])
  })
  it('ranks active tab first, otherwise schematic before PCB, and marks unambiguous SCH+PCB as direct-jump', () => {
    const catalog = createPowerAudioCatalog()

    // No active tab -> power_audio.SchDoc beats LCD.PcbDoc, direct jump (requiresDisambiguation = false)
    const defaultMatch = resolvePartToken('U6', catalog, { activeDrawingPath: null })!
    expect(defaultMatch.candidates.map((c) => c.fileName)).toEqual([
      'power_audio.SchDoc',
      'LCD.PcbDoc',
    ])
    expect(defaultMatch.requiresDisambiguation).toBe(false)

    // Viewing LCD.PcbDoc -> LCD.PcbDoc jumps to Priority 1!
    const pcbActiveMatch = resolvePartToken('U6', catalog, {
      activeDrawingPath: '/Users/apple/Desktop/生产/20260210_pcb_原理图/LCD.PcbDoc',
    })!
    expect(pcbActiveMatch.candidates.map((c) => c.fileName)).toEqual([
      'LCD.PcbDoc',
      'power_audio.SchDoc',
    ])
    expect(pcbActiveMatch.requiresDisambiguation).toBe(false)
  })

  it('flags requiresDisambiguation when two unopened projects have equal-priority .SchDoc candidates, and resolves once a sibling tab opens', () => {
    const catalog = buildDrawingPartCatalog([
      {
        source: {
          path: '/ws/生产/projA/power.SchDoc',
          fileName: 'power.SchDoc',
          documentKind: 'schematic',
          isOpenTab: false,
          isDirectlyMountedFile: false,
          projectPath: '/ws/生产/projA/a.PrjPcb',
          projectOrder: 0,
        },
        parts: [{ designator: 'U1', comment: 'ChipA', side: 'unknown' }],
      },
      {
        source: {
          path: '/ws/生产/projB/main.SchDoc',
          fileName: 'main.SchDoc',
          documentKind: 'schematic',
          isOpenTab: false,
          isDirectlyMountedFile: false,
          projectPath: '/ws/生产/projB/b.PrjPcb',
          projectOrder: 0,
        },
        parts: [{ designator: 'U1', comment: 'ChipB', side: 'unknown' }],
      },
    ])

    // Cold state with no open tabs: tied priority -> requiresDisambiguation = true
    const cold = resolvePartToken('U1', catalog, {})!
    expect(cold.requiresDisambiguation).toBe(true)

    // Once user opens a sibling sheet in projB, directory affinity breaks the tie cleanly!
    const withSiblingOpen = resolvePartToken('U1', catalog, {
      openDrawingPaths: ['/ws/生产/projB/mcu.SchDoc'],
    })!
    expect(withSiblingOpen.candidates[0].path).toBe('/ws/生产/projB/main.SchDoc')
    expect(withSiblingOpen.requiresDisambiguation).toBe(false)

    // Historical message affinity (`message.resources`) also prioritizes the bound drawing!
    const withMsgAffinity = resolvePartToken('U1', catalog, {
      messageResourcePaths: ['/ws/生产/projA/power.SchDoc'],
    })!
    expect(withMsgAffinity.candidates[0].path).toBe('/ws/生产/projA/power.SchDoc')
    expect(withMsgAffinity.requiresDisambiguation).toBe(false)
  })
})
