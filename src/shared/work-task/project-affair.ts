/** Project-native affairs use the identity document as their stable tab / session target. */
export function isProjectAffairPath(path?: string): boolean {
  return !!path && /[/\\]交办[/\\][^/\\]+[/\\]事务\.md$/.test(path)
}

export interface ProjectAffairItem {
  kind?: 'work' | 'longterm'
  mode?: import('./work-task-file').WorkTaskMode
  path: string
  title: string
  id: string | null
  activity?: string
  error?: string
}

export interface ProjectAffairSnapshot {
  path: string
  relativePath: string
  id: string
  title: string
  goal: string
  plan: string
  hash: string
  history: string
  progress: string
  execution?: ProjectExecution
  warning?: string
  legacyFiles?: { label: string; path: string }[]
}

export interface CreateProjectAffair {
  root: string
  title: string
  goal: string
  acceptance: string
  schedule?: import('./longterm-task-file').LongtermSchedule
  codePaths?: string
}
export interface SaveProjectPlan {
  path: string
  id: string
  expectedHash: string
  plan: string
}

export interface ProjectAdvance {
  path: string
  id: string
  revision: string
  action:
    | 'trial'
    | 'enable'
    | 'disable'
    | 'resolve'
    | 'single'
    | 'auto'
    | 'pause'
    | 'reviewed'
    | 'reject'
    | 'merge'
    | 'reconcile'
  reason?: string
}
export interface ProjectExecution {
  revision: string
  period?: AffairPeriod
  code?: CodeExecution
  status: 'approval' | 'ready' | 'running' | 'stopping' | 'paused' | 'decision' | 'done'
  message: string
  step: number
  steps: string[]
  sources: string[]
  stalls: number
  attempt: number
  reviewing: boolean
  blocked?: string
  output?: string
  report?: string
}

export interface CodeGate {
  name: 'typecheck' | 'test'
  exitCode: number
  detail: string
}
export interface CodeExecution {
  base: string
  commands: string[]
  diff?: string
  gates?: CodeGate[]
  reviewed: boolean
  merging: boolean
  sensitive: boolean
}

export interface AffairPeriod {
  schedule: import('./longterm-task-file').LongtermSchedule
  enabled: boolean
  nextRunAt: number | null
  pending?: boolean
  changed?: boolean
  latest?: string
  round?: number
  issue?: string
  rounds: AffairRound[]
}
export interface AffairRound {
  number: number
  trigger: 'manual' | 'scheduled' | 'catch-up'
  time: number
  status: 'active' | 'done' | 'decision' | 'paused'
  output?: string
  message: string
}
