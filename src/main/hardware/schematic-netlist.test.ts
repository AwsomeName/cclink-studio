import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { serializeAltiumSchDocToBinary } from 'altiumts'
import { parseAltiumPreview } from '../altium/altium-preview-parser'
import { readSchematicNetlist } from './schematic-netlist'

// A divider: R1.2 and R2.1 on a labeled FB net, plus a design note and a Value parameter.
const sheet = [
  '|HEADER=Protel for Windows - Schematic Capture Ascii File Version 5.0',
  '|RECORD=31|SHEETSTYLE=0',
  '|RECORD=1|LIBREFERENCE=RES|CURRENTPARTID=1|LOCATION.X=170|LOCATION.Y=500',
  '|RECORD=34|OWNERINDEX=1|OWNERPARTID=-1|NAME=Designator|TEXT=R1|LOCATION.X=170|LOCATION.Y=520',
  '|RECORD=41|OWNERINDEX=1|OWNERPARTID=-1|NAME=Comment|TEXT=R0603/430K|LOCATION.X=170|LOCATION.Y=480',
  '|RECORD=41|OWNERINDEX=1|OWNERPARTID=-1|NAME=Value|TEXT=430K|LOCATION.X=170|LOCATION.Y=470',
  '|RECORD=2|OWNERINDEX=1|OWNERPARTID=1|LOCATION.X=200|LOCATION.Y=500|PINLENGTH=10|PINCONGLOMERATE=0|DESIGNATOR=2|NAME=2',
  '|RECORD=1|LIBREFERENCE=RES|CURRENTPARTID=1|LOCATION.X=310|LOCATION.Y=500',
  '|RECORD=34|OWNERINDEX=6|OWNERPARTID=-1|NAME=Designator|TEXT=R2|LOCATION.X=310|LOCATION.Y=520',
  '|RECORD=2|OWNERINDEX=6|OWNERPARTID=1|LOCATION.X=310|LOCATION.Y=500|PINLENGTH=10|PINCONGLOMERATE=2|DESIGNATOR=1|NAME=1',
  '|RECORD=27|LOCATIONCOUNT=2|X1=210|Y1=500|X2=300|Y2=500',
  '|RECORD=25|LOCATION.X=250|LOCATION.Y=500|TEXT=FB',
  '|RECORD=4|LOCATION.X=100|LOCATION.Y=700|TEXT=0.6X(R62/R63+1)=输出电压',
].join('\n')

const render = async (job: Parameters<typeof parseAltiumPreview>[0]) => parseAltiumPreview(job)
let dir: string | undefined
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = undefined
})

async function workspace(): Promise<{ root: string; file: string }> {
  dir = await mkdtemp(join(tmpdir(), 'schematic-netlist-'))
  const root = join(dir, 'board')
  await mkdir(root)
  const file = join(root, 'power.SchDoc')
  await writeFile(file, serializeAltiumSchDocToBinary(sheet))
  return { root, file }
}

describe('schematic netlist for the Agent', () => {
  it('lists parts with each pin’s net, nets with their pins, parameters and notes', async () => {
    const { root, file } = await workspace()
    const netlist = await readSchematicNetlist(root, file, render)
    expect(netlist.components).toEqual([
      {
        designator: 'R1',
        comment: 'R0603/430K',
        parameters: { Value: '430K' },
        pins: [{ pin: '2', net: 'FB' }],
      },
      { designator: 'R2', pins: [{ pin: '1', net: 'FB' }] },
    ])
    expect(netlist.nets).toEqual([{ name: 'FB', named: true, pins: ['R1.2', 'R2.1'] }])
    expect(netlist.notes).toEqual(['0.6X(R62/R63+1)=输出电压'])
    expect(netlist.scope).toContain('仅本页')
  })

  it('refuses files outside the workspace, through a symlink, or of another kind', async () => {
    const { root } = await workspace()
    const outside = join(dir!, 'outside.SchDoc')
    await writeFile(outside, serializeAltiumSchDocToBinary(sheet))
    await expect(readSchematicNetlist(root, outside, render)).rejects.toThrow('不在当前工作空间内')
    const link = join(root, 'linked.SchDoc')
    await symlink(outside, link)
    await expect(readSchematicNetlist(root, link, render)).rejects.toThrow('不在当前工作空间内')
    await writeFile(join(root, 'notes.txt'), 'x')
    await expect(readSchematicNetlist(root, join(root, 'notes.txt'), render)).rejects.toThrow(
      '只支持 Altium 原理图',
    )
  })
})
