/** Login link text stays in main. Only a qr reply carries a reversible matrix for the open dialog. */
export type AccessRoute = 'relay' | 'lan'
export type AccessAction =
  | { action: 'inspect' | 'refresh' }
  | { action: 'enable'; route: 'relay'; restore?: 'lan' }
  | { action: 'enable'; route: 'lan'; restartConfirmed: true; restore?: 'relay' }
  | { action: 'copy' | 'qr'; route: AccessRoute; origin: string }

/** Grants the same whole-machine access as the login link. Never log, store or cache it. */
export interface AccessQr {
  /** Modules per side, excluding the quiet zone. */
  size: number
  /** Row-major, '1' is dark. */
  modules: string
}

export function isAccessQr(value: unknown): value is AccessQr {
  if (!value || typeof value !== 'object' || !('size' in value) || !('modules' in value))
    return false
  const { size, modules } = value
  return (
    typeof size === 'number' &&
    Number.isInteger(size) &&
    size >= 21 &&
    size <= 177 &&
    (size - 17) % 4 === 0 &&
    typeof modules === 'string' &&
    modules.length === size * size &&
    !/[^01]/.test(modules)
  )
}

export interface AccessEndpoint {
  route: AccessRoute
  origin: string
}
export type RouteState =
  | 'off'
  | 'saved'
  | 'ready'
  | 'connecting'
  | 'offline'
  | 'blocked'
  | 'v2'
  | 'unknown'
export type RouteStates = Record<AccessRoute, RouteState>
export interface AccessStatus {
  state:
    | 'unsupported'
    | 'missing'
    | 'conflict'
    | 'idle'
    | 'unchecked'
    | 'busy'
    | 'ready'
    | 'unknown'
  routes?: RouteStates
  endpoints?: AccessEndpoint[]
  message?: string
  copied?: boolean
  /** Only in the reply to a successful qr action. */
  qr?: AccessQr
}
