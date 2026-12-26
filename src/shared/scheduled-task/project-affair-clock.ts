/** An internal scheduled registration, never dispatched as a generic Agent prompt. */
export const affairClockId = (id: string) => id + '-aff'
export const isAffairClock = (id?: string) =>
  !!id && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}-aff$/.test(id)
export const affairIdFromClock = (id: string) => (isAffairClock(id) ? id.slice(0, -4) : undefined)
