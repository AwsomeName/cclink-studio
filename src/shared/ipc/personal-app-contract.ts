import { z } from 'zod'
import { bindIpcParser, ipcArgs } from './contract'
import { personalAppIpc } from './personal-app'

const coord = z.number().int().min(0).max(65536)
const base = z.object({
  dark: z.boolean().optional(),
  workspacePath: z.string().min(1).max(4096),
  instance: z.string().uuid(),
})
export const requestSchema = z.union([
  base
    .extend({
      action: z.enum([
        'open',
        'settings',
        'cancel',
        'compare',
        'stopEdit',
        'status',
        'initGit',
        'start',
        'addViews',
        'preview',
        'default',
        'close',
        'check',
      ]),
    })
    .strict(),
  base
    .extend({ action: z.literal('customize'), request: z.string().trim().min(1).max(8000) })
    .strict(),
  base
    .extend({
      action: z.literal('apply'),
      records: z.boolean().optional(),
      digest: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .strict(),
  base
    .extend({
      action: z.literal('route'),
      page: z.string().max(39),
      date: z
        .string()
        .regex(/^\d{4}-\d\d-\d\d$/)
        .optional(),
    })
    .strict(),
  base
    .extend({
      action: z.literal('bounds'),
      rect: z.object({ x: coord, y: coord, width: coord, height: coord }).strict().nullable(),
    })
    .strict(),
])
export const personalAppIpcContracts = {
  control: bindIpcParser(personalAppIpc.control, (args) =>
    ipcArgs(z.tuple([requestSchema]).parse(args)[0]),
  ),
}
