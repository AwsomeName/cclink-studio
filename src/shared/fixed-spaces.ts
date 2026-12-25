import type { FixedSpaces } from './ipc/workspace-state'

export const fixedSpaceRoles = ['personal', 'company', 'hub', 'hosts', 'settings'] as const
export type FixedSpaceRole = (typeof fixedSpaceRoles)[number]

export function fixedSpaceRefs(spaces?: FixedSpaces | null) {
  return fixedSpaceRoles.flatMap((role) => spaces?.[role] ?? [])
}

export function isFixedSpacePath(spaces: FixedSpaces | null | undefined, path: string) {
  return fixedSpaceRefs(spaces).some((ref) => ref.workspacePath === path)
}
