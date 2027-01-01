import type { Command } from '../../stores/command-store'
export function resolveCommandAvailability(
  commands: readonly Command[],
  commandId: string,
): { enabled: boolean; reason?: string } {
  const command = commands.find((candidate) => candidate.id === commandId)
  if (!command?.enabled) return { enabled: true }
  const result = command.enabled({ source: 'toolbar' })
  return typeof result === 'boolean' ? { enabled: result } : result
}
