import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isLanAddress } from '../../shared/hosts'
import { execFileSync } from 'node:child_process'
import {
  HostService,
  probeSshBanner,
  REMOTE_INSTALL_KEY_CMD,
  type HostServiceOptions,
} from './host-service'

const SECRET = 'p@ss word$1'
let root: string
let secrets: Map<string, string>
let ready: boolean
let tools: string[]

const credentials = {
  getStatus: () => ({ status: ready ? 'ready' : 'locked' }),
  resolveCredential: (id: string) =>
    secrets.has(id) ? { id, kind: 'basic', password: secrets.get(id) } : undefined,
  setCredential: async (input: { id: string; fields: { password: string } }) => {
    secrets.set(input.id, input.fields.password)
  },
  removeCredential: async (id: string) => {
    secrets.delete(id)
  },
}

function service(options: Partial<HostServiceOptions> = {}) {
  return new HostService({
    directory: join(root, 'hosts'),
    sshConfigPath: join(root, 'config'),
    credentials: () => credentials as never,
    findExecutable: (name) => (tools.includes(name) ? '/bin/' + name : null),
    ...options,
  })
}
const input = {
  name: 'gpu',
  address: '192.168.1.8',
  port: 22,
  user: 'root',
  auth: 'key' as const,
  lan: true,
  production: false,
  note: '',
  links: {},
}
const withPassword = { ...input, auth: 'password' as const, password: SECRET }

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-hosts-'))
  secrets = new Map()
  ready = true
  tools = ['ssh', 'sshpass']
})
afterEach(() => rm(root, { recursive: true, force: true }))

describe('isLanAddress', () => {
  it.each([
    '10.0.0.1',
    '172.16.0.1',
    '172.31.9.9',
    '192.168.0.2',
    'mac.local',
    'fd00::1',
    'FE80::1',
  ])('treats %s as LAN', (address) => expect(isLanAddress(address)).toBe(true))
  it.each(['8.8.8.8', '172.32.0.1', '192.169.0.1', '10.0.0.1.example.com', 'local', '.local', ''])(
    'does not treat %j as LAN',
    (address) => expect(isLanAddress(address)).toBe(false),
  )
})

describe('HostService', () => {
  it('stores hosts atomically with private permissions and survives a restart', async () => {
    const hosts = service()
    await hosts.load()
    expect(hosts.list().hosts).toEqual([])
    const created = await hosts.create(input)
    await hosts.update({ ...input, id: created.id, name: 'gpu-2', port: 2222 })
    const file = join(root, 'hosts', 'hosts.json')
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(await readdir(join(root, 'hosts'))).toEqual(['hosts.json'])

    const again = service()
    await again.load()
    expect(again.list().hosts[0]).toMatchObject({ name: 'gpu-2', port: 2222, id: created.id })
    await again.remove(created.id)
    expect(again.list().hosts).toEqual([])
  })

  it('serializes concurrent writes and rejects duplicate names', async () => {
    const hosts = service()
    await hosts.load()
    await Promise.all(['a', 'b', 'c'].map((name) => hosts.create({ ...input, name })))
    expect(hosts.list().hosts).toHaveLength(3)
    await expect(hosts.create({ ...input, name: 'a' })).rejects.toThrow('已有同名主机')
  })

  it('keeps an unreadable file untouched and refuses to write over it', async () => {
    const hosts = service()
    await hosts.load()
    await hosts.create(input)
    const file = join(root, 'hosts', 'hosts.json')
    await writeFile(file, '{broken')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const again = service()
    await again.load()
    warn.mockRestore()
    expect(() => again.list()).toThrow('原文件已保留')
    await expect(again.create(input)).rejects.toThrow('原文件已保留')
    expect(await readFile(file, 'utf8')).toBe('{broken')
    // Production marks are unknown now, so the policy must confirm rather than allow.
    expect(again.production()).toMatchObject({ known: false, any: true })
    expect(again.focusContext('/hosts')).toBe('')
    expect(again.listAuthorizedSshHosts()).toEqual({
      available: false,
      sshpassAvailable: false,
      hosts: [],
    })
  })

  it('starts every created host closed to AI and requires risk confirmation, revoking on any address change', async () => {
    const hosts = service()
    await hosts.load()
    const lan = await hosts.create(input)
    const wan = await hosts.create({ ...input, name: 'wan', address: '8.8.8.8', lan: false })
    const lied = await hosts.create({ ...input, name: 'lied', address: '1.1.1.1', lan: true })
    const prod = await hosts.create({ ...input, name: 'prod', production: true })
    expect([lan, wan, lied, prod].map((host) => host.allowAi)).toEqual([false, false, false, false])
    await expect(hosts.setFlag({ id: lan.id, flag: 'allowAi', value: true })).rejects.toThrow(
      '确认风险',
    )
    const allowed = await hosts.setFlag({
      id: wan.id,
      flag: 'allowAi',
      value: true,
      riskAccepted: true,
    })
    expect(allowed.allowAi).toBe(true)
    const movedToWan = await hosts.update({ ...input, id: wan.id, name: 'wan', address: '9.9.9.9' })
    expect(movedToWan.allowAi).toBe(false)

    await hosts.setFlag({ id: lan.id, flag: 'allowAi', value: true, riskAccepted: true })
    const movedToLan = await hosts.update({
      ...input,
      id: lan.id,
      name: 'gpu',
      address: '192.168.1.9',
    })
    expect(movedToLan.allowAi).toBe(false)
  })

  it('keeps the password in CredentialService only and never returns it', async () => {
    const hosts = service()
    await hosts.load()
    const host = await hosts.create(withPassword)
    expect([...secrets]).toEqual([[`ssh-host:${host.id}`, SECRET]])
    expect(host).toMatchObject({ hasPassword: true, passwordVariable: 'CCLINK_HOST_GPU_PASSWORD' })
    expect(host.command).toBe(
      'SSHPASS="$CCLINK_HOST_GPU_PASSWORD" sshpass -e ssh -o StrictHostKeyChecking=accept-new root@192.168.1.8',
    )
    expect(hosts.environment()).toEqual({})
    await hosts.setFlag({ id: host.id, flag: 'allowAi', value: true, riskAccepted: true })
    const visible = [
      JSON.stringify(host),
      JSON.stringify(hosts.list()),
      JSON.stringify(hosts.listAuthorizedSshHosts()),
      hosts.focusContext('/hosts'),
      await readFile(join(root, 'hosts', 'hosts.json'), 'utf8'),
    ]
    for (const text of visible) expect(text).not.toContain(SECRET)
    expect(hosts.environment()).toEqual({ CCLINK_HOST_GPU_PASSWORD: SECRET })

    const { password: _password, ...unchanged } = withPassword
    await hosts.update({ ...unchanged, id: host.id })
    expect(secrets.size).toBe(1)
    await hosts.update({ ...input, id: host.id })
    expect(secrets.size).toBe(0)
  })

  it('removes the password with the host, and keeps both when the file is locked', async () => {
    const hosts = service()
    await hosts.load()
    const host = await hosts.create(withPassword)
    ready = false
    await expect(hosts.create({ ...withPassword, name: 'other' })).rejects.toThrow('凭证文件不可用')
    await expect(hosts.remove(host.id)).rejects.toThrow('凭证文件不可用')
    expect(hosts.list().hosts).toHaveLength(1)
    ready = true
    await hosts.remove(host.id)
    expect(secrets.size).toBe(0)
  })

  it('does not leave a password behind when the list cannot be saved', async () => {
    const hosts = service({ directory: join(root, 'readonly', 'hosts') })
    await hosts.load()
    await writeFile(join(root, 'readonly'), '')
    await expect(hosts.create(withPassword)).rejects.toThrow()
    expect(secrets.size).toBe(0)
  })

  it('starts password logins through the environment, never the arguments', async () => {
    const hosts = service()
    await hosts.load()
    const host = await hosts.create(withPassword)
    const launch = hosts.terminalLaunch(host.id)
    const transfer = hosts.transferLaunch(host.id)
    expect(transfer.command).toBe('/bin/ssh')
    expect(transfer.args).toEqual(
      expect.arrayContaining([
        'BatchMode=yes',
        'StrictHostKeyChecking=accept-new',
        'root@192.168.1.8',
      ]),
    )
    expect(JSON.stringify(transfer)).not.toContain(SECRET)
    expect(launch.command).toBe('/bin/sshpass')
    expect(launch.args.slice(0, 2)).toEqual(['-e', '/bin/ssh'])
    expect(launch.args).not.toContain('-p')
    expect(launch.args.join(' ')).not.toContain(SECRET)
    expect(launch.env).toEqual({ SSHPASS: SECRET })
  })

  it('falls back to a manual login without sshpass and injects no password', async () => {
    tools = ['ssh']
    const hosts = service()
    await hosts.load()
    const host = await hosts.create(withPassword)
    await hosts.setFlag({ id: host.id, flag: 'allowAi', value: true, riskAccepted: true })
    expect(hosts.list().sshpass.available).toBe(false)
    expect(hosts.terminalLaunch(host.id)).toMatchObject({ command: '/bin/ssh', env: {} })
    expect(hosts.terminalLaunch(host.id).notice).toContain('sshpass')
    expect(hosts.environment()).toEqual({})
    expect(hosts.listAuthorizedSshHosts().hosts[0]?.limitation).toContain('未安装 sshpass')
    tools = []
    expect(() => hosts.terminalLaunch(host.id)).toThrow('没有找到 ssh')
    expect(() => hosts.terminalLaunch('00000000-0000-4000-8000-000000000000')).toThrow('不存在')
  })

  it('only accepts new fingerprints automatically on the LAN', async () => {
    const hosts = service()
    await hosts.load()
    const wan = await hosts.create({
      ...input,
      name: 'wan',
      address: '8.8.8.8',
      port: 2200,
      lan: false,
    })
    expect(hosts.terminalLaunch(wan.id).args).toEqual(['-p', '2200', 'root@8.8.8.8'])
  })

  it('exposes authorized SSH hosts only on demand via listAuthorizedSshHosts, and focusContext only on the Hosts workspace', async () => {
    const hosts = service()
    await hosts.load()
    const gpu = await hosts.create({ ...input, note: '训练机' })
    const hidden = await hosts.create({ ...withPassword, name: 'hidden', address: '8.8.8.8' })
    expect(hosts.listAuthorizedSshHosts().hosts).toEqual([])
    await hosts.setFlag({ id: gpu.id, flag: 'allowAi', value: true, riskAccepted: true })

    const listed = hosts.listAuthorizedSshHosts()
    expect(listed.available).toBe(true)
    expect(listed.hosts).toHaveLength(1)
    expect(listed.hosts[0]).toMatchObject({ name: 'gpu', note: '训练机', address: '192.168.1.8' })
    expect(hosts.listAuthorizedSshHosts('训练').hosts).toHaveLength(1)
    expect(hosts.listAuthorizedSshHosts('hidden').hosts).toEqual([])

    hosts.setFocus({ hostId: hidden.id, workspacePath: '/hosts' })
    expect(hosts.focusContext()).toBe('')
    expect(hosts.focusContext('/other')).toBe('')
    expect(hosts.focusContext('/hosts')).toContain('没有交给 AI')
    expect(hosts.focusContext('/hosts')).not.toContain('8.8.8.8')
    expect(hosts.focusContext('/hosts')).not.toContain('hidden')

    hosts.setFocus({ hostId: gpu.id, workspacePath: '/hosts' })
    expect(hosts.focusContext('/hosts')).toContain('ssh_hosts_list')
    expect(hosts.focusContext('/other')).toBe('')
    expect(hosts.environment()).toEqual({})
  })

  it('imports ssh config by alias without changing it, skips known aliases, and keeps allowAi false', async () => {
    const hosts = service()
    await hosts.load()
    expect(await hosts.scanSshConfig()).toMatchObject({ state: 'missing', candidates: [] })
    const text =
      'Host *\n User me\nHost lab\n HostName 10.1.1.1\nHost bad;rm\nHost pub\n HostName 8.8.4.4\n'
    await writeFile(join(root, 'config'), text)
    const scan = await hosts.scanSshConfig()
    expect(scan.candidates.map((item) => item.alias)).toEqual(['lab', 'pub'])
    expect(scan.warnings.join()).toContain('bad;rm')

    const added = await hosts.importSshConfig(['lab', 'pub'])
    expect(added.map((host) => [host.alias, host.allowAi, host.lan])).toEqual([
      ['lab', false, true],
      ['pub', false, false],
    ])
    expect(hosts.transferLaunch(added[1]!.id).args.at(-1)).toBe('pub')
    expect(hosts.transferLaunch(added[1]!.id).args).not.toContain(
      'StrictHostKeyChecking=accept-new',
    )
    expect(hosts.terminalLaunch(added[1]!.id).args).toEqual(['pub'])
    expect((await hosts.scanSshConfig()).candidates.every((item) => item.imported)).toBe(true)
    expect(await hosts.importSshConfig(['lab'])).toEqual([])
    await expect(hosts.importSshConfig(['gone'])).rejects.toThrow('重新扫描')
    expect(await readFile(join(root, 'config'), 'utf8')).toBe(text)
  })

  it.skipIf(process.getuid?.() === 0)('reports an unreadable ssh config', async () => {
    const hosts = service()
    await hosts.load()
    await writeFile(join(root, 'config'), 'Host a\n')
    await chmod(join(root, 'config'), 0)
    expect((await hosts.scanSshConfig()).state).toBe('unreadable')
  })

  it('matches production hosts by address, alias and any alias of that address', async () => {
    await writeFile(join(root, 'config'), 'Host web\n HostName 8.8.8.8\n')
    const hosts = service()
    await hosts.load()
    expect(hosts.production().any).toBe(false)
    const host = await hosts.create({ ...input, name: '线上', address: '8.8.8.8' })
    await hosts.setFlag({ id: host.id, flag: 'production', value: true })
    const production = hosts.production()
    expect(production.match('8.8.8.8')).toBe('线上')
    expect(production.match('WEB')).toBe('线上')
    expect(production.match('other')).toBeNull()
  })

  it('probes behind a jump host through ssh and others directly', async () => {
    await writeFile(
      join(root, 'config'),
      'Host in\n HostName 10.0.0.9\n ProxyJump gate\nHost gate\n',
    )
    const result = { reachable: true, message: 'ok', checkedAt: 1 }
    const probeAlias = vi.fn(async () => result)
    const probeAddress = vi.fn(async () => result)
    const hosts = service({ probeAlias, probeAddress })
    await hosts.load()
    const [inner, gate] = await hosts.importSshConfig(['in', 'gate'])
    await hosts.probe({ id: inner!.id })
    await hosts.probe({ id: gate!.id })
    expect(probeAlias).toHaveBeenCalledWith('/bin/ssh', 'in')
    expect(probeAddress).toHaveBeenCalledWith('gate', 22)
  })

  it('installs public key via sshpass env, verifies key login, switches to key and clears saved password', async () => {
    const sshDir = join(root, '.ssh')
    await mkdir(sshDir, { recursive: true })
    const pubPath = join(sshDir, 'id_ed25519.pub')
    await writeFile(pubPath, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITest user@mac\n')

    const calls: Array<{ file: string; args: string[]; env?: NodeJS.ProcessEnv; input?: string }> =
      []
    let keyInstalled = false
    const runCommand = vi.fn(
      async (
        file: string,
        args: string[],
        options?: { env?: NodeJS.ProcessEnv; input?: string },
      ) => {
        calls.push({ file, args, env: options?.env, input: options?.input })
        if (file === '/bin/ssh')
          return { ok: keyInstalled, stderr: keyInstalled ? '' : 'Permission denied (publickey).' }
        if (file === '/bin/sshpass') {
          expect(options?.env?.SSHPASS).toBe(SECRET)
          expect(args.join(' ')).not.toContain(SECRET)
          expect(args).toContain('PubkeyAuthentication=no')
          expect(args.at(-1)).toMatch(/^sh -c '/)
          expect(options?.input?.trim()).toBe('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITest user@mac')
          keyInstalled = true
          return { ok: true, stderr: '' }
        }
        return { ok: false, stderr: 'unexpected' }
      },
    )

    const hosts = service({ sshDir, runCommand })
    await hosts.load()
    const created = await hosts.create(withPassword)
    expect(created.auth).toBe('password')
    expect(created.hasPassword).toBe(true)

    const result = await hosts.setupPasswordless({ id: created.id })
    expect(result).toMatchObject({
      publicKeyPath: pubPath,
      createdKey: false,
      passwordCleared: true,
      alreadyAuthorized: false,
    })
    expect(result.host.auth).toBe('key')
    expect(result.host.hasPassword).toBe(false)
    expect(secrets.has(`ssh-host:${created.id}`)).toBe(false)
    expect(calls).toHaveLength(3)
  })

  it('generates ed25519 key when missing and uses one-time password without saving it', async () => {
    const sshDir = join(root, '.ssh-new')
    tools.push('ssh-keygen')
    let keyInstalled = false
    const runCommand = vi.fn(
      async (file: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) => {
        if (file === '/bin/ssh-keygen') {
          const idx = args.indexOf('-f')
          await writeFile(`${args[idx + 1]}.pub`, 'ssh-ed25519 AAAAC3NewKey cclink-studio\n')
          return { ok: true, stderr: '' }
        }
        if (file === '/bin/ssh')
          return { ok: keyInstalled, stderr: keyInstalled ? '' : 'Permission denied' }
        if (file === '/bin/sshpass') {
          expect(options?.env?.SSHPASS).toBe('one-time-pass')
          keyInstalled = true
          return { ok: true, stderr: '' }
        }
        return { ok: false, stderr: 'unexpected' }
      },
    )

    const hosts = service({ sshDir, runCommand })
    await hosts.load()
    const created = await hosts.create({ ...input, auth: 'key' })
    const result = await hosts.setupPasswordless({ id: created.id, password: 'one-time-pass' })
    expect(result.createdKey).toBe(true)
    expect(result.passwordCleared).toBe(false)
    expect(secrets.size).toBe(0)
  })

  it('keeps saved password untouched when post-install key verification fails', async () => {
    const sshDir = join(root, '.ssh-fail')
    await mkdir(sshDir, { recursive: true })
    await writeFile(join(sshDir, 'id_ed25519.pub'), 'ssh-ed25519 AAAAC3Fail user@mac\n')

    const runCommand = vi.fn(async (file: string) => {
      if (file === '/bin/sshpass') return { ok: true, stderr: '' }
      return { ok: false, stderr: 'Permission denied (publickey).' }
    })

    const hosts = service({ sshDir, runCommand })
    await hosts.load()
    const created = await hosts.create(withPassword)
    await expect(hosts.setupPasswordless({ id: created.id })).rejects.toThrow('免密登录验证未通过')
    expect(secrets.get(`ssh-host:${created.id}`)).toBe(SECRET)
    expect(hosts.list().hosts[0]?.auth).toBe('password')
  })

  it('does not generate a default key when key login already works', async () => {
    const sshDir = join(root, '.ssh-empty')
    tools.push('ssh-keygen')
    const runCommand = vi.fn(async (file: string) => {
      if (file === '/bin/ssh') return { ok: true, stderr: '' }
      throw new Error('should not run ' + file)
    })

    const hosts = service({ sshDir, runCommand })
    await hosts.load()
    const created = await hosts.create(withPassword)
    const result = await hosts.setupPasswordless({ id: created.id })
    expect(result).toMatchObject({
      alreadyAuthorized: true,
      createdKey: false,
      passwordCleared: true,
    })
    expect(result.publicKeyPath).toBeUndefined()
    expect(result.host.auth).toBe('key')
    expect(secrets.size).toBe(0)
  })

  it.each([true, false])(
    'migrates legacy allowAi=%s without changing SSH or restoring grants',
    async (allowAi) => {
      const machineId = '11111111-1111-4111-8111-111111111111'
      const initial = service()
      await initial.load()
      const ssh = await initial.create(input)
      await initial.setFlag({ id: ssh.id, flag: 'allowAi', value: true, riskAccepted: true })
      const file = join(root, 'hosts', 'hosts.json')
      const raw = JSON.parse(await readFile(file, 'utf8'))
      raw.codexHostPolicies = { [machineId]: { allowAi, production: true, note: '构建' } }
      await writeFile(file, JSON.stringify(raw))
      const hosts = service({ codexHostMachines: () => [{ id: machineId, name: '副Mac-Pro' }] })
      await hosts.load()
      await hosts.load()
      hosts.setFocus({ hostId: 'codexhost:' + machineId, workspacePath: '/hosts' })
      expect(hosts.focusContext('/hosts')).toContain('副Mac-Pro')
      expect(hosts.focusContext('/other')).toBe('')
      expect(hosts.getCodexHostPolicy(machineId)).toEqual({
        blockAi: false,
        production: true,
        note: '构建',
      })
      await hosts.revokeCodexHost(machineId, 'agent-1-local')
      await hosts.setCodexHostFlag({ machineId, flag: 'blockAi', value: true })
      expect(hosts.focusContext('/hosts')).toContain('已禁止')
      const again = service()
      await again.load()
      expect(again.getCodexHostPolicy(machineId)).toEqual({
        blockAi: true,
        production: true,
        note: '构建',
      })
      expect(again.isCodexHostRevoked(machineId, 'agent-1-local')).toBe(true)
      expect(again.isCodexHostRevoked(machineId, 'agent-2-other')).toBe(false)
      expect(again.list().hosts[0].allowAi).toBe(true)
      expect(JSON.parse(await readFile(file, 'utf8')).hosts).toEqual(raw.hosts)
      expect(again.list()).not.toHaveProperty('revoked')
      await expect(
        again.applyDeclarativeState({
          sshHosts: again.toDeclarativeSshHosts(),
          codexHostPolicies: { [machineId]: { blockAi: false, production: true } },
        }),
      ).rejects.toThrow('保护')
      await again.removeCodexHostPolicy(machineId)
      expect(again.getCodexHostPolicy(machineId).blockAi).toBe(false)
    },
  )
})

describe('shared production mark of a linked host', () => {
  const machineId = '11111111-1111-4111-8111-111111111111'
  const linked = { ...input, links: { codexhost: machineId } }
  const mark = (hosts: HostService, value: boolean) =>
    hosts.setCodexHostFlag({ machineId, flag: 'production', value })

  it('protects SSH commands when only the CodexHost side was marked', async () => {
    const hosts = service()
    await hosts.load()
    await mark(hosts, true)
    const created = await hosts.create(linked)
    // A production machine is never handed over by default, even on the LAN.
    expect(created).toMatchObject({ production: true, allowAi: false })
    expect(hosts.production().match('192.168.1.8')).toBe('gpu')

    // Unpairing keeps the protection; the user lifts it explicitly.
    await hosts.removeCodexHostPolicy(machineId)
    expect(hosts.production().match('192.168.1.8')).toBe('gpu')
  })

  it('clears the mark on both sides from the edit form, but not when linking', async () => {
    const hosts = service()
    await hosts.load()
    await mark(hosts, true)
    const created = await hosts.create(input)
    await hosts.update({ ...linked, id: created.id })
    expect(hosts.getCodexHostPolicy(machineId).production).toBe(true)
    await hosts.update({ ...linked, id: created.id })
    expect(hosts.getCodexHostPolicy(machineId).production).toBe(false)
    expect(hosts.production().any).toBe(false)

    await mark(hosts, true)
    const lifted = await hosts.setFlag({ id: created.id, flag: 'production', value: false })
    expect(lifted.production).toBe(false)
    expect(hosts.getCodexHostPolicy(machineId).production).toBe(false)
  })

  it('R08 projects the effective production policy across all linked SSH hosts', async () => {
    const hosts = service()
    await hosts.load()
    await hosts.create(linked)
    await hosts.create({ ...linked, name: 'prod', production: true, note: 'linked' })
    const snapshot = hosts.list()
    expect(snapshot.hosts[0].production).toBe(false)
    expect(snapshot.codexHostPolicies?.[machineId]).toEqual({
      blockAi: false,
      production: true,
      note: 'linked',
    })
    expect(hosts.getCodexHostPolicy(machineId).production).toBe(true)
  })
})

describe('passwordless setup safety', () => {
  it.each([
    ['ssh: connect to host 1.2.3.4 port 22: Connection refused', '拒绝连接'],
    ['u@jump: Permission denied (publickey).\nConnection closed by UNKNOWN port 65535', '跳板机'],
  ])('sends no password when the host was not reached: %s', async (stderr, message) => {
    const runCommand = vi.fn(async (_file: string, _args: string[]) => ({ ok: false, stderr }))
    const hosts = service({ runCommand })
    await hosts.load()
    const { id } = await hosts.create(withPassword)
    await expect(hosts.setupPasswordless({ id })).rejects.toThrow(message)
    expect(runCommand).toHaveBeenCalledOnce()
    // A shared connection would succeed without proving that the key works.
    expect(runCommand.mock.calls[0]![1]).toContain('ControlPath=none')
    expect(secrets.size).toBe(1)
  })

  it('never overwrites a private key whose public half is missing', async () => {
    const sshDir = join(root, '.ssh-private')
    await mkdir(sshDir)
    await writeFile(join(sshDir, 'id_ed25519'), 'PRIVATE')
    tools.push('ssh-keygen')
    const runCommand = vi.fn(async () => ({ ok: false, stderr: 'Permission denied' }))
    const hosts = service({ sshDir, runCommand })
    await hosts.load()
    const { id } = await hosts.create(withPassword)
    await expect(hosts.setupPasswordless({ id })).rejects.toThrow('缺少可用的公钥')
    expect(runCommand).toHaveBeenCalledOnce()
  })

  it.skipIf(process.platform === 'win32')(
    'appends the key on its own line and only once',
    async () => {
      const file = join(root, '.ssh', 'authorized_keys')
      const install = () =>
        execFileSync('/bin/sh', ['-c', REMOTE_INSTALL_KEY_CMD], {
          env: { ...process.env, HOME: root },
          input: 'ssh-ed25519 NEW me\n',
        })
      install()
      expect(await readFile(file, 'utf8')).toBe('ssh-ed25519 NEW me\n')
      await writeFile(file, 'ssh-rsa OLD other')
      install()
      install()
      expect(await readFile(file, 'utf8')).toBe('ssh-rsa OLD other\nssh-ed25519 NEW me\n')
      expect((await stat(file)).mode & 0o777).toBe(0o600)
    },
  )
})

describe('probeSshBanner', () => {
  it('needs an SSH greeting, not just an open port', async () => {
    let greet = true
    const server = createServer((socket) => {
      socket.on('error', () => {})
      if (greet) socket.write('SSH-2.0-test\r\n')
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const { port } = server.address() as AddressInfo
    expect(await probeSshBanner('127.0.0.1', port)).toMatchObject({ reachable: true })
    greet = false
    expect(await probeSshBanner('127.0.0.1', port, 100)).toMatchObject({
      reachable: false,
      message: '端口已连通，但没有 SSH 响应',
    })
    await new Promise((done) => server.close(done))
    expect(await probeSshBanner('127.0.0.1', port)).toMatchObject({ reachable: false })
  })
})
