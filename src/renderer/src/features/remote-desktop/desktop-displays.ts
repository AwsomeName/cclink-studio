// Display choice on a Mac with several displays. The display list comes from the Mac's
// DisplayInfo2 (see the noVNC patch); the Tab keeps only which display it wants, as a role,
// because display ids change when the Mac locks its screen or its displays are rearranged.

/** One display as the Mac reports it: position in points on its desktop, size in pixels. */
export interface RemoteDisplay {
  id: number
  main: boolean
  scale: number
  x: number
  y: number
  width: number
  height: number
}

/** What a Tab asks for: all displays combined, or a display found again by its role. */
export type DisplayPreference = 'all' | { main: boolean; rank: number }

export interface DisplayOption {
  id: number
  main: boolean
  label: string
  /** Short mark for the layout map: 主, 右, 左 2, … */
  mark: string
  width: number
  height: number
}

const pointWidth = (d: RemoteDisplay): number => d.width / (d.scale > 0 ? d.scale : 1)
const pointHeight = (d: RemoteDisplay): number => d.height / (d.scale > 0 ? d.scale : 1)
const byPosition = (a: RemoteDisplay, b: RemoteDisplay): number => a.x - b.x || a.y - b.y

/** The main display, when the Mac marks exactly one. */
export function mainDisplay(displays: readonly RemoteDisplay[]): RemoteDisplay | null {
  const marked = displays.filter((d) => d.main)
  return marked.length === 1 ? marked[0] : null
}

function sameKind(displays: readonly RemoteDisplay[], main: boolean): RemoteDisplay[] {
  return displays.filter((d) => d.main === main).sort(byPosition)
}

export function displayRole(
  displays: readonly RemoteDisplay[],
  id: number,
): { main: boolean; rank: number } | null {
  const display = displays.find((d) => d.id === id)
  if (!display) return null
  return { main: display.main, rank: sameKind(displays, display.main).indexOf(display) }
}

/**
 * Which display to show for a preference: a display id, or null for all combined. Without a
 * preference the main display is shown. A display that is gone falls back to the main one.
 * With fewer than two displays there is nothing to choose and everything is shown.
 */
export function resolveDisplay(
  displays: readonly RemoteDisplay[],
  preference: DisplayPreference | undefined,
): { id: number | null; fellBack: boolean } {
  if (displays.length < 2 || preference === 'all') return { id: null, fellBack: false }
  const main = mainDisplay(displays)
  if (!preference) return { id: main?.id ?? null, fellBack: false }
  const found = sameKind(displays, preference.main)[preference.rank]
  if (found) return { id: found.id, fellBack: false }
  return { id: main?.id ?? null, fellBack: true }
}

type Side = '右侧' | '左侧' | '上方' | '下方'

function sideOf(display: RemoteDisplay, main: RemoteDisplay): Side {
  const dx = display.x + pointWidth(display) / 2 - (main.x + pointWidth(main) / 2)
  const dy = display.y + pointHeight(display) / 2 - (main.y + pointHeight(main) / 2)
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? '右侧' : '左侧'
  return dy >= 0 ? '下方' : '上方'
}

/**
 * Menu entries, left to right. The Mac reports no display names, so displays are named by
 * where they sit next to the main display; several on one side are numbered.
 */
export function displayOptions(displays: readonly RemoteDisplay[]): DisplayOption[] {
  if (displays.length < 2) return []
  const ordered = [...displays].sort(byPosition)
  const main = mainDisplay(displays)
  if (!main) {
    return ordered.map((d, i) => ({
      id: d.id,
      main: false,
      label: `显示器 ${i + 1}`,
      mark: String(i + 1),
      width: d.width,
      height: d.height,
    }))
  }
  const sides = new Map<number, Side>()
  for (const d of ordered) if (d !== main) sides.set(d.id, sideOf(d, main))
  return ordered.map((d) => {
    const side = sides.get(d.id)
    if (!side) {
      return { id: d.id, main: true, label: '主屏', mark: '主', width: d.width, height: d.height }
    }
    const peers = ordered.filter((other) => sides.get(other.id) === side)
    const number = peers.length > 1 ? ` ${peers.indexOf(d) + 1}` : ''
    return {
      id: d.id,
      main: false,
      label: `${side}屏${number}`,
      mark: `${side[0]}${number}`,
      width: d.width,
      height: d.height,
    }
  })
}

/** The size of the picture with all displays combined, as the Mac lays them out. */
export function combinedSize(displays: readonly RemoteDisplay[]): {
  width: number
  height: number
} {
  if (displays.length === 0) return { width: 0, height: 0 }
  const scale = Math.max(...displays.map((d) => (d.scale > 0 ? d.scale : 1)))
  const left = Math.min(...displays.map((d) => d.x))
  const top = Math.min(...displays.map((d) => d.y))
  const right = Math.max(...displays.map((d) => d.x + pointWidth(d)))
  const bottom = Math.max(...displays.map((d) => d.y + pointHeight(d)))
  return { width: Math.round((right - left) * scale), height: Math.round((bottom - top) * scale) }
}

/** Boxes for the layout map, fitted into width × height with the desktop's proportions. */
export function layoutBoxes(
  displays: readonly RemoteDisplay[],
  width: number,
  height: number,
  gap = 2,
): Array<{ id: number; left: number; top: number; width: number; height: number }> {
  if (displays.length === 0) return []
  const left = Math.min(...displays.map((d) => d.x))
  const top = Math.min(...displays.map((d) => d.y))
  const spanX = Math.max(...displays.map((d) => d.x + pointWidth(d))) - left
  const spanY = Math.max(...displays.map((d) => d.y + pointHeight(d))) - top
  const ratio = Math.min(width / spanX, height / spanY)
  const offsetX = (width - spanX * ratio) / 2
  const offsetY = (height - spanY * ratio) / 2
  return displays.map((d) => ({
    id: d.id,
    left: Math.round(offsetX + (d.x - left) * ratio + gap / 2),
    top: Math.round(offsetY + (d.y - top) * ratio + gap / 2),
    width: Math.max(4, Math.round(pointWidth(d) * ratio - gap)),
    height: Math.max(4, Math.round(pointHeight(d) * ratio - gap)),
  }))
}

/** A persisted preference, read back from workspace state; anything malformed means default. */
export function normalizeDisplayPreference(value: unknown): DisplayPreference | undefined {
  if (value === 'all') return 'all'
  if (!value || typeof value !== 'object') return undefined
  const { main, rank } = value as Record<string, unknown>
  if (typeof main !== 'boolean' || !Number.isInteger(rank) || (rank as number) < 0) return undefined
  return { main, rank: rank as number }
}

/** Bounded, untrusted input from the remote: keep only well-formed displays. */
export function sanitizeDisplays(value: unknown): RemoteDisplay[] {
  if (!Array.isArray(value)) return []
  const out: RemoteDisplay[] = []
  for (const item of value.slice(0, 16)) {
    if (!item || typeof item !== 'object') continue
    const d = item as Record<string, unknown>
    const numbers = [d.id, d.scale, d.x, d.y, d.width, d.height]
    if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) continue
    const display = {
      id: d.id as number,
      main: d.main === true,
      scale: d.scale as number,
      x: d.x as number,
      y: d.y as number,
      width: d.width as number,
      height: d.height as number,
    }
    if (display.width <= 0 || display.height <= 0 || display.scale <= 0) continue
    if (out.some((other) => other.id === display.id)) continue
    out.push(display)
  }
  return out
}

export function sameDisplays(a: readonly RemoteDisplay[], b: readonly RemoteDisplay[]): boolean {
  return (
    a.length === b.length &&
    a.every((d, i) => {
      const o = b[i]
      return (
        d.id === o.id &&
        d.main === o.main &&
        d.scale === o.scale &&
        d.x === o.x &&
        d.y === o.y &&
        d.width === o.width &&
        d.height === o.height
      )
    })
  )
}
