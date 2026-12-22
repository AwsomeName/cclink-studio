/** The host owns both the network listeners and the remote secret. Never send links over IPC. */
export type AccessRoute = 'relay' | 'lan'
export type AccessAction =
  | { action: 'inspect' | 'refresh' }
  | { action: 'enable'; route: 'relay'; restore?: 'lan' }
  | { action: 'enable'; route: 'lan'; restartConfirmed: true; restore?: 'relay' }
  | { action: 'copy'; route: AccessRoute; origin: string }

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
}
