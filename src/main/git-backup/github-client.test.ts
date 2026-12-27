import { describe, expect, it, vi } from 'vitest'
import { GitHubClient } from './github-client'

function response(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

describe('GitHubClient', () => {
  it('only lists writable private repositories with stable IDs and rejects internal visibility everywhere', async () => {
    const item = {
      id: 20,
      name: 'demo',
      full_name: 'user/demo',
      clone_url: 'https://github.com/user/demo.git',
      private: true,
      permissions: { push: true },
      visibility: 'private',
    }
    const internal = { ...item, id: 21, visibility: 'internal' }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(200, [item, internal, { ...item, id: undefined }]))
      .mockResolvedValueOnce(response(200, internal))
      .mockResolvedValueOnce(response(200, internal))
      .mockResolvedValueOnce(response(404, {}))
      .mockResolvedValueOnce(response(201, internal))
    const client = new GitHubClient('token', fetchMock)
    expect(await client.listPrivateRepositories()).toEqual([
      expect.objectContaining({ repositoryId: 20 }),
    ])
    expect(await client.getRepositoryVisibility('user', 'demo')).toMatchObject({ private: false })
    await expect(client.getOrCreatePrivateRepository('user', 'demo')).rejects.toMatchObject({
      code: 'REMOTE_CONFLICT',
    })
    await expect(client.getOrCreatePrivateRepository('user', 'demo')).rejects.toMatchObject({
      code: 'REPOSITORY_NOT_PRIVATE',
    })
  })

  it('reads the repository hash algorithm via REST, falling back only for unsupported endpoints', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(200, { hash_algorithm: 'sha256' }))
      .mockResolvedValueOnce(response(200, { hash_algorithm: 'sha1' }))
      .mockResolvedValueOnce(response(404, {}))
      .mockResolvedValueOnce(response(501, {}))
      .mockResolvedValueOnce(response(403, {}))
      .mockResolvedValueOnce(response(500, {}))
      .mockResolvedValueOnce(response(200, { object_format: 'sha256' }))
    const client = new GitHubClient('token', fetchMock)
    const read = () => client.getHashAlgorithm('user', 'demo')
    expect(await read()).toBe('sha256')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.github.com/repos/user/demo/hash-algorithm',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ 'X-GitHub-Api-Version': '2026-03-10' }),
      }),
    )
    expect(await read()).toBe('sha1')
    expect(await read()).toBeUndefined()
    expect(await read()).toBeUndefined()
    await expect(read()).rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED' })
    await expect(read()).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    await expect(read()).rejects.toMatchObject({ code: 'INVALID_REPOSITORY' })
  })

  it('requires both branch and tag listings to be empty before binding', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(200, []))
      .mockResolvedValueOnce(response(200, [{ name: 'v1' }]))
      .mockResolvedValueOnce(response(200, [{ name: 'main' }]))
      .mockResolvedValueOnce(response(200, []))
      .mockResolvedValueOnce(response(200, []))
      .mockResolvedValueOnce(response(403, {}))
    const client = new GitHubClient('token', fetchMock)
    expect(await client.hasBranchesOrTags('user', 'demo')).toBe(true)
    expect(await client.hasBranchesOrTags('user', 'demo')).toBe(true)
    expect(await client.hasBranchesOrTags('user', 'demo')).toBe(false)
    await expect(client.hasBranchesOrTags('user', 'demo')).rejects.toThrow()
  })
  it('does not reuse an existing private repository when creating a new workspace', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      response(200, {
        name: 'demo',
        full_name: 'user/demo',
        private: true,
        clone_url: 'https://github.com/user/demo.git',
        permissions: { push: true },
      }),
    )
    const client = new GitHubClient('token', fetchMock)
    const beforeCreate = vi.fn()
    await expect(
      client.getOrCreatePrivateRepository('user', 'demo', true, beforeCreate),
    ).rejects.toMatchObject({
      code: 'REMOTE_CONFLICT',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await expect(
      client.getOrCreatePrivateRepository('user', 'demo', false, beforeCreate),
    ).resolves.toMatchObject({
      fullName: 'user/demo',
    })
    expect(beforeCreate).not.toHaveBeenCalled()
  })
  it('honors a rejected pre-create check after a 404 without dispatching the POST', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(404, {}))
    const client = new GitHubClient('token', fetchMock)
    const beforeCreate = vi.fn(async () => {
      throw Error('account changed')
    })
    await expect(
      client.getOrCreatePrivateRepository('user', 'demo', false, beforeCreate),
    ).rejects.toThrow('account changed')
    expect(beforeCreate).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.github.com/repos/user/demo',
      expect.objectContaining({ method: 'GET' }),
    )
  })
  it('creates repository names as private repositories', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(404, { message: 'Not Found' }))
      .mockResolvedValueOnce(
        response(201, {
          name: 'project',
          full_name: 'user/project',
          clone_url: 'https://github.com/user/project.git',
          private: true,
        }),
      )
    const client = new GitHubClient('token', fetchMock)

    expect(await client.getOrCreatePrivateRepository('user', 'project')).toMatchObject({
      fullName: 'user/project',
      private: true,
    })
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
      name: 'project',
      private: true,
      auto_init: false,
    })
  })

  it('refuses an existing public repository in project-name mode', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      response(200, {
        name: 'project',
        full_name: 'user/project',
        clone_url: 'https://github.com/user/project.git',
        private: false,
        permissions: { push: true },
      }),
    )
    const client = new GitHubClient('token', fetchMock)

    await expect(client.getOrCreatePrivateRepository('user', 'project')).rejects.toMatchObject({
      code: 'REMOTE_CONFLICT',
    })
  })
})

it('discards proxy bodies, thrown transport details and malformed JSON instead of exposing a token', async () => {
  const secret = 'private-fixture'
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(response(500, { message: secret }))
    .mockRejectedValueOnce(Error(secret))
    .mockResolvedValueOnce({
      ...response(200, {}),
      json: async () => {
        throw Error(secret)
      },
    })
  const github = new GitHubClient(secret, fetchMock)
  for (let i = 0; i < 3; i++) {
    const failure = await github.verifyAccount('test').catch((e: Error) => e)
    expect(failure).toMatchObject({ code: 'NETWORK_ERROR' })
    expect(JSON.stringify(failure) + String(failure)).not.toContain(secret)
    expect(failure).not.toHaveProperty('cause')
  }
  expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
})

it('does not pass credentials echoed in successful responses to diagnostics or repository pickers', async () => {
  const secret = 'private-fixture'
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(response(200, { login: secret, id: 1 }))
    .mockResolvedValueOnce(
      response(200, [
        {
          id: 10,
          name: 'notes',
          full_name: 'user/notes',
          clone_url: 'https://github.com/user/notes.git',
          description: 'Bearer ' + secret,
          private: true,
          permissions: { push: true },
        },
      ]),
    )
  const github = new GitHubClient(secret, fetchMock)
  for (const call of [() => github.verifyAccount('user'), () => github.listPrivateRepositories()]) {
    const result = await call().catch((error: unknown) => error)
    expect(JSON.stringify(result) + String(result)).not.toContain(secret)
    expect(result).toMatchObject({ code: 'NETWORK_ERROR' })
  }
})

it.each([true, 1, ['main'], ' ', 'main\n'])(
  'leaves malformed default branch metadata unverified (%j)',
  async (value) => {
    const github = new GitHubClient('fixture-only', async () =>
      response(200, { full_name: 'user/notes', default_branch: value }),
    )
    expect((await github.getRepositoryVisibility('user', 'notes'))?.defaultBranch).toBeUndefined()
  },
)
