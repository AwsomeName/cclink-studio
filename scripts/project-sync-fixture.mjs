import assert from 'node:assert/strict'
/** GitHub stub + Git redirect inside one app's main process, then a saved account. */
export async function connectGitHub(session, bare, REPO_URL) {
  await session.app.evaluate(
    (_electron, { bare, url }) => {
      const json = (status, body) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        })
      const repo = {
        id: 201,
        name: 'woniu-company',
        full_name: 'tester/woniu-company',
        clone_url: url,
        private: true,
        permissions: { push: true },
        pushed_at: new Date().toISOString(),
      }
      globalThis.__repoPrivate = true
      const realFetch = globalThis.fetch
      globalThis.fetch = async (input, init) => {
        const u = String(input)
        if (!u.startsWith('https://api.github.com')) return realFetch(input, init)
        const path = u.slice('https://api.github.com'.length)
        const method = init?.method ?? 'GET'
        if (path === '/user') return json(200, { id: 101, login: 'tester' })
        if (path === '/repos/tester/woniu-company')
          return json(200, { ...repo, private: globalThis.__repoPrivate })
        if (path.startsWith('/repos/')) return json(404, { message: 'Not Found' })
        if (path === '/user/repos' && method === 'POST') return json(201, repo)
        if (path.startsWith('/user/repos?')) return json(200, [repo])
        return json(404, { message: 'Not Found' })
      }
      const childProcess = process.mainModule.require('node:child_process')
      const realExecFile = childProcess.execFile
      const remotes = { [url]: bare }
      const redirect =
        (execute) =>
        (file, args, ...rest) => {
          // Redirect transport only. Keep the real HTTPS origin in the isolated Git config.
          const remote = Array.isArray(args) && args.find((arg) => Object.hasOwn(remotes, arg))
          if (remote && args.some((arg) => ['clone', 'fetch', 'push', 'ls-remote'].includes(arg)))
            return execute(
              file,
              ['-c', `url.${remotes[remote]}.insteadOf=${remote}`, ...args],
              ...rest,
            )
          return execute(file, args, ...rest)
        }
      childProcess.execFile = redirect(realExecFile)
      const custom = process.mainModule.require('node:util').promisify.custom
      childProcess.execFile[custom] = redirect(realExecFile[custom])
    },
    { bare, url: REPO_URL },
  )
  const saved = await session.page.evaluate(() =>
    window.cclinkStudio.gitBackup.saveAccount({ username: 'tester', token: 'test-token' }),
  )
  assert(saved.success, JSON.stringify(saved))
}
