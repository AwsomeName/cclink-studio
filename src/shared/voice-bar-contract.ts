import { z } from 'zod'
import { bindIpcParser, bindNoArgsIpc } from './ipc/contract'
import { voiceBarIpc, VOICE_BAR_MODES } from './voice-bar'

const command = z.discriminatedUnion('type', [
  z.object({ type: z.literal('set-mode'), mode: z.enum(VOICE_BAR_MODES) }).strict(),
  z.object({ type: z.enum(['toggle', 'talk', 'reset-position', 'return-focus']) }).strict(),
  z.object({ type: z.literal('drag'), stage: z.enum(['start', 'move', 'end', 'cancel']) }).strict(),
])
const coordinate = z.number().finite().min(-100000).max(100000)
const rect = z
  .object({
    x: coordinate,
    y: coordinate,
    width: coordinate.positive(),
    height: coordinate.positive(),
  })
  .strict()
const layout = z
  .object({
    center: rect,
    composerTop: coordinate.nullable(),
    topbarBottom: coordinate.nonnegative(),
    theme: z.enum(['light', 'dark']),
    occluders: z.array(rect).max(256),
  })
  .strict()
export const voiceBarIpcContracts = {
  getSnapshot: bindNoArgsIpc(voiceBarIpc.getSnapshot),
  command: bindIpcParser(voiceBarIpc.command, (args) => z.tuple([command]).parse(args)),
  layout: bindIpcParser(voiceBarIpc.layout, (args) => z.tuple([layout.nullable()]).parse(args)),
}
