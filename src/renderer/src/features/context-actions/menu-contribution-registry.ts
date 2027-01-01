import { create } from 'zustand'
import type { CommandContext, ContextTargetKind } from './context-target'

/** One row of a second-level list; its value reaches the command as `inputValue`. */
export interface MenuChoice {
  value: string
  label: string
}

export interface MenuContribution {
  id: string
  targetKinds: ContextTargetKind[]
  group: string
  order: number
  commandId: string
  heading?: (context: CommandContext) => string | undefined
  hint?: string
  showShortcut?: boolean
  icon?: string
  menuIcon?: React.ComponentType<{ size?: number }>
  rowIcon?: React.ComponentType<{ size?: number }>
  when?: (context: CommandContext) => boolean
  inlineInput?: {
    ariaLabel: string
    initialValue: (context: CommandContext) => string
  }
  /** Opens a list in the same menu. Null or empty runs the command directly. */
  choices?: (context: CommandContext) => MenuChoice[] | null
}

interface MenuContributionRegistryState {
  contributions: MenuContribution[]
  registerContributions: (contributions: MenuContribution[]) => void
  unregisterContributions: (ids: string[]) => void
}

export const useMenuContributionRegistry = create<MenuContributionRegistryState>((set) => ({
  contributions: [],
  registerContributions: (contributions) =>
    set((state) => {
      const ids = new Set(contributions.map((item) => item.id))
      return {
        contributions: [
          ...state.contributions.filter((item) => !ids.has(item.id)),
          ...contributions,
        ],
      }
    }),
  unregisterContributions: (ids) =>
    set((state) => {
      const removed = new Set(ids)
      return { contributions: state.contributions.filter((item) => !removed.has(item.id)) }
    }),
}))

export interface MenuContributionResolutionFailure {
  contributionId: string
  message: string
}

export interface MenuContributionResolutionResult {
  contributions: MenuContribution[]
  failures: MenuContributionResolutionFailure[]
}

export function resolveMenuContributionResult(
  contributions: MenuContribution[],
  context: CommandContext,
): MenuContributionResolutionResult {
  const kind = context.target?.kind
  if (!kind) return { contributions: [], failures: [] }
  const resolved: MenuContribution[] = []
  const failures: MenuContributionResolutionFailure[] = []
  contributions.forEach((item) => {
    if (!item.targetKinds.includes(kind)) return
    try {
      if (item.when?.(context) === false) return
      resolved.push(item)
    } catch (error) {
      failures.push({
        contributionId: item.id,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  })
  resolved.sort((left, right) => left.group.localeCompare(right.group) || left.order - right.order)
  return { contributions: resolved, failures }
}

export function resolveMenuContributions(
  contributions: MenuContribution[],
  context: CommandContext,
): MenuContribution[] {
  return resolveMenuContributionResult(contributions, context).contributions
}
