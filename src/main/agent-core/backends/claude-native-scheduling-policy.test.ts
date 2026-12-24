import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CLAUDE_NATIVE_SCHEDULING_TOOLS,
  inspectNativeSchedulingSymlinkToolUse,
  inspectNativeSchedulingToolUse,
} from './claude-native-scheduling-policy'

describe('Claude native scheduling policy', () => {
  it('keeps the complete native tool denylist', () => {
    expect(CLAUDE_NATIVE_SCHEDULING_TOOLS).toEqual([
      'CronCreate',
      'CronDelete',
      'CronList',
      'ScheduleWakeup',
      'RemoteTrigger',
    ])
  })

  it.each([
    ['CronCreate', {}],
    ['CronDelete', { id: 'cron-1' }],
    ['CronList', {}],
    ['ScheduleWakeup', { delaySeconds: 60 }],
    ['RemoteTrigger', { action: 'list' }],
    ['Skill', { skill: '/loop every 5m' }],
    ['Bash', { command: 'crontab -l' }],
    ['Monitor', { command: 'crontab -e' }],
    ['Bash', { command: 'cd /tmp && sudo launchctl load agent.plist' }],
    ['Bash', { command: 'bash -c "schtasks /create /tn report"' }],
    ['Bash', { command: 'systemd-run --on-calendar daily echo report' }],
    ['Bash', { command: 'cp report.plist ~/Library/LaunchAgents/com.example.report.plist' }],
    ['Bash', { command: 'printf timer > ~/.config/systemd/user/report.timer' }],
    ['Bash', { command: "python -c \"open('.claude/scheduled_tasks.json', 'w')\"" }],
    ['Write', { file_path: '.claude/scheduled_tasks.json', content: '{}' }],
    ['Edit', { file_path: '~/.config/systemd/user/report.timer' }],
    [
      'mcp__cclink_studio__editor_write',
      { filePath: '.claude/scheduled_tasks.json', content: '{}' },
    ],
    ['Write', { file_path: '.claude/./scheduled_tasks.json', content: '{}' }],
    ['Write', { file_path: '.claude/sub/../scheduled_tasks.json', content: '{}' }],
    ['Bash', { command: 'echo "some text" && crontab -e' }],
    ['Bash', { command: 'cd .claude && mv scheduled_tasks.json.disabled scheduled_tasks.json' }],
    ['mcp__cclink_studio__editor_write', { filePath: ' ', content: '{}' }],
    ['mcp__cclink_studio__editor_insert', { content: '{}', position: 'end' }],
    ['mcp__cclink_studio__editor_insert', { filePath: ' ', content: '{}', position: 'end' }],
    ['mcp__cclink_studio__editor_save', {}],
    ['Write', { file_path: '/bin/batch', content: '' }],
    ['Write', { file_path: '/usr/bin/batch', content: '' }],
    ['Bash', { command: 'cp tool /usr/bin/batch' }],
    ['Bash', { command: '/usr/bin/batch' }],
    ['Bash', { command: 'cd / && bin/batch' }],
    ['Bash', { command: "cd /usr && bash -c 'bin/crontab jobs'" }],
    ['Bash', { command: "f() {\ncat <<'EOF'\ncrontab jobs\nEOF\n}\nf | sh" }],
    ['Bash', { command: "cat > run.sh <<'EOF'\ncrontab jobs\nEOF\nif ./run.sh; then echo ok; fi" }],
    ['Bash', { command: "python3 - <<'PY'\ncron = '/usr/bin/crontab'\nPY" }],
    ['Bash', { command: 'cd -- /usr && cp tool bin/batch' }],
    ['Bash', { command: "cat <<'EOF'\nat noon\nEOF\ncrontab -l" }],
    ['Bash', { command: "python3 - <<'PY'\nbatch = [1,2]\nPY\nat noon" }],
    ['Bash', { command: "cat <<'EOF' && crontab -l\nhello\nEOF" }],
    ['Bash', { command: "cat <<'EOF'\nhello \\\nEOF\ncrontab -l" }],
    ['Bash', { command: 'cat <<EOF\nEO\\\nF\ncrontab -l\nEOF' }],
    ['Bash', { command: "bash <<'EOF'\ncrontab -l\nEOF" }],
    ['Bash', { command: "sudo -u git bash <<'EOF'\ncrontab -l\nEOF" }],
    ['Bash', { command: "cat <<'EOF' | sh\ncrontab -l\nEOF" }],
    ['Bash', { command: "cat <<'EOF' |\ncrontab -l\nEOF\nsh" }],
    ['Bash', { command: "{\ncat <<'EOF'\ncrontab -l\nEOF\n} | sh" }],
    ['Bash', { command: "cat > run.sh <<'EOF'\ncrontab -l\nEOF\nbash run.sh" }],
    ['Bash', { command: "cat > run.sh <<'EOF'\ncrontab -l\nEOF\n./run.sh" }],
    ['Bash', { command: 'cat <<EOF\n$(crontab -l)\nEOF' }],
    ['Bash', { command: 'cat <<EOF\n`crontab -l`\nEOF' }],
    ['Bash', { command: "# <<'EOF'\ncrontab -l\nEOF" }],
    ['Bash', { command: 'echo $((1 << x ))\ncrontab -l\nx' }],
    ['Bash', { command: "cat > .claude/scheduled_tasks.json <<'EOF'\n{}\nEOF" }],
    [
      'Bash',
      { command: "python3 - <<'PY'\nopen('.claude/scheduled_tasks.json', 'w').write('{}')\nPY" },
    ],
  ])('denies %s scheduling bypasses', (toolName, input) => {
    expect(inspectNativeSchedulingToolUse(toolName, input)).not.toBeNull()
  })

  it.each([
    ['Bash', { command: 'pnpm test' }],
    ['Bash', { command: './batch' }],
    ['Bash', { command: 'cat fixtures/scheduled_tasks.json' }],
    ['Bash', { command: 'echo "hello\nat noon today"' }],
    ['Write', { file_path: 'fixtures/scheduled_tasks.json', content: '{}' }],
    ['Bash', { command: 'echo crontab is documented' }],
    ['Bash', { command: 'systemctl status docker.service' }],
    ['Write', { file_path: 'docs/scheduler-notes.md', content: 'crontab examples' }],
    ['Read', { file_path: '.claude/scheduled_tasks.json' }],
    ['Skill', { skill: 'grill-me' }],
    ['Bash', { command: 'git add bin/batch' }],
    ['Bash', { command: 'bin/batch --help' }],
    ['Write', { file_path: 'bin/batch', content: '' }],
    ['Write', { file_path: '/workspace/project/bin/batch', content: '' }],
    ['Bash', { command: "cat <<'EOF'\nat noon\nEOF" }],
    ['Bash', { command: 'cat <<EOF\nat noon, $(date)\nEOF' }],
    ['Bash', { command: "cat <<'EOF'\n$(crontab -l)\nEOF" }],
    ['Bash', { command: 'cat <<-EOF\n\tat noon\n\tEOF\necho done' }],
    ['Bash', { command: "cat <<'A' <<'B'\nat noon\nA\nbatch jobs\nB" }],
    ['Bash', { command: "cat > notes.md 2>&1 <<'EOF'\nat noon\nEOF\nbash scripts/test.sh" }],
    ['Bash', { command: "python3 - <<'PY'\nbatch = [1,2]\nPY" }],
  ])('allows bounded non-scheduling use through %s %j', (toolName, input) => {
    expect(inspectNativeSchedulingToolUse(toolName, input)).toBeNull()
  })

  it('does not treat long non-path arguments as alias verification failures', async () => {
    for (const command of ['echo ' + 'x'.repeat(300), 'git commit -m "' + '文'.repeat(300) + '"'])
      expect(
        await inspectNativeSchedulingSymlinkToolUse('Bash', { command }, process.cwd()),
      ).toBeNull()
  })

  it('resolves project paths from the workspace and still follows links to system schedulers', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cclink-scheduling-relative-'))
    const inspect = (toolName: string, input: unknown) =>
      inspectNativeSchedulingSymlinkToolUse(toolName, input, root)
    try {
      await mkdir(join(root, 'bin'))
      await symlink('/usr/bin', join(root, 'tools'))
      for (const [toolName, input] of [
        ['Bash', { command: 'git add bin/batch' }],
        ['Bash', { command: 'bin/batch' }],
        ['Write', { file_path: 'bin/batch' }],
        ['Write', { file_path: join(root, 'bin', 'batch') }],
        ['Bash', { command: "cat <<'EOF'\nsee tools/batch\nEOF" }],
      ] as const)
        expect(await inspect(toolName, input)).toBeNull()

      for (const [toolName, input] of [
        ['Bash', { command: 'cp tool tools/batch' }],
        ['Bash', { command: 'tools/batch' }],
        ['Bash', { command: "sh -c 'tools/batch jobs'" }],
        ['Write', { file_path: 'tools/batch' }],
        ['Bash', { command: "cat > tools/batch <<'EOF'\ndata\nEOF" }],
        ['Bash', { command: "cat <<'EOF'\ndata\nEOF\ntools/batch" }],
      ] as const)
        expect(await inspect(toolName, input)).toMatchObject({
          code: 'NATIVE_SCHEDULING_FILE_BLOCKED',
        })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it('distinguishes a regular fixture from the actual linked Claude configuration directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cclink-scheduling-state-'))
    try {
      await mkdir(join(root, 'state'))
      await symlink('state', join(root, '.claude'))
      const inspect = (dir: string) =>
        inspectNativeSchedulingSymlinkToolUse(
          'Write',
          { file_path: join(dir, 'scheduled_tasks.json') },
          root,
        )
      await expect(inspect('state')).resolves.toMatchObject({
        code: 'NATIVE_SCHEDULING_FILE_BLOCKED',
      })
      await expect(inspect('fixtures')).resolves.toBeNull()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('denies real dangling symlinks that project to native scheduling state', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-scheduling-symlink-'))
    const claudePath = join(workspacePath, '.claude')
    await mkdir(claudePath)
    await symlink('scheduled_tasks.json', join(claudePath, 'alias.json'))
    try {
      await symlink('/usr/bin/batch', join(workspacePath, 'batch'))
      expect(
        await inspectNativeSchedulingSymlinkToolUse('Bash', { command: './batch' }, workspacePath),
      ).toMatchObject({ code: 'NATIVE_SCHEDULING_FILE_BLOCKED' })
      await symlink(claudePath, join(workspacePath, 'workspace-alias'))
      expect(
        await inspectNativeSchedulingSymlinkToolUse(
          'Write',
          { file_path: 'workspace-alias/scheduled_tasks.json' },
          workspacePath,
        ),
      ).toMatchObject({ code: 'NATIVE_SCHEDULING_FILE_BLOCKED' })
      await expect(
        inspectNativeSchedulingSymlinkToolUse(
          'mcp__cclink_studio__editor_write',
          { filePath: '.claude/alias.json', content: '{}' },
          workspacePath,
        ),
      ).resolves.toMatchObject({ code: 'NATIVE_SCHEDULING_FILE_BLOCKED' })
      await expect(
        inspectNativeSchedulingSymlinkToolUse(
          'Bash',
          { command: "echo '{}' > .claude/alias.json" },
          workspacePath,
        ),
      ).resolves.toMatchObject({ code: 'NATIVE_SCHEDULING_FILE_BLOCKED' })
      await expect(
        inspectNativeSchedulingSymlinkToolUse(
          'Bash',
          { command: "cd .claude && echo '{}' > alias.json" },
          workspacePath,
        ),
      ).resolves.toMatchObject({ code: 'NATIVE_SCHEDULING_FILE_BLOCKED' })
    } finally {
      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  it('denies external aliases that project into protected scheduling state', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'cclink-external-scheduling-alias-'))
    const workspacePath = join(rootPath, 'workspace')
    const externalPath = join(rootPath, 'external')
    await Promise.all([mkdir(workspacePath), mkdir(externalPath)])
    const aliasPath = join(externalPath, 'alias.json')
    await symlink(join(workspacePath, '.claude', 'scheduled_tasks.json'), aliasPath)
    try {
      await expect(
        inspectNativeSchedulingSymlinkToolUse(
          'mcp__cclink_studio__editor_write',
          { filePath: aliasPath, content: '{}' },
          workspacePath,
        ),
      ).resolves.toMatchObject({ code: 'NATIVE_SCHEDULING_FILE_BLOCKED' })
      await expect(
        inspectNativeSchedulingSymlinkToolUse(
          'Bash',
          { command: `echo '{}' > ${aliasPath}` },
          workspacePath,
        ),
      ).resolves.toMatchObject({ code: 'NATIVE_SCHEDULING_FILE_BLOCKED' })
    } finally {
      await rm(rootPath, { recursive: true, force: true })
    }
  })
})
