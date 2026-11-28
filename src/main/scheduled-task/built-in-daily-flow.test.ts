import { describe, expect, it } from 'vitest'
import {
  BUILT_IN_CATCH_UP_DELAY_MS,
  planBuiltInDailyFlow,
  resolveDueBuiltInFlow,
  type BuiltInDailySchedule,
} from './built-in-daily-flow'

const schedule: BuiltInDailySchedule = {
  time: '06:10',
  timezone: 'Asia/Shanghai',
  catchUp: true,
}
// Shanghai = UTC+8.
const at = (local: string) => Date.parse(`${local}+08:00`)

describe('planBuiltInDailyFlow', () => {
  it('catches up today 30 s after startup when the time has passed', () => {
    const now = at('2026-11-28T23:22:00')
    expect(planBuiltInDailyFlow(schedule, now, true)).toEqual({
      dueAt: now + BUILT_IN_CATCH_UP_DELAY_MS,
      trigger: 'catch-up',
      scheduledFor: at('2026-11-28T06:10:00'),
    })
  })

  it('waits for today when started before the time', () => {
    const now = at('2026-11-28T05:00:00')
    expect(planBuiltInDailyFlow(schedule, now, true)).toEqual({
      dueAt: at('2026-11-28T06:10:00'),
      trigger: 'scheduled',
      scheduledFor: at('2026-11-28T06:10:00'),
    })
  })

  it('plans tomorrow without catch-up when it is off or not at startup', () => {
    const now = at('2026-11-28T23:22:00')
    const tomorrow = at('2026-11-29T06:10:00')
    expect(planBuiltInDailyFlow({ ...schedule, catchUp: false }, now, true)?.dueAt).toBe(tomorrow)
    expect(planBuiltInDailyFlow(schedule, now, false)?.dueAt).toBe(tomorrow)
  })

  it('treats just after midnight as a new day that has not reached its time', () => {
    const now = at('2026-11-29T00:05:00')
    expect(planBuiltInDailyFlow(schedule, now, true)).toMatchObject({
      trigger: 'scheduled',
      dueAt: at('2026-11-29T06:10:00'),
    })
  })
})

describe('resolveDueBuiltInFlow', () => {
  const plan = {
    dueAt: at('2026-11-28T06:10:00'),
    trigger: 'scheduled' as const,
    scheduledFor: at('2026-11-28T06:10:00'),
  }

  it('runs a scheduled occurrence that is still today, even late after sleep', () => {
    expect(resolveDueBuiltInFlow(plan, schedule, at('2026-11-28T09:00:00'))).toEqual({
      trigger: 'scheduled',
      scheduledFor: plan.scheduledFor,
    })
  })

  it('turns an occurrence slept past into a later day into that day’s catch-up', () => {
    expect(resolveDueBuiltInFlow(plan, schedule, at('2026-11-29T08:00:00'))).toEqual({
      trigger: 'catch-up',
      scheduledFor: at('2026-11-29T06:10:00'),
    })
    expect(
      resolveDueBuiltInFlow(plan, { ...schedule, catchUp: false }, at('2026-11-29T08:00:00')),
    ).toBeNull()
    // Next day, before its time: nothing now; the replan waits for 06:10.
    expect(resolveDueBuiltInFlow(plan, schedule, at('2026-11-29T05:00:00'))).toBeNull()
  })

  it('drops a catch-up that crossed midnight before it fired', () => {
    const catchUp = {
      dueAt: at('2026-11-28T23:59:50'),
      trigger: 'catch-up' as const,
      scheduledFor: at('2026-11-28T06:10:00'),
    }
    expect(resolveDueBuiltInFlow(catchUp, schedule, at('2026-11-29T00:00:20'))).toBeNull()
  })
})
