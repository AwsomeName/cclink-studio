import { z } from 'zod'
import { bindIpcParser, bindNoArgsIpc, ipcArgs } from './contract'
import { personalizationIpc, WORKBENCH_NAME_MAX_LENGTH } from './personalization'

const aliasAction = z.enum(['create', 'update'])
const aliasArgs = z.tuple([aliasAction])
const saveArgs = z.tuple([
  z
    .object({
      resetRevision: z.number().int().nonnegative().safe().optional(),
      aliasAction: aliasAction.optional(),
      name: z.string().max(WORKBENCH_NAME_MAX_LENGTH * 4),
      icon: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('keep') }).strict(),
        z.object({ kind: z.literal('default') }).strict(),
        z.object({ kind: z.literal('draft'), draftId: z.string().uuid() }).strict(),
      ]),
    })
    .strict(),
])

export const personalizationIpcContracts = {
  getAppearance: bindNoArgsIpc(personalizationIpc.getAppearance),
  getDesktopAlias: bindNoArgsIpc(personalizationIpc.getDesktopAlias),
  chooseIcon: bindNoArgsIpc(personalizationIpc.chooseIcon),
  save: bindIpcParser(
    personalizationIpc.save,
    (args) => ipcArgs(saveArgs.parse(args)[0]),
    async () => ({ success: false, error: '个性化参数无效' }),
  ),
  createDesktopAlias: bindIpcParser(personalizationIpc.createDesktopAlias, (args) =>
    aliasArgs.parse(args),
  ),
  revealDesktopAlias: bindNoArgsIpc(personalizationIpc.revealDesktopAlias),
} as const
