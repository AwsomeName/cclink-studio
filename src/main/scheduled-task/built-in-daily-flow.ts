import { calculateNextRunAt } from '../../shared/scheduled-task/schedule-calculator'

/**
 * A daily flow built into Studio (ADR 0029). The scheduled task service only decides when it
 * fires; the flow's own service owns execution, the "already done today" check and run records.
 */
export interface BuiltInDailySchedule {
  /** HH:MM in `timezone`. */
  time: string
  timezone: string
  /** Studio was not running at `time`: start today's run shortly after the scheduler starts. */
  catchUp: boolean
}

export type BuiltInDailyTrigger = 'scheduled' | 'catch-up'

export interface BuiltInDailyFlow {
  id: string
  /** Read fresh on every evaluation; null = off. */
  onWake?(timestamp: number): void
  nextWakeAt?(): number | undefined
  readSchedule(): Promise<BuiltInDailySchedule | null>
  /** Must return quickly; the flow decides itself whether today still needs a run. */
  trigger(trigger: BuiltInDailyTrigger, scheduledFor: number): Promise<void>
}

export interface BuiltInDailyPlan {
  dueAt: number
  trigger: BuiltInDailyTrigger
  /** The occurrence this firing stands for. */
  scheduledFor: number
}

/** Delay before a startup catch-up, so the workbench and Agent finish settling first. */
export const BUILT_IN_CATCH_UP_DELAY_MS = 30_000

/** Longest single wait while a built-in flow is planned; sleep pauses monotonic timers. */
export const BUILT_IN_MAX_TIMER_MS = 5 * 60_000

const dailySchedule = (schedule: BuiltInDailySchedule) =>
  ({ kind: 'daily', time: schedule.time, timezone: schedule.timezone }) as const

export function scheduleDay(timezone: string, epoch: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(epoch))
}

/** Today's occurrence when it has already passed, else null. */
export function passedTodayOccurrence(schedule: BuiltInDailySchedule, now: number): number | null {
  const occurrence = calculateNextRunAt(dailySchedule(schedule), now - 86_400_000)
  if (occurrence === null || occurrence > now) return null
  return scheduleDay(schedule.timezone, occurrence) === scheduleDay(schedule.timezone, now)
    ? occurrence
    : null
}

/** The next firing. `atStartup` allows today's catch-up when the time has passed. */
export function planBuiltInDailyFlow(
  schedule: BuiltInDailySchedule,
  now: number,
  atStartup: boolean,
): BuiltInDailyPlan | null {
  if (atStartup && schedule.catchUp) {
    const passed = passedTodayOccurrence(schedule, now)
    if (passed !== null)
      return { dueAt: now + BUILT_IN_CATCH_UP_DELAY_MS, trigger: 'catch-up', scheduledFor: passed }
  }
  const next = calculateNextRunAt(dailySchedule(schedule), now)
  return next === null ? null : { dueAt: next, trigger: 'scheduled', scheduledFor: next }
}

/**
 * What to do when a planned firing comes due. A scheduled occurrence still on today runs as
 * scheduled; one the computer slept past into a later day becomes today's catch-up (if allowed).
 */
export function resolveDueBuiltInFlow(
  plan: BuiltInDailyPlan,
  schedule: BuiltInDailySchedule,
  now: number,
): { trigger: BuiltInDailyTrigger; scheduledFor: number } | null {
  if (plan.trigger === 'catch-up') {
    // Catch-up only stands for today; a day boundary since planning makes it stale.
    return scheduleDay(schedule.timezone, plan.scheduledFor) === scheduleDay(schedule.timezone, now)
      ? { trigger: 'catch-up', scheduledFor: plan.scheduledFor }
      : null
  }
  if (scheduleDay(schedule.timezone, plan.scheduledFor) === scheduleDay(schedule.timezone, now))
    return { trigger: 'scheduled', scheduledFor: plan.scheduledFor }
  if (!schedule.catchUp) return null
  const passed = passedTodayOccurrence(schedule, now)
  return passed === null ? null : { trigger: 'catch-up', scheduledFor: passed }
}
