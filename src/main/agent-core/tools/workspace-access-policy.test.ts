import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { workspaceAccessDenial } from './workspace-access-policy'
import type { ToolExecutionContext } from './types'

it('enforces the host workspace independently of a short task, including nested and projected paths', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workspace-access-'))
  try {
    const rootPath = join(home, 'workspace')
    await mkdir(rootPath)
    await symlink(home, join(rootPath, 'alias'))
    const context: ToolExecutionContext = {
      workspaceAccess: 'workspace',
      trustedWorkspace: { kind: 'local', rootPath, workspaceKey: rootPath, fullLocalAccess: true },
    }
    expect(await workspaceAccessDenial({}, 'Write', {})).toBeNull()
    expect(await workspaceAccessDenial(context, 'Write', { file_path: 'sub/new.md' })).toBeNull()
    expect(await workspaceAccessDenial(context, 'Write', {})).toContain('写入位置')
    expect(
      await workspaceAccessDenial(context, 'editor_move', {
        moves: [{ destination: '../outside' }],
      }),
    ).toContain('超出')
    expect(
      await workspaceAccessDenial(context, 'Codex 文件修改', {
        changes: [{ path: 'ok', kind: { move_path: 'alias/new.md' } }],
      }),
    ).toContain('超出')
    expect(
      await workspaceAccessDenial({ ...context, runOwnerCommand: async () => {} }, 'Bash', {}),
    ).toContain('沙箱')
    context.workspaceAccess = 'readonly'
    expect(await workspaceAccessDenial(context, 'Write', { path: 'ok' })).toContain('只读')
    expect(
      await workspaceAccessDenial(
        context,
        'Read',
        { path: 'ok' },
        { readOnlyHint: true, destructiveHint: false },
      ),
    ).toBeNull()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
