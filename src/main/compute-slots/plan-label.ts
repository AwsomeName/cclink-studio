import { maskComputeSlotEmail } from '../../shared/compute-slots'

/** Codex plan codes as shown to people; raw codes stay unchanged elsewhere. */
const CODEX_PLANS: Record<string, string | null> = {
  free: 'Free',
  go: 'Go',
  plus: 'Plus',
  prolite: 'Pro 5x',
  pro: 'Pro 20x',
  team: 'Team',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
  unknown: null,
}

export function formatPlan(runtimeId: string, plan: string | null | undefined): string | null {
  if (!plan) return null
  if (runtimeId === 'codex' && plan in CODEX_PLANS) return CODEX_PLANS[plan]
  return plan
}

/** Account label for the board: e-mail addresses are always masked, wherever they appear. */
export function accountLabel(
  email: string | null | undefined,
  label: string | null | undefined,
): string {
  if (email) return maskComputeSlotEmail(email)
  if (label) return label.includes('@') ? maskComputeSlotEmail(label) : label
  return '已登录（未提供账号名）'
}
