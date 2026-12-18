/** The same native Codex request is used by the local app-server and by CodexHost. */
export function expandsCodexGrant(params: Record<string, unknown>) {
  return Boolean(params.networkApprovalContext || params.additionalPermissions || params.grantRoot)
}

export function codexCommand(params: Record<string, unknown>) {
  return { toolName: 'Bash' as const, params: { command: params.command, cwd: params.cwd } }
}

export function codexPatch(changes: Record<string, unknown>[]) {
  const destructive = changes.some(
    ({ kind }) => !!kind && typeof kind === 'object' && 'type' in kind && kind.type === 'delete',
  )
  return {
    toolName: 'Codex 文件修改' as const,
    params: { changes },
    riskLevel: destructive ? ('destructive' as const) : ('write' as const),
  }
}
