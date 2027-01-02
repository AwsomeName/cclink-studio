import { expect, it } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { boundConversationId, isBoundConversation } from '../../utils/conversation-workspace'
import { boardStem, circuitEntries, groupParts } from './circuit-model'

it('lists only the current layer and keeps partial KiCad sets discoverable', () => {
  const list = circuitEntries([
    ...[
      'a.kicad_sch',
      'a.kicad_pcb',
      'a.kicad_pro',
      'b.kicad_pcb',
      'c.epro2',
      '~lock.kicad_sch',
    ].map((name) => ({ name, path: '/p/' + name, type: 'file' as const })),
    ...['硬件', 'node_modules', 'a-生产文件-20270102-1100', '.git', 'a-backups'].map((name) => ({
      name,
      path: '/p/' + name,
      type: 'directory' as const,
    })),
    { name: 'other', type: 'directory', path: '/p/other', symbolicLink: { target: '/private' } },
  ])
  expect(list.folders).toEqual(['/p/硬件'])
  expect(list.boards).toEqual([
    { stem: '/p/a', sch: '/p/a.kicad_sch', pcb: '/p/a.kicad_pcb', pro: '/p/a.kicad_pro' },
    { stem: '/p/b', pcb: '/p/b.kicad_pcb' },
  ])
})
it('uses one stable conversation per local board, separate from production and other projects', async () => {
  const ref = localWorkspaceRef('/p')
  const bound = (file: string) => boundConversationId(ref, 'circuit', boardStem(file))
  const id = await bound('/p/a.kicad_sch')
  expect(isBoundConversation(id)).toBe(true)
  expect(await bound('/p/a.kicad_pcb')).toBe(id)
  for (const file of ['/p/b.kicad_sch', '/p/sub/a.kicad_sch'])
    expect(await bound(file)).not.toBe(id)
  expect(await boundConversationId(ref, 'board', '/p/a')).not.toBe(id)
  expect(await boundConversationId(localWorkspaceRef('/'), 'circuit', '/p/a')).not.toBe(id)
})
it('groups naturally by exact specification, package and editable sheet, never blank values', () => {
  const part = {
    ref: 'R10',
    uuid: 'a',
    sheet: 'board.kicad_sch',
    value: '10k',
    footprint: 'SMD:R_0603',
    field: 'LCSC',
  }
  const values = groupParts([
    part,
    { ...part, ref: 'R2' },
    { ...part, ref: 'R3', spec: '精度=1%' },
    { ...part, ref: 'R4', footprint: 'SMD:R_0805' },
    { ...part, ref: 'R5', sheet: 'other' },
    { ...part, ref: 'R6', value: '' },
    { ...part, ref: 'R7', value: '' },
  ])
  expect(values.map((g) => g.map((p) => p.ref))).toEqual([
    ['R2', 'R10'],
    ['R3'],
    ['R4'],
    ['R5'],
    ['R6'],
    ['R7'],
  ])
})
