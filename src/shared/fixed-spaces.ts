import type { FixedSpaces } from './ipc/workspace-state'

export const fixedSpaceRoles = [
  'personal',
  'company',
  'hub',
  'hosts',
  'settings',
  'memory',
] as const
export type FixedSpaceRole = (typeof fixedSpaceRoles)[number]

export function fixedSpaceRefs(spaces?: FixedSpaces | null) {
  return fixedSpaceRoles.flatMap((role) => spaces?.[role] ?? [])
}

export function findFixedSpaceRoleByPath(
  spaces: FixedSpaces | null | undefined,
  path: string,
): FixedSpaceRole | null {
  return fixedSpaceRoles.find((role) => spaces?.[role]?.workspacePath === path) ?? null
}

export function isFixedSpacePath(spaces: FixedSpaces | null | undefined, path: string) {
  return findFixedSpaceRoleByPath(spaces, path) !== null
}
