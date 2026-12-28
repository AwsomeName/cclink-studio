/** An internal scheduled registration, never dispatched as a generic Agent prompt. */
export const historicalAffairNotice = '历史周期交办只读。如需定时执行，请在定时任务中新建。'
export const isAffairClock = (id?: string) =>
  !!id && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}-aff$/.test(id)
export const affairIdFromClock = (id: string) => (isAffairClock(id) ? id.slice(0, -4) : undefined)
