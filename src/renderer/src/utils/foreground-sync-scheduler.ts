import type { WindowApiContract } from '@shared/ipc/window'

export function createForegroundSyncScheduler(
  api: Pick<WindowApiContract, 'onForegroundChanged' | 'isForeground'>,
  {
    cadence,
    onActive,
    onTick,
  }: {
    cadence: 'hourly' | '15m' | null
    onActive: (firstUpdate: boolean) => void
    onTick: () => void
  },
): () => void {
  let active = false,
    disposed = false,
    received = false,
    first = true
  let timer: ReturnType<typeof setTimeout> | undefined
  let scheduleGeneration = 0
  function clear() {
    scheduleGeneration++
    clearTimeout(timer)
    timer = undefined
  }
  function schedule() {
    clear()
    if (!cadence || disposed || !active) return
    const gen = scheduleGeneration
    const current = () => !disposed && active && gen === scheduleGeneration
    const now = new Date()
    const delay =
      cadence === '15m'
        ? 15 * 60000
        : new Date(now).setHours(now.getHours() + 1, 0, 0, 0) - now.getTime()
    timer = setTimeout(async () => {
      if (!current()) return
      let foreground: boolean
      try {
        foreground = await api.isForeground()
      } catch {
        if (current()) schedule()
        return
      }
      // A blur followed by focus replaces the timer even while IPC is pending.
      if (!current()) return
      if (!foreground) {
        update(false)
        return
      }
      onTick()
      if (current()) schedule()
    }, delay)
  }
  function update(value: boolean) {
    const initial = first
    first = false
    if (disposed || active === value) return
    active = value
    if (!active) {
      clear()
      return
    }
    onActive(initial)
    schedule()
  }
  async function probeInitial() {
    const gen = scheduleGeneration
    const current = () => !disposed && !received && gen === scheduleGeneration
    let foreground: boolean
    try {
      foreground = await api.isForeground()
    } catch {
      if (cadence && current()) {
        clear()
        timer = setTimeout(probeInitial, 5000)
      }
      return
    }
    if (current()) update(foreground)
  }
  const off = api.onForegroundChanged((value) => {
    if (!received && first) clear()
    received = true
    update(value)
  })
  if (!received) void probeInitial()
  return () => {
    if (disposed) return
    disposed = true
    clear()
    off()
  }
}
