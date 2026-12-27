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
