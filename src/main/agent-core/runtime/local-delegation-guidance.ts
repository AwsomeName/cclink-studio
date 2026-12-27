function guidance(prefix: string) {
  return (
    `用户要求向本机 Codex、Claude、agy 或 OpenCode 派发任务时，用 ${prefix}studio_delegate_start，让用户在「项目会话」查看并接管。对 agy，仅派发、后台执行或要求会话可见时用此工具（harness=agy）。` +
    `后台执行传 wait=false，用返回的 sessionId 经 ${prefix}studio_delegate_read 或 ${prefix}studio_delegate_wait 核验。` +
    '仅在用户明确要求直接运行 CLI 时用 shell 启动其他 AI，Studio 看不到这类会话。工具不可用或启动失败时如实说明，不得声称已派发。'
  )
}

export const LOCAL_DELEGATION_GUIDANCE = guidance('')

/** OpenCode adds the MCP server name to each tool name. */
export function localDelegationPrompt(tools: readonly { name: string }[], prefix = '') {
  return tools.some((tool) => tool.name === 'studio_delegate_start') ? guidance(prefix) : ''
}
