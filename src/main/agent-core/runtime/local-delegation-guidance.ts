export const DELEGATED_TURN_GUIDANCE =
  '本轮由同项目另一会话委派，不是用户本人发言。有技术疑问时，用文字列出问题和可选方案。发起会话空闲时可以直接追问，正在等你时请在回复中提问并结束本轮。不要猜测，不要等待提问卡。需要授权、凭证、付款、发布或产品取舍时，写明需由用户决定。'

function guidance(prefix: string) {
  return (
    `用户要求向本机 Codex、Claude、agy 或 OpenCode 派发任务时，用 ${prefix}studio_delegate_start，让用户在「项目会话」查看并接管。对 agy，仅派发、后台执行或要求会话可见时用此工具（harness=agy）。` +
    `后台执行传 wait=false，用返回的 sessionId 经 ${prefix}studio_delegate_read 或 ${prefix}studio_delegate_wait 核验。` +
    `并行任务需一次汇总时，每次启动或追问传 wait=false、watch=false，再用 ${prefix}studio_delegate_watch 一次传入全部 sessionIds 和 mode=all。已结束的直接看返回快照，仍在运行的等汇总。取消盯防传 unwatch=true。` +
    `不确定会话 ID 时先用 ${prefix}studio_delegate_list。子会话显示 completed 也可能是在提问，读完再判断。常规技术问题用 ${prefix}studio_delegate_send 回答，授权、凭证、付款、发布或产品取舍转给用户，不能代批。` +
    '需要独立 Git 工作目录时给 start 传 worktree 短名，创建 delegate/<短名>，可传 base（默认当前执行目录 HEAD），不能与 reuseSession 同用。不复制依赖、不自动提交合并或推送。省略 worktree 时新委派沿用当前目录，studio_new_session 在主目录打开。完全访问和机器访问没有强隔离，外部 MCP 不受目录限制。changedFiles 是本轮变化（最多 200 条），totalChangedFiles 是相对 base 的累计数量，含同目录其他会话或用户的修改。独立目录不支持个人记忆。' +
    '同项目普通会话可以互相追问，包括空闲的上级。对方正在等你时直接结束本轮，不能中断自己或上级。整条协作链共享 12 次自动推进，短时间频繁推进也会暂停。预算用尽请用户发一条消息后继续，并发已满请等待已有任务结束。' +
    '仅在用户明确要求直接运行 CLI 时用 shell 启动其他 AI，Studio 看不到这类会话。工具不可用或启动失败时如实说明，不得声称已派发。'
  )
}

export const LOCAL_DELEGATION_GUIDANCE = guidance('')

/** OpenCode adds the MCP server name to each tool name. */
export function localDelegationPrompt(tools: readonly { name: string }[], prefix = '') {
  return tools.some((tool) => tool.name === 'studio_delegate_start') ? guidance(prefix) : ''
}
