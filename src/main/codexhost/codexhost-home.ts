import type { CodexHostRequestId } from '../../shared/codexhost-session'
import { studioHomeFile, studioHomeLimit } from '../../shared/studio-home'
import { containsBriefSecretText } from '../git/cclink-studio-path-policy'
import { hostOperation } from './codexhost-approval'

// The draft is a string literal, never shell or JavaScript source. wx is the
// exclusive create at the point of use, including dangling links and races.
function quote(s: string) {
  return "'" + s.replaceAll("'", "'\\''") + "'"
}
export function homeCommand(draft: string) {
  if (!draft.trim() || draft.includes('\0') || Buffer.byteLength(draft) > studioHomeLimit)
    throw Error('首页内容无效或超过 128 KB')
  if (containsBriefSecretText(draft)) throw Error('首页可能包含敏感内容，请移除后再发送')
  const literal = JSON.stringify(draft).replace(
    /['$\x60!]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )
  const script =
    'require("node:fs").writeFileSync("' + studioHomeFile + '",' + literal + ',{flag:"wx"})'
  const command = 'node -e ' + quote(script)
  if (command.length > 99000) throw Error('草稿超过远程消息限制，请缩短或复制后手动创建')
  return command
}

export function matchesHomeCommand(
  snapshot: Record<string, unknown>,
  requestId: CodexHostRequestId,
  threadId: string,
  turnId: string,
  root: string,
  expected: string,
) {
  const operation = hostOperation(snapshot, requestId, threadId, turnId, root)
  if (operation?.toolName !== 'Bash' || operation.params.cwd !== root) return false
  const actual = operation.params.command
  return (
    actual === expected ||
    ['/bin/zsh', '/bin/bash', '/bin/sh'].some((shell) =>
      ['-lc', '-c'].some((flag) =>
        [quote(expected), JSON.stringify(expected)].some(
          (arg) => actual === shell + ' ' + flag + ' ' + arg,
        ),
      ),
    )
  )
}
