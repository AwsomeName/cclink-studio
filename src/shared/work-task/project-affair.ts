/** Project-native affairs use the identity document as their stable tab / session target. */
export function isProjectAffairPath(path?: string): boolean {
  return !!path && /[/\\]交办[/\\][^/\\]+[/\\]事务\.md$/.test(path)
}

export interface ProjectAffairItem {
  path: string
  title: string
  id: string | null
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
  warning?: string
}

export interface CreateProjectAffair {
  root: string
  title: string
  goal: string
  acceptance: string
}
export interface SaveProjectPlan {
  path: string
  id: string
  expectedHash: string
  plan: string
}
