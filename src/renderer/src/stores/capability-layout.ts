/** Layout only. The current workspace supplies the actual capabilities and actions. */
export interface CapabilityLayout {
  legacy: boolean
  order: string[]
  visible: string[]
  hidden: string[]
}
export const defaultCapabilities = (): CapabilityLayout => ({
  legacy: false,
  order: [],
  visible: [],
  hidden: [],
})

const validKey = (id: unknown): id is string =>
  typeof id === 'string' && /^[\p{L}\p{N}:-]{1,96}$/u.test(id)
export function migratePanelId(id: string) {
  switch (id) {
    case 'new-terminal':
      return 'terminal'
    case 'workspace-apps':
    case 'apps':
      return 'frontend-hosting'
    case 'workspace-services':
    case 'services':
    case 'cloud-services':
      return 'backend-hosting'
    case 'longterm':
      return 'scheduled-tasks'
    default:
      return id
  }
}
const keys = (raw: unknown) =>
  Array.isArray(raw)
    ? [
        ...new Set(
          raw
            .filter(validKey)
            .filter((id) => id !== 'promotion' && id !== 'article-publishing')
            .map(migratePanelId),
        ),
      ]
    : []

export function readCapabilities(raw: unknown, legacyHidden?: string[]): CapabilityLayout {
  if (raw === undefined && legacyHidden)
    return { ...defaultCapabilities(), legacy: true, hidden: keys(legacyHidden) }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultCapabilities()
  const value = raw as Partial<CapabilityLayout>
  const visible = keys(value.visible)
  const hidden = keys(value.hidden)
  return {
    legacy: value.legacy === true,
    order: keys(value.order),
    visible,
    hidden: hidden.filter(
      (id) =>
        !['terminal', 'scheduled-tasks', 'backend-hosting', 'frontend-hosting'].includes(id) ||
        !visible.includes(id),
    ),
  }
}

const diarySchedule = 'diary:定时整理'
export const hasDiarySchedule = (entries: Placement[]) =>
  entries.some((item) => item.id === diarySchedule)

// The diary already has a schedule page. Keep its own id for pinning and dragging.
export function diaryScheduleLayout(layout: CapabilityLayout): CapabilityLayout {
  const old = 'scheduled-tasks'
  if (!layout.visible.includes(old) && !layout.order.includes(old)) return layout
  const alias = (ids: string[]) => [...new Set(ids.map((id) => (id === old ? diarySchedule : id)))]
  return {
    ...layout,
    order: alias(layout.order),
    visible: alias([...layout.visible, old]),
    hidden: layout.hidden.filter((id) => id !== diarySchedule && id !== old),
  }
}

export interface Placement {
  id: string
  locked?: boolean
  directoryOnly?: boolean
  recommended?: boolean
  legacy?: boolean
}

export function layoutEntries<T extends Placement>(items: T[], layout: CapabilityLayout) {
  const hidden = new Set(layout.hidden)
  const visible = new Set(layout.visible)
  const pinned: T[] = [],
    others: T[] = []
  for (const item of items) {
    const preset = layout.legacy ? item.legacy !== false : item.recommended !== false
    const show =
      !item.directoryOnly &&
      (item.locked || (!hidden.has(item.id) && (visible.has(item.id) || preset)))
    ;(show ? pinned : others).push(item)
  }
  const order = new Map(layout.order.map((id, i) => [id, i]))
  const appended = new Map(layout.visible.map((id, i) => [id, i]))
  const position = (id: string) => order.get(id) ?? order.size + (appended.get(id) ?? -1) + 1
  pinned.sort((a, b) => position(a.id) - position(b.id))
  // The ordinary workspace view precedes every saved order, including legacy layouts.
  const home = pinned.findIndex((item) => item.id === 'default')
  if (home > 0) pinned.unshift(...pinned.splice(home, 1))
  // Existing explicit orders put every new item last. Only supply the initial
  // slot until a drag or an explicit visibility choice has recorded this item.
  const app = 'app-development'
  const index = pinned.findIndex((item) => item.id === app)
  if (index >= 0 && !order.has(app) && !visible.has(app)) {
    const [item] = pinned.splice(index, 1)
    pinned.splice(1, 0, item!)
  }
  return { pinned, others, movable: pinned.filter((item) => !item.locked) }
}

export function moveCapability(
  layout: CapabilityLayout,
  pinned: Placement[],
  from: string,
  to: string,
) {
  const ids = pinned.filter((item) => !item.locked).map((item) => item.id)
  const next = ids.slice()
  const i = ids.indexOf(from),
    j = ids.indexOf(to)
  if (i < 0 || j < 0 || i === j) return layout
  next.splice(i, 1)
  next.splice(j, 0, from)
  // Retain positions of temporarily unavailable items.
  const current = new Set(ids)
  const slots = [...new Set([...layout.order, ...pinned.map((item) => item.id)])]
  let n = 0
  return { ...layout, order: slots.map((id) => (current.has(id) ? next[n++] : id)) }
}

export function setCapabilityVisible(layout: CapabilityLayout, id: string, show: boolean) {
  if (!validKey(id)) return layout
  if (id === diarySchedule) layout = diaryScheduleLayout(layout)
  const visible = new Set(layout.visible),
    hidden = new Set(layout.hidden)
  if (show) {
    visible.add(id)
    hidden.delete(id)
  } else {
    hidden.add(id)
    visible.delete(id)
  }
  return {
    ...layout,
    order: layout.order.filter((key) => key !== id),
    visible: [...visible],
    hidden: [...hidden],
  }
}
