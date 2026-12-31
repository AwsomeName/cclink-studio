// Serialized with reportHost for remote execution. Keep this function self-contained.
export async function nodeSearchPath(
  root: string,
  env: NodeJS.ProcessEnv,
  builtin: typeof process.getBuiltinModule = process.getBuiltinModule,
) {
  const fs = builtin('fs')!.promises
  const { join, delimiter, isAbsolute } = builtin('path')!
  const home = builtin('os')!.homedir()
  const extra = [
    join(home, '.local/bin'),
    join(home, '.volta/bin'),
    '/home/linuxbrew/.linuxbrew/bin',
    '/snap/bin',
  ]
  for (const [parent, suffix] of [
    ['.nvm/versions/node', 'bin'],
    ['.local/share/fnm/node-versions', 'installation/bin'],
    ['Library/Application Support/fnm/node-versions', 'installation/bin'],
  ]) {
    const folder = join(home, parent)
    for (const v of (await fs.readdir(folder).catch(() => []))
      .filter((name) => /^v?\d+\./.test(name))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true })))
      extra.push(join(folder, v, suffix))
  }
  return [
    ...(process.env.PATH ?? '')
      .split(delimiter)
      .filter((p) => isAbsolute(p) && p !== root && !p.startsWith(root + '/')),
    ...extra,
    ...(process.platform === 'win32'
      ? [join(env.ProgramFiles || 'C:\\Program Files', 'GitHub CLI')]
      : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']),
  ].join(delimiter)
}
