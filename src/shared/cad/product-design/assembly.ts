import { z } from 'zod'
import { projectResourcePath } from '../../project-resource-path'
const coordinate = z.number().finite().min(-100000).max(100000)
const xyz = z.tuple([coordinate, coordinate, coordinate])
export const assemblyInstance = z.strictObject({
  path: projectResourcePath.refine((p) => /\.ste?p$/i.test(p) && !p.includes('//')),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  adopted: z
    .strictObject({
      name: z.string().min(1).max(512),
      version: z.number().int().min(1).max(999998),
    })
    .optional(),
  solid: z.number().int().min(0).max(31),
  offset: xyz,
  rotation: xyz,
  role: z.enum(['target', 'reference', 'display']),
})
export type AssemblyInstance = z.infer<typeof assemblyInstance>
export const stepAssembly = z
  .array(assemblyInstance)
  .min(1)
  .max(32)
  .refine((items) => items.filter((i) => i.role === 'target').length === 1, '请选择一个修改件')
  .refine(
    (items) => new Set(items.map((i) => i.path + '#' + i.solid)).size === items.length,
    '重复的装配实例',
  )

export function assemblyBaseline(items: AssemblyInstance[]): number {
  return Math.max(1, ...items.map((i) => i.adopted?.version ?? 1))
}
export function instanceName(item: AssemblyInstance): string {
  if (item.adopted) return item.adopted.name
  return (
    item.path
      .split('/')
      .pop()!
      .replace(/\.ste?p$/i, '') +
    ' · ' +
    (item.solid + 1)
  )
}
