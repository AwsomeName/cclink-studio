// Only built-in STEP operations may advance the watchdog. No free-form
// heartbeats, retries, or messages from the renderer or a modelling script.
export const FORM_PHASE_CPU_MS = 90_000
export const FORM_PHASE_WALL_MS = FORM_PHASE_CPU_MS * 2
export const formPhases = [
  '外形重建',
  '增材核对',
  '去料核对',
  '截面复测',
  '开槽及槽底核对',
  '开槽保护区核对',
] as const
export type FormPhase = (typeof formPhases)[number]
export type FormProgress = (phase: FormPhase) => void
