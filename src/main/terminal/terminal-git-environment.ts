// Only the spawned shell and its descendants should inherit this Git default.
export function withTerminalGitDefaults(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const rawCount = env.GIT_CONFIG_COUNT || '0'
  if (!/^\d+$/.test(rawCount)) return env
  const count = Number(rawCount)
  if (!Number.isSafeInteger(count)) return env

  // Windows environment names are case-insensitive, unlike the merged JS object.
  if (
    process.platform === 'win32' &&
    Object.keys(env).some(
      (name) => /^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/i.test(name) && name !== name.toUpperCase(),
    )
  ) {
    return env
  }

  for (let i = 0; i < count; i++) {
    const key = env[`GIT_CONFIG_KEY_${i}`]
    if (!key || env[`GIT_CONFIG_VALUE_${i}`] === undefined) return env
    if (key.toLowerCase() === 'core.quotepath') return env
  }

  const key = `GIT_CONFIG_KEY_${count}`
  const value = `GIT_CONFIG_VALUE_${count}`
  if (env[key] !== undefined || env[value] !== undefined) return env
  return {
    ...env,
    GIT_CONFIG_COUNT: String(count + 1),
    [key]: 'core.quotepath',
    [value]: 'false',
  }
}
