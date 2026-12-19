/** No process identifiers, files, arguments or connection credentials cross this boundary. */
export type DesktopAction = 'inspect' | 'open'
export interface LocalDesktopStatus {
  state:
    | 'unsupported'
    | 'no-desktop'
    | 'no-launcher'
    | 'conflict'
    | 'unknown'
    | 'closed'
    | 'running'
    | 'managed'
    | 'starting'
    | 'failed'
    | 'unconfirmed'
  version?: string
  host?: 'running' | 'stopped'
}
