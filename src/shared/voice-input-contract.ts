import { z } from 'zod'
import { bindIpcParser, bindNoArgsIpc } from './ipc/contract'
import { VOICE_MAX_CHUNK_BYTES, voiceInputIpc } from './voice-input'

const sessionId = z.string().uuid()
const pcm = z
  .instanceof(Uint8Array)
  .refine((bytes) => bytes.byteLength > 0 && bytes.byteLength <= VOICE_MAX_CHUNK_BYTES, {
    message: '音频块大小无效',
  })
  .refine((bytes) => bytes.byteLength % 2 === 0, { message: '音频块必须是 16-bit PCM' })

export const voiceInputIpcContracts = {
  status: bindNoArgsIpc(voiceInputIpc.status),
  install: bindNoArgsIpc(voiceInputIpc.install),
  start: bindNoArgsIpc(voiceInputIpc.start),
  push: bindIpcParser(voiceInputIpc.push, (args) =>
    z.tuple([sessionId, z.number().int().min(0).max(1_000_000), pcm]).parse(args),
  ),
  finish: bindIpcParser(voiceInputIpc.finish, (args) => z.tuple([sessionId]).parse(args)),
  cancel: bindIpcParser(voiceInputIpc.cancel, (args) => z.tuple([sessionId]).parse(args)),
  openMicrophoneSettings: bindNoArgsIpc(voiceInputIpc.openMicrophoneSettings),
}
