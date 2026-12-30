// Also serialized into the remote report runner. Keep this function self-contained.
export async function applyGitProxy(
  env: NodeJS.ProcessEnv,
  read: (args: string[]) => Promise<string>,
) {
  const raw = await read([
    'config',
    '--global',
    '--no-includes',
    '--get-regexp',
    '^https?[.]proxy$',
  ]).catch(() => '')
  const configured: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const match = /^(https?)\.proxy ([^\s]+)$/i.exec(line)
    if (match) configured[match[1].toLowerCase()] = match[2]
  }
  for (const protocol of ['http', 'https']) {
    const key = protocol + '_proxy'
    const current = env[key] || env[key.toUpperCase()]
    const value =
      current || configured[protocol] || (protocol === 'https' ? env.http_proxy : undefined)
    if (value) env[key] = value
  }
}
