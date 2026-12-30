export type LocalService = 'managed' | 'registered' | 'checklist' | 'tasks'
export type HostingTarget =
  | { platform: 'cloudflare'; id?: string; add?: boolean }
  | { platform: 'local-service'; service?: LocalService }
  | { platform: 'google-cloud-run' }

export type BackendPlatform = HostingTarget['platform']
export type BackendPlatformDescriptor = {
  platform: BackendPlatform
  label: string
  availability: 'available' | 'planned'
  actions: readonly (
    | 'discover'
    | 'bind'
    | 'inspect'
    | 'logs'
    | 'usage'
    | 'versions'
    | 'deploy'
    | 'rollback'
    | 'start'
    | 'stop'
  )[]
}
export const backendPlatforms = {
  cloudflare: {
    platform: 'cloudflare',
    label: 'Cloudflare',
    availability: 'available',
    actions: ['discover', 'bind', 'inspect', 'logs', 'usage', 'versions', 'deploy', 'rollback'],
  },
  'local-service': {
    platform: 'local-service',
    label: '本机',
    availability: 'available',
    actions: ['start', 'stop'],
  },
  'google-cloud-run': {
    platform: 'google-cloud-run',
    label: 'Google Cloud Run',
    availability: 'planned',
    actions: [],
  },
} as const satisfies Record<BackendPlatform, BackendPlatformDescriptor>
