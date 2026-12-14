import { describe, expect, it } from 'vitest'
import {
  clearanceBetween,
  compileCondition,
  netClassOf,
  parseBoardRules,
  parseCustomRules,
  pairDimensions,
  netConstraint,
  otherPolarity,
  trackWidthFor,
  wildcardMatch,
} from './kicad-rules'

const project = JSON.stringify({
  board: {
    design_settings: {
      rules: { min_clearance: 0.1, min_track_width: 0.15, min_copper_edge_clearance: 0.3 },
    },
  },
  net_settings: {
    classes: [
      { name: 'Default', clearance: 0.2, track_width: 0.2, priority: 2147483647 },
      { name: 'POWER', clearance: 0.3, track_width: 0.5, priority: 1 },
      { name: 'HV', clearance: 1.0, track_width: 0.4, priority: 0 },
    ],
    netclass_assignments: { '/HV_OUT': ['HV'] },
    netclass_patterns: [
      { netclass: 'POWER', pattern: '+*' },
      { netclass: 'POWER', pattern: 'GND' },
    ],
  },
})

const track = (net: string, layer = 'F.Cu') => ({ type: 'track' as const, net, layer })

describe('KiCad design rules', () => {
  it('assigns net classes by assignment and pattern, best priority first', () => {
    const rules = parseBoardRules(project, null)
    expect(netClassOf(rules, '+5V').name).toBe('POWER')
    expect(netClassOf(rules, 'gnd').name).toBe('POWER')
    expect(netClassOf(rules, '/HV_OUT').name).toBe('HV')
    expect(netClassOf(rules, '/SDA').name).toBe('Default')
    expect(wildcardMatch('/*USB_*', '/hub/USB_DP')).toBe(true)
  })

  it('takes the larger class clearance of the two nets, and the board minimum as a floor', () => {
    const rules = parseBoardRules(project, null)
    expect(clearanceBetween(rules, track('/SDA'), track('/SCL'))).toEqual({
      value: 0.2,
      source: '网络类 Default',
    })
    expect(clearanceBetween(rules, track('/SDA'), track('+5V')).value).toBe(0.3)
    expect(clearanceBetween(rules, track('/HV_OUT'), track('GND')).value).toBe(1)
    expect(
      clearanceBetween(rules, track('/SDA'), { type: 'edge', net: '', layer: 'Edge.Cuts' }).value,
    ).toBe(0.3)
    expect(trackWidthFor(rules, '+5V', 'F.Cu').width).toBe(0.5)
  })

  it('applies custom rules (last match wins) and lists what it cannot check live', () => {
    const dru = `(version 1)
# comment
(rule "hv"
	(condition "A.NetClass == 'HV' || B.NetClass == 'HV'")
	(constraint clearance (min 2mm)))
(rule "thin_inner"
	(layer inner)
	(condition "A.NetName == '/SDA'")
	(constraint track_width (min 0.1mm) (opt 4mil)))
(rule "fpga"
	(condition "A.intersectsArea('underFPGA')")
	(constraint clearance (min 0.1mm)))
(rule "len"
	(condition "A.NetClass == 'DDR*'")
	(constraint length (min 40mm) (max 41mm)))
`
    const rules = parseBoardRules(project, dru)
    expect(clearanceBetween(rules, track('GND'), track('/HV_OUT'))).toEqual({
      value: 2,
      source: '规则 hv',
    })
    // The rule asks for 4 mil (0.1016), but the board minimum (0.15) is a hard floor.
    expect(trackWidthFor(rules, '/SDA', 'In1.Cu').width).toBe(0.15)
    expect(trackWidthFor(parseBoardRules(null, dru), '/SDA', 'In1.Cu').width).toBeCloseTo(0.1016)
    expect(trackWidthFor(rules, '/SDA', 'F.Cu').width).toBe(0.2)
    expect(rules.unsupported).toEqual([
      "规则 fpga：条件“A.intersectsArea('underFPGA')”Studio 无法实时判断",
    ])
  })

  it('compiles the condition subset and refuses the rest', () => {
    const condition = compileCondition(
      "(A.Type == 'Track') && (A.Layer == B.Layer) && !(B.NetName == '*USB*')",
    )!
    expect(
      condition(
        { type: 'track', net: 'X', layer: 'F.Cu' },
        { type: 'zone', net: 'GND', layer: 'F.Cu' },
      ),
    ).toBe(true)
    expect(
      condition(
        { type: 'track', net: 'X', layer: 'F.Cu' },
        { type: 'zone', net: 'USB_D', layer: 'F.Cu' },
      ),
    ).toBe(false)
    expect(compileCondition("A.inDiffPair('*')")).toBeNull()
    expect(compileCondition("A.Netclass == 'x'")).toBeNull()
  })

  it('reads the custom rules of KiCad demo boards without failing', () => {
    const { unsupported, custom } = parseCustomRules(`(version 1)
(rule "(85_ohm_inner"
	(layer inner)
	(condition "(A.NetClass == '85Ohm-diff*')")
	(constraint track_width (opt 0.15mm))
	(constraint diff_pair_gap  (opt 0.125mm))
)
(rule "(hs_zone_clearance"
	(condition "(A.NetClass == '*diff*')&&(B.Type == 'Zone')&&(A.Layer == B.Layer)&&(A.NetName != '*USB*')")
	(constraint clearance (min 1mm))
)`)
    expect(custom.map((rule) => rule.name)).toEqual(['(85_ohm_inner', '(hs_zone_clearance'])
    expect(unsupported).toEqual([])
  })

  it('falls back to KiCad defaults without project files', () => {
    const rules = parseBoardRules(null, null)
    expect(netClassOf(rules, 'X').name).toBe('Default')
    expect(clearanceBetween(rules, track('A'), track('B')).value).toBe(0.2)
  })
})

it('uses the differential profile on the assigned layer and resolves length limits in millimetres', () => {
  const rules = parseBoardRules(
    JSON.stringify({
      net_settings: {
        classes: [
          {
            name: 'USB',
            tuning_profile: '90 ohm',
            diff_pair_width: 0.2,
            diff_pair_gap: 0.24,
            clearance: 0.3,
          },
        ],
        netclass_patterns: [{ netclass: 'USB', pattern: 'TX*' }],
      },
      tuning_profiles: {
        tuning_profiles_impedance_geometric: [
          {
            type: 1,
            profile_name: '90 ohm',
            target_impedance: 90,
            layer_entries: [
              { signal_layer: 'F.Cu', width: 188000, diff_pair_gap: 155000, delay: 6.2 },
            ],
          },
        ],
      },
    }),
    `(version 1)(rule "budget" (condition "A.NetClass == 'USB'") (constraint length (min 1in) (max 26mm)))`,
  )
  expect(pairDimensions(rules, 'TX_P1', 'F.Cu')).toMatchObject({
    width: 0.188,
    gap: 0.155,
    profile: '90 ohm',
  })
  expect(pairDimensions(rules, 'TX_P1', 'B.Cu')).toMatchObject({ width: 0.2, gap: 0.24 })
  expect(netConstraint(rules, 'TX_N1', 'F.Cu', 'length')).toMatchObject({
    min: 25.4,
    max: 26,
    source: 'budget',
  })
  expect(otherPolarity('TX_N1')).toBe('TX_P1')
  expect(
    clearanceBetween(
      rules,
      { net: 'TX_N1', layer: 'F.Cu', type: 'track' },
      { net: 'TX_P1', layer: 'F.Cu', type: 'track' },
    ).value,
  ).toBe(0.155)
  expect(otherPolarity('USB+')).toBe('USB-')
  expect(otherPolarity('CLOCK')).toBeNull()
})
