import { describe, expect, it } from 'vitest'
import { workTaskDenialFor } from './work-task-write-policy'
import type { ToolExecutionContext } from './types'

const context: ToolExecutionContext = {
  workTaskPolicy: {
    origin: 'work-task',
    taskId: 't',
    title: '整理需求说明',
    taskPath: '/p/任务/短工作/整理需求说明.work.md',
    workspaceRoot: '/p',
    writablePaths: ['/p/需求说明.md'],
    writableLabels: ['需求说明.md'],
  },
}
const read = { readOnlyHint: true, destructiveHint: false }
const write = { readOnlyHint: false, destructiveHint: false }

describe('work task write policy', () => {
  it.each(['editor_mkdir', 'editor_move'])('denies directory reorganization by %s', (tool) => {
    expect(workTaskDenialFor(context, tool, {}, write)).toContain('不支持搬移或重组目录')
  })
  it('does nothing for ordinary runs', () => {
    expect(workTaskDenialFor({}, 'Bash', { command: 'rm -rf x' })).toBeNull()
  })

  it('allows writes to writable resources by absolute or relative path', () => {
    expect(workTaskDenialFor(context, 'Write', { file_path: '/p/需求说明.md' })).toBeNull()
    expect(workTaskDenialFor(context, 'editor_write', { path: '需求说明.md' }, write)).toBeNull()
    expect(
      workTaskDenialFor(context, 'mcp__cclink_studio__editor_append', { path: '/p/需求说明.md' }),
    ).toBeNull()
  })

  it('refuses writes elsewhere, including the task file, with a readable reason', () => {
    expect(workTaskDenialFor(context, 'Edit', { file_path: '/p/README.md' })).toBe(
      '这件短工作「整理需求说明」只允许修改：需求说明.md。「README.md」不在可写资源里，已拒绝。',
    )
    expect(
      workTaskDenialFor(context, 'Write', { file_path: '/p/任务/短工作/整理需求说明.work.md' }),
    ).toContain('不在可写资源里')
    expect(workTaskDenialFor(context, 'Write', { file_path: '/p/../etc/x' })).toContain('已拒绝')
    expect(workTaskDenialFor(context, 'Write', {})).toContain('无法确认')
  })

  it('checks every Codex patch path and closes the shell', () => {
    expect(
      workTaskDenialFor(context, 'Codex 文件修改', { changes: [{ path: '/p/需求说明.md' }] }),
    ).toBeNull()
    expect(
      workTaskDenialFor(context, 'Codex 文件修改', {
        changes: [{ path: '/p/需求说明.md' }, { path: '/p/other.md' }],
      }),
    ).toContain('「other.md」')
    expect(
      workTaskDenialFor(context, 'Codex 文件修改', {
        changes: [{ path: '/p/需求说明.md', kind: { type: 'update', move_path: '/p/README.md' } }],
      }),
    ).toContain('「README.md」')
    expect(
      workTaskDenialFor(context, 'Codex 文件修改', {
        changes: [{ path: 3 }, { path: '/p/需求说明.md' }],
      }),
    ).toContain('无法确认')
    expect(workTaskDenialFor(context, 'Bash', { command: 'ls' })).toContain('不能执行命令行')
  })

  it('keeps reads open and closes other state-changing Studio tools', () => {
    expect(workTaskDenialFor(context, 'Read', { file_path: '/p/README.md' })).toBeNull()
    expect(workTaskDenialFor(context, 'editor_read', { path: 'README.md' }, read)).toBeNull()
    expect(workTaskDenialFor(context, 'browser_click', {}, write)).toContain('短工作运行中不可用')
  })

  it('lets cad_run_script write only into a writable part directory', () => {
    const part: ToolExecutionContext = {
      workTaskPolicy: {
        ...context.workTaskPolicy!,
        writablePaths: ['/p/结构设计/底座'],
        writableLabels: ['结构设计/底座'],
      },
    }
    const tool = 'mcp__cclink_studio__cad_run_script'
    expect(workTaskDenialFor(part, tool, { partDir: '/p/结构设计/底座/' }, write)).toBeNull()
    expect(workTaskDenialFor(part, tool, { partDir: '结构设计/底座' }, write)).toBeNull()
    expect(workTaskDenialFor(part, tool, { partDir: '/p/结构设计/盖板' }, write)).toContain(
      '「结构设计/盖板」不在可写资源里',
    )
    expect(workTaskDenialFor(part, tool, { code: 'return x' }, write)).toContain('请用 partDir')
  })
})
