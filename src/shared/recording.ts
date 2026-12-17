export const recordingSpeeds = [1, 2, 5, 10, 30, 60] as const
export type RecordingSpeed = (typeof recordingSpeeds)[number]
export const recordingFps = 30

export type RecordingCommand =
  | { action: 'start'; workspacePath: string; speed: RecordingSpeed }
  | { action: 'status' }
  | { action: 'stop' | 'reveal'; id: string }

export type RecordingSnapshot =
  | { phase: 'idle' }
  | { phase: 'failed'; message: string }
  | {
      phase: 'starting' | 'recording' | 'saving' | 'saved'
      id: string
      workspacePath: string
      speed: RecordingSpeed
      elapsedMs: number
      frames: number
      fileName?: string
      message?: string
    }

export function parseRecordingCommand(args: unknown[]): [RecordingCommand] {
  const input = args[0]
  if (args.length === 1 && input && typeof input === 'object' && !Array.isArray(input)) {
    const { action, workspacePath, speed, id } = input as Record<string, unknown>
    const count = Object.keys(input).length
    if (action === 'status' && count === 1) return [{ action }]
    if (
      (action === 'stop' || action === 'reveal') &&
      count === 2 &&
      typeof id === 'string' &&
      /^[a-f0-9-]{36}$/.test(id)
    )
      return [{ action, id }]
    if (
      action === 'start' &&
      count === 3 &&
      typeof workspacePath === 'string' &&
      workspacePath.length > 0 &&
      workspacePath.length <= 4096 &&
      !workspacePath.includes('\0') &&
      recordingSpeeds.includes(speed as RecordingSpeed)
    )
      return [{ action, workspacePath, speed: speed as RecordingSpeed }]
  }
  throw new Error('录屏请求无效')
}
