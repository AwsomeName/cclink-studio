import { join } from 'node:path'
import { withReleaseWorktree } from './worktree.mjs'
import { macSteps, runStep } from './verify-mac.mjs'
import { withMacQueue } from './coordination.mjs'
import { command } from './source-checks.mjs'

// Only isolated, offline scenarios. Live accounts and paired hosts need separate acceptance.
export function affectedChecks(paths) {
  const touches = (pattern) => paths.some((file) => pattern.test(file))
  const tests = new Set()
  const desktop = new Set()
  const add = (...filters) => filters.forEach((filter) => tests.add(filter))
  const steps = []
  if (
    touches(
      /^(scripts\/(release\/|oss-release|package-boundary)|\.github\/|\.agents\/skills\/cclink-release\/|package\.json$)/,
    )
  ) {
    steps.push(['verify:release'], ['verify:package-boundary'])
  }
  if (
    touches(
      /(FileTree|file-tree|fs-store|file-clipboard|file-context-actions|finder-paste|paste-files|\/fs\/|\/ipc\/fs[.-]|workflow-smoke)/i,
    )
  ) {
    add('fs-store.test', 'file-clipboard.test', 'file-context-actions.test', 'paste-files.test')
    desktop.add('finder-paste')
    desktop.add('workflow')
  }
  if (touches(/markdown|tiptap/i)) {
    add('markdown-blank-lines.test', 'markdown-save-guard.test')
    desktop.add('markdown-autosave')
  }
  if (touches(/keybindings?|shortcuts?|agent-commands|ConversationQuickSwitcher/i)) {
    add('keybindings.test', 'keybinding-resolver.test')
    desktop.add('mac-shortcuts')
  }
  if (
    touches(
      /(codexhost|cclink-remote|remote-message|remote-queue|message-queue|agent-conversations|agent-panel)/i,
    )
  ) {
    add(
      'conversation-message-queue.test',
      'codexhost-session-store.test',
      'codexhost-session-service.test',
    )
    desktop.add('remote-message-queue')
  }
  if (touches(/runtime-quota|remote-host|codexhost|studio-pairing/i)) {
    add('runtime-quota/', 'codexhost-connection-store.test')
  }
  if (
    touches(
      /status-bar|StatusBar|RunningWork|running-work|context-action|context-menu|project-strip/i,
    )
  ) {
    add('status-bar/', 'context-actions.test', 'context-menu-trigger.test')
    steps.push(['verify:context-actions'])
    desktop.add('workflow')
  }
  if (
    touches(
      /^src\/(?:main\/(?:ipc|browser|runtime)\/|preload\/|shared\/(?:ipc\/|.*-contract\.ts$))/,
    )
  ) {
    add('ipc-contract.test')
  }
  for (const path of paths) if (/^src\/.*\.test\.tsx?$/.test(path)) tests.add(path)
  if (tests.size) steps.push(['exec', 'vitest', 'run', ...tests])
  if (touches(/^(src\/|tsconfig|pnpm-lock\.yaml)/)) steps.push(['typecheck'])
  if ([...desktop].some((name) => !['workflow', 'remote-message-queue'].includes(name))) {
    steps.push(['exec', 'electron-vite', 'build'])
  }
  for (const name of desktop) {
    if (name === 'workflow') steps.push(['smoke:workflow'])
    else
      steps.push([
        'exec',
        'node',
        'scripts/' + name + '-smoke.mjs',
        ...(name === 'remote-message-queue' ? ['--offline'] : []),
      ])
  }
  return steps
}

export async function runAffected({ base, tree, checks, repair }, common) {
  if (!checks.length) return
  await withReleaseWorktree(base, async (source, root) => {
    const git = (...args) => command('git', ['-C', source, ...args]).trim()
    git('restore', '--source=' + tree, '--staged', '--worktree', '--', '.')
    if (git('write-tree') !== tree) throw Error('专项验证工作树不一致')
    const [install, verify] = macSteps(root)
    await runStep(source, root, install)
    for (const [i, args] of checks.entries()) {
      const desktop = args[0] === 'smoke:workflow' || args[1] === 'node'
      const name = 'affected-' + i
      const dir = join(root, name)
      const step = {
        name,
        args,
        minutes: 30,
        env: {
          ...verify.env,
          ...(desktop
            ? {
                HOME: args[1] === 'node' ? dir : process.env.HOME,
                CCLINK_STUDIO_RUN_DIR: dir,
                CCLINK_STUDIO_LOG_FILE: join(dir, 'studio.log'),
                CCLINK_AUTOSAVE_EVIDENCE_DIR: join(dir, 'evidence'),
              }
            : {}),
        },
      }
      const run = () => runStep(source, root, step)
      if (desktop)
        await withMacQueue(common, { kind: repair ? 'repair' : 'affected', tree }, (slot) =>
          slot(args.join(' '), run),
        )
      else await run()
    }
    if (git('write-tree') !== tree || git('diff', '--name-only')) throw Error('专项验证修改了源码')
  })
}
