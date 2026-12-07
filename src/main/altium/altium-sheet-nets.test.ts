import { describe, expect, it } from 'vitest'
import { serializeAltiumSchDocToBinary } from 'altiumts'
import { parseAltiumPreview } from './altium-preview-parser'

const header =
  '|HEADER=Protel for Windows - Schematic Capture Ascii File Version 5.0\n|RECORD=31|SHEETSTYLE=0'

// Two resistors on a feedback divider. R1 pin 2 points right (PINCONGLOMERATE 0) from x=200 to
// its end at x=210; R2 pin 1 points left (2) from x=310 to x=300. Index 1 is R1, index 5 is R2.
const divider = [
  header,
  '|RECORD=1|LIBREFERENCE=RES|CURRENTPARTID=1|LOCATION.X=170|LOCATION.Y=500',
  '|RECORD=34|OWNERINDEX=1|OWNERPARTID=-1|NAME=Designator|TEXT=R1|LOCATION.X=170|LOCATION.Y=520',
  '|RECORD=2|OWNERINDEX=1|OWNERPARTID=1|LOCATION.X=170|LOCATION.Y=500|PINLENGTH=10|PINCONGLOMERATE=2|DESIGNATOR=1|NAME=1',
  '|RECORD=2|OWNERINDEX=1|OWNERPARTID=1|LOCATION.X=200|LOCATION.Y=500|PINLENGTH=10|PINCONGLOMERATE=0|DESIGNATOR=2|NAME=2',
  '|RECORD=1|LIBREFERENCE=RES|CURRENTPARTID=1|LOCATION.X=310|LOCATION.Y=500',
  '|RECORD=34|OWNERINDEX=5|OWNERPARTID=-1|NAME=Designator|TEXT=R2|LOCATION.X=310|LOCATION.Y=520',
  '|RECORD=2|OWNERINDEX=5|OWNERPARTID=1|LOCATION.X=310|LOCATION.Y=500|PINLENGTH=10|PINCONGLOMERATE=2|DESIGNATOR=1|NAME=1',
  '|RECORD=2|OWNERINDEX=5|OWNERPARTID=1|LOCATION.X=340|LOCATION.Y=500|PINLENGTH=10|PINCONGLOMERATE=0|DESIGNATOR=2|NAME=GND\\',
  // Wire R1.2 -> R2.1, a T-branch from its middle up to a net label, and a crossing wire
  // without a junction that must stay separate.
  '|RECORD=27|LOCATIONCOUNT=2|X1=210|Y1=500|X2=300|Y2=500',
  '|RECORD=27|LOCATIONCOUNT=2|X1=250|Y1=500|X2=250|Y2=560',
  '|RECORD=25|LOCATION.X=250|LOCATION.Y=560|TEXT=FB',
  '|RECORD=27|LOCATIONCOUNT=2|X1=270|Y1=450|X2=270|Y2=540',
  // R2.2 to a GND power port, and R1.1 to another GND port: same name joins them.
  '|RECORD=27|LOCATIONCOUNT=2|X1=350|Y1=500|X2=380|Y2=500',
  '|RECORD=17|LOCATION.X=380|LOCATION.Y=500|TEXT=GND',
  '|RECORD=27|LOCATIONCOUNT=2|X1=160|Y1=500|X2=130|Y2=500',
  '|RECORD=17|LOCATION.X=130|LOCATION.Y=500|TEXT=GND',
].join('\n')

function nets(source: string) {
  const result = parseAltiumPreview({
    bytes: serializeAltiumSchDocToBinary(source),
    fileName: 'divider.SchDoc',
    path: '/workspace/divider.SchDoc',
  })
  if (result.kind !== 'altium-drawing') throw new Error('expected drawing')
  return result.nets ?? []
}

describe('schematic sheet nets', () => {
  it('joins pins at their outer end through wires, T-branches, labels and same-named ports', () => {
    const found = nets(divider)
    const fb = found.find((net) => net.name === 'FB')
    expect(fb?.named).toBe(true)
    expect(fb?.pins).toEqual([
      { designator: 'R1', pin: '2' },
      { designator: 'R2', pin: '1' },
    ])
    // Wire plus the T-branch; the crossing wire has no junction and is not part of FB.
    expect(fb?.segments).toHaveLength(8)
    const gnd = found.find((net) => net.name === 'GND')
    expect(gnd?.pins).toEqual([
      { designator: 'R1', pin: '1' },
      { designator: 'R2', pin: '2', name: 'GND' },
    ])
  })

  it('joins a crossing only where a junction sits, and names unlabeled nets after a pin', () => {
    const withJunction = divider
      .replace('|RECORD=25|LOCATION.X=250|LOCATION.Y=560|TEXT=FB', '')
      .concat('\n|RECORD=29|LOCATION.X=270|LOCATION.Y=500')
    const net = nets(withJunction).find((item) =>
      item.pins.some((pin) => pin.designator === 'R2' && pin.pin === '1'),
    )
    expect(net?.name).toBe('NetR1_2')
    expect(net?.named).toBe(false)
    expect(net?.segments).toHaveLength(12)
  })

  it('places wire segments in the same SVG units as the sheet image', () => {
    const result = parseAltiumPreview({
      bytes: serializeAltiumSchDocToBinary(divider),
      fileName: 'divider.SchDoc',
      path: '/workspace/divider.SchDoc',
    })
    if (result.kind !== 'altium-drawing') throw new Error('expected drawing')
    const svg = Buffer.from(result.content, 'base64').toString()
    const paper = svg.match(
      /altium-sheet-paper"><rect x="([\d.]+)" y="([\d.]+)" width="[\d.]+" height="([\d.]+)"/,
    )!
    const [x, y, height] = paper.slice(1).map(Number)
    const fb = result.nets?.find((net) => net.name === 'FB')
    expect(fb?.segments.slice(0, 4)).toEqual([x + 210, y + height - 500, x + 300, y + height - 500])
  })
})
