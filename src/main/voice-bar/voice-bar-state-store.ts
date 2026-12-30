import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { VoiceBarPosition } from '../../shared/voice-bar'

const ratio = z.number().finite().min(0).max(1)
const positionSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('anchored') }).passthrough(),
  z.object({ mode: z.literal('free'), xRatio: ratio, yRatio: ratio }).passthrough(),
])
const fileSchema = z
  .object({
    schemaVersion: z.literal(1),
    accounts: z.record(z.string(), z.object({ position: positionSchema.optional() }).passthrough()),
  })
  .passthrough()

export function accountScope(id?: string | null): string {
  return id ? 'u-' + createHash('sha256').update(id).digest('hex').slice(0, 16) : 'local'
}

// Small local snapshot. Only a completed drag or reset writes it, never a layout pass.
export class VoiceBarStateStore {
  private readonly file: string
  private state: z.infer<typeof fileSchema> = { schemaVersion: 1, accounts: {} }
  constructor(directory: string) {
    this.file = join(directory, 'voice-bar-state.json')
    let raw: string
    try {
      raw = readFileSync(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    try {
      this.state = fileSchema.parse(JSON.parse(raw))
    } catch {
      renameSync(this.file, this.file + '.corrupt-' + randomUUID())
      console.warn('[VoiceBar] 已备份损坏的位置文件，使用默认位置')
    }
  }
  read(scope: string): VoiceBarPosition {
    return this.state.accounts[scope]?.position ?? { mode: 'anchored' }
  }
  save(scope: string, position: VoiceBarPosition): void {
    const account = this.state.accounts[scope]
    const extras: Record<string, unknown> = { ...account?.position }
    delete extras.xRatio
    delete extras.yRatio
    const next = {
      ...this.state,
      accounts: {
        ...this.state.accounts,
        [scope]: { ...account, position: { ...extras, ...position } },
      },
    }
    const tmp = this.file + '.' + randomUUID()
    try {
      writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' })
      renameSync(tmp, this.file)
      this.state = next
    } finally {
      rmSync(tmp, { force: true })
    }
  }
}
