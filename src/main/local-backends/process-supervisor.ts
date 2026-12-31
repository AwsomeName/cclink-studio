import { z } from 'zod'
import { portNumber } from '../../shared/local-backends'
const pid = z.number().int().min(2)
export const runRecord = z
  .strictObject({
    id: z.string().uuid(),
    runId: z.string().uuid(),
    pid,
    group: pid,
    started: z.string(),
    executable: z.string(),
    cwd: z.string(),
    stdoutPath: z.string(),
    port: portNumber.optional(),
  })
  .refine((r) => r.pid === r.group)
export type RunRecord = z.infer<typeof runRecord>
export type Exit = { code: number | null; signal: string | null }
export type RunRef = RunRecord & { exit?: Promise<Exit> }
export type Launch = Omit<RunRecord, 'pid' | 'group' | 'started'> & {
  args: string[]
  env: Record<string, string>
  stderrPath: string
}
export interface LocalProcessSupervisor {
  start(input: Launch): Promise<RunRef>
  inspect(ref: RunRef): Promise<{ alive: boolean; pids: number[]; cpu?: number; rss?: number }>
  stop(ref: RunRef, graceMs: number): Promise<void>
  onExit(ref: RunRef, listener: (exit: Exit) => void): () => void
  findLeftovers(records: RunRecord[]): Promise<{ owned: RunRef[]; unverified: RunRecord[] }>
}
