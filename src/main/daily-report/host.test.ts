import { nodeSearchPath } from '../runtime/node-locator'
import { createHash } from 'node:crypto'
import { deflateSync, crc32 } from 'node:zlib'
import { it, expect, vi } from 'vitest'
import { execFileSync, execSync } from 'node:child_process'
import {
  mkdtempSync,
  appendFileSync,
  utimesSync,
  realpathSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  readFileSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runText } from '../agent/text-runtime'
import { reportHost, validDraft } from './host'
import { payload } from './transport'
import { instructions } from './remote'
import { hasActualDocumentSecret } from '../workspace/hub-journal-evidence'
import { JournalDocuments } from '../workspace/hub-journal-markdown'
import { GitExecutor } from '../git-backup/git-executor'
import { HubMirror } from '../project-rollup/hub-mirror'
import { recent, readReports } from '../project-rollup/report-reader'
import { findForbiddenCclinkStudioPaths } from '../git/cclink-studio-path-policy'
import { dailyReportIpcContracts } from '../../shared/ipc/daily-report-contract'
import { dailyCommand } from '../../shared/daily-report'
const config = { version: 1 as const, enabled: true, repo: 'test/hub', projectId: 'app' }
it('validates the trusted daily reporting command', () => {
  expect(dailyReportIpcContracts.command).toBeTruthy()
  for (const projectId of ['../x', 'A', 'a/b', 'a'.repeat(101)])
    expect(
      dailyCommand.safeParse({
        action: 'bind',
        config: { ...config, projectId },
        ref: { kind: 'local', path: '/x' },
      }).success,
    ).toBe(false)
})
it.skipIf(process.platform === 'win32')(
  'writes only the report tree, blocks unsafe destinations and round trips the actual branch',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'daily-test-')))
    const dir = join(root, 'app'),
      bare = join(root, 'remote.git'),
      policy = join(root, 'visibility')
    const path = '.cclink-studio/daily-report.json'
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], {
        cwd: dir,
      })
        .toString()
        .trim()
    const signal = new AbortController().signal
    const write = vi.fn(async (_prompt: string) => ({ text: '完成界面', engine: 'test' }))
    const run = (runId: string) =>
      reportHost(
        dir,
        { action: 'run', config, date: '2026-12-30', runId },
        hasActualDocumentSecret,
        write,
        signal,
      )
    try {
      mkdirSync(dir)
      vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'config'))
      vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
      vi.stubEnv('TMPDIR', root)
      vi.stubEnv('PATH', root + ':' + process.env.PATH)
      git('init', '-q', '-b', 'main')
      git('init', '-q', '--bare', bare)
      const realGit = execFileSync('which', ['git']).toString().trim()
      writeFileSync(
        join(root, 'git'),
        `#!/bin/sh
for arg in "$@"; do
 case "$arg" in --since-as-filter*) echo unsupported > "${root}/unsupported"; exit 128;; esac
done
exec "${realGit}" -c "url.${bare}.insteadOf=https://github.com/test/hub.git" "$@"
`,
        { mode: 0o700 },
      )
      writeFileSync(
        join(root, 'gh'),
        `#!/bin/sh
 if [ "$1" = auth ];then test "$2" = token || exit 2; exit 0;fi
 if [ "$2" = user ];then
   if grep -q network "${policy}";then echo 'connection timed out' >&2;exit 1;fi
   if grep -q proxy "${policy}";then test "$https_proxy" = 'http://example.invalid' && test "$all_proxy" = 'socks5://example.invalid' || exit 1;fi
   exit 0
 fi
 if [ "$1" = api ];then echo '{"projects":[{"id":"app","repo":"org/source"}]}';exit 0;fi
 if grep -q denied "${policy}";then echo "Could not resolve to a Repository with the name 'test/hub'" >&2;exit 1;fi
 if grep -q dns "${policy}";then echo 'Could not resolve host: github.com' >&2;exit 1;fi
 read v < "${policy}"
 echo "{\\"visibility\\":\\"$v\\",\\"viewerPermission\\":\\"WRITE\\"}"
 `,
        { mode: 0o700 },
      )
      mkdirSync(join(dir, 'projects'))
      writeFileSync(
        join(dir, 'projects/registry.json'),
        JSON.stringify({ projects: [{ id: 'app', scope: 'test', repo: null, state: 'active' }] }),
      )
      const image = join(dir, 'picture.jpg')
      if (process.platform === 'darwin') {
        execFileSync('sips', [
          '-s',
          'format',
          'jpeg',
          join(
            process.cwd(),
            'docs/design/project-daily-reporting-2026-12-30/preview-1-local-settings.png',
          ),
          '--out',
          image,
        ])
        const bytes = readFileSync(image)
        writeFileSync(
          image,
          Buffer.concat([
            bytes.subarray(0, 2),
            Buffer.from('ffe1001045786966000049492a0008000000', 'hex'),
            bytes.subarray(2),
          ]),
        )
      }
      git('add', '.')
      vi.stubEnv('GIT_COMMITTER_DATE', '2026-12-30T12:00:00+0900')
      git('commit', '-qm', 'progress')
      git('push', '-q', bare, 'HEAD:refs/heads/main')
      const bind = () =>
        reportHost(dir, { action: 'bind', config }, hasActualDocumentSecret, write, signal)
      for (const v of ['PUBLIC', 'INTERNAL']) {
        writeFileSync(policy, v)
        await expect(bind()).rejects.toThrow('不是私有')
        expect(existsSync(join(dir, path))).toBe(false)
      }
      writeFileSync(policy, 'PRIVATE')
      git('remote', 'add', 'origin', 'git@github.com:org/source.git')
      expect(
        await reportHost(
          dir,
          { action: 'match', repo: config.repo },
          hasActualDocumentSecret,
          write,
          signal,
        ),
      ).toEqual({ match: 'app' })
      const match = (registry: { id: string; repo: string }[]) =>
        reportHost(
          dir,
          { action: 'match', repo: config.repo, registry },
          hasActualDocumentSecret,
          write,
          signal,
        )
      expect(await match([{ id: 'other', repo: 'org/other' }])).toEqual({ match: 'app' })
      // A cache hit never reaches GitHub, so an unreachable hub does not matter.
      writeFileSync(policy, 'network')
      expect(await match([{ id: 'cached', repo: 'Org/Source' }])).toEqual({ match: 'cached' })
      await expect(match([])).rejects.toThrow('网络暂时不可用')
      writeFileSync(policy, 'PRIVATE')
      await expect(
        reportHost(
          dir,
          { action: 'bind', config: { ...config, projectId: 'missing' } },
          hasActualDocumentSecret,
          write,
          signal,
        ),
      ).rejects.toThrow('未登记')
      writeFileSync(policy, 'denied')
      await expect(bind()).rejects.toThrow('仓库不存在或当前 GitHub 账号无权访问')
      writeFileSync(policy, 'dns')
      await expect(bind()).rejects.toThrow('网络暂时不可用')
      writeFileSync(policy, 'network')
      await expect(bind()).rejects.toThrow('网络暂时不可用')
      writeFileSync(policy, 'PRIVATE')
      vi.stubEnv('HOME', root)
      // Proxies exported by the developer's shell would win over the Git config under test.
      for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY'])
        vi.stubEnv(key, undefined)
      vi.stubEnv('all_proxy', 'socks5://example.invalid')
      writeFileSync(
        join(root, '.gitconfig'),
        '[http]\n proxy = http://unused.invalid\n[https]\n proxy = http://example.invalid\n',
      )
      writeFileSync(policy, 'PRIVATE\nproxy')
      await bind()
      writeFileSync(policy, 'PRIVATE')
      const stale = join(root, 'studio-daily-report-11111111-2222-3333-4444-555555555555')
      const other = join(root, 'studio-other')
      for (const dir of [stale, other]) {
        mkdirSync(dir)
        utimesSync(dir, 1, 1)
      }
      const steps = instructions({ action: 'bind', config })
      for (const text of steps) {
        expect(Buffer.byteLength(text)).toBeLessThan(8192)
        const out = execSync(
          text
            .split('\n')
            .at(-1)!
            .replace('node -e " ', 'node -e " process.getBuiltinModule=undefined;'),
          { cwd: dir },
        ).toString()
        if (text === steps.at(-1)) expect(out).toContain('"enabled":true')
      }
      expect(existsSync(stale)).toBe(false)
      expect(existsSync(other)).toBe(true)
      appendFileSync(
        join(root, '.gitconfig'),
        '[core]\n excludesFile = ' + join(root, 'ignore') + '\n',
      )
      writeFileSync(join(root, 'ignore'), 'do-not-report.tmp\n')
      writeFileSync(join(dir, 'do-not-report.tmp'), 'private')
      await bind()
      expect(git('check-ignore', path)).toBe(path)
      expect(existsSync(join(dir, '.gitignore'))).toBe(false)
      expect(findForbiddenCclinkStudioPaths([path])).toEqual([path])
      const dormant = await reportHost(
        dir,
        {
          action: 'run',
          runId: 'old',
          date: '2026-12-31',
          startISO: '2026-12-31T00:00:00+09:00',
          config,
        },
        hasActualDocumentSecret,
        write,
        signal,
      )
      expect(dormant.status).toBe('昨日无新进展')
      const pack = payload({
        action: 'run',
        runId: 'preflight',
        config,
        date: '2026-12-31',
        startISO: '2026-12-31T00:00:00+09:00',
      })
      const parts = pack.chunks(300)
      const check = pack.check!(parts.length)
      // Execute exactly the commands delivered via PTY in a Node 18 style environment.
      for (const part of [...parts, ...check.parts]) {
        expect(Buffer.byteLength(part.command)).toBeLessThan(900)
        expect(execSync(part.command, { cwd: dir }).toString().trim()).toMatch(
          new RegExp('^' + part.ack),
        )
      }
      const response = execSync(
        check.command.replace('node -e " ', 'node -e " process.getBuiltinModule=undefined;'),
        { cwd: dir },
      ).toString()
      expect(JSON.parse(Buffer.from(response.split(' ')[2], 'base64').toString())).toEqual({
        status: '昨日无新进展',
      })
      expect(existsSync(join(root, 'studio-daily-report-' + pack.id))).toBe(false)
      expect(write).not.toHaveBeenCalled()
      expect(git('ls-remote', bare, 'report/app')).toBe('')
      write.mockImplementationOnce(async () => {
        writeFileSync(policy, 'PUBLIC')
        return { text: 'progress', engine: 'test' }
      })
      await expect(run('first')).rejects.toThrow('不是私有')
      expect(git('ls-remote', bare, 'report/app')).toBe('')
      writeFileSync(policy, 'PRIVATE')
      write.mockResolvedValueOnce({ text: 'password=abc123456789', engine: 'test' })
      await expect(run('leak')).rejects.toThrow('敏感')
      for (const fix of [false, true]) {
        const bundle = payload({ action: 'run', config, date: '2026-12-30', runId: 'one' })
        const parts = bundle.chunks(2400)
        const temp = join(root, 'studio-daily-report-' + bundle.id)
        const execute = (cmd: string) =>
          execSync(cmd, { cwd: dir, env: { ...process.env, TMPDIR: other } }).toString()
        const first = execSync(parts[0].command, { cwd: dir }).toString()
        bundle.remember(first.split(' DIR ')[1].split(' ')[0])
        const cmd = bundle.start({ harness: 'test' }, parts.length).split('\n').at(-1)!
        for (const part of parts.slice(1)) execute(part.command)
        const capture = execute(cmd)
        expect(capture).toContain('正文不要插图')
        const resume = cmd + ' ' + capture.match(/ ([a-f0-9]{64}) /)![1]
        writeFileSync(join(temp, 'draft.md'), '![invalid](x)')
        expect(execute(resume)).toContain('RETRY')
        if (fix) {
          writeFileSync(join(temp, 'draft.md'), '完成界面')
          const { images } = JSON.parse(readFileSync(join(temp, 'snapshot.json'), 'utf8'))
          writeFileSync(
            join(temp, 'images.json'),
            JSON.stringify(images.map(([name]: [string, string]) => name)),
          )
        }
        expect(execute(resume)).toContain(fix ? '已汇报' : 'RESULT {"error":')
        expect(existsSync(temp)).toBe(false)
      }
      const tip = git('ls-remote', bare, 'report/app')
      expect((await run('one')).status).toBe('已汇报')
      expect((await run('two')).status).toBe('昨日无新进展')
      expect(git('ls-remote', bare, 'report/app')).toBe(tip)
      expect(write).toHaveBeenCalledTimes(2)
      const original = GitExecutor.prototype.run
      vi.spyOn(GitExecutor.prototype, 'run').mockImplementation(function (
        this: GitExecutor,
        cwd,
        args,
        auth,
        timeout,
      ) {
        if (args[0] === 'fetch') {
          execFileSync(
            'git',
            args.map((x) => (x.startsWith('https:') ? bare : x)),
            { cwd, stdio: 'pipe' },
          )
          return Promise.resolve({ stdout: '', stderr: '' })
        }
        return original.call(this, cwd, args, auth, timeout)
      })
      const snapshot = await new HubMirror(root, {
        authentication: async () => null,
        token: () => 'fixture',
      }).sync('test/hub', signal, false)
      expect(snapshot.branches[0].result).toBe('accepted')
      const { reports, issues } = await readReports(
        snapshot,
        recent(snapshot, '2026-12-30'),
        '2026-12-30',
        await JournalDocuments.at(root, 'a'.repeat(16)),
        () => {},
      )
      expect(issues).toEqual([])
      expect(reports[0].body).toContain('完成界面')
      expect(JSON.parse(reports[0].receipt!).runId).toBe('one')
      if (process.platform === 'darwin') {
        expect(reports[0].images).toHaveLength(1)
        const bytes = await snapshot.files.find((x) => x.path.endsWith('.jpg'))!.read()
        expect(bytes.includes('Exif')).toBe(false)
        expect(bytes.length).toBeLessThanOrEqual(250000)
      }
      writeFileSync(join(dir, 'feature.ts'), 'export const featureB = 1')
      const block = [
        '-----BEGIN PRIVATE KEY-----',
        'NEVER_SEND_THIS_BODY',
        '-----END PRIVATE KEY-----',
      ].join('\n')
      writeFileSync(join(dir, 'sample.txt'), 'omit the whole patch\n' + block)
      git('add', 'feature.ts', 'sample.txt')
      git('commit', '-qm', 'fix ipc contract parsing')
      git('commit', '--allow-empty', '-qm', 'password=abc123456789')
      writeFileSync(join(dir, 'feature.ts'), 'export const featureB = 2')
      const journal = join(dir, '.cclink-studio/shared/journal')
      mkdirSync(journal, { recursive: true })
      writeFileSync(
        join(journal, '2026-12-30.md'),
        block + '\n![scene](small.jpg)\n' + '详细进展'.repeat(12000),
      )
      if (process.platform === 'darwin')
        execFileSync('sips', ['-Z', '300', image, '--out', join(journal, 'small.jpg')])
      if (process.platform === 'darwin') {
        const photo = join(journal, 'small.jpg')
        const input = readFileSync(photo)
        writeFileSync(
          photo,
          Buffer.concat([
            input.subarray(0, 2),
            Buffer.from(
              'ffe1002245786966000049492a0008000000010012010300010000000600000000000000',
              'hex',
            ),
            input.subarray(2),
          ]),
        )
      }
      const snapshotHead = git('rev-parse', 'HEAD')
      let evidence = ''
      write.mockImplementationOnce(async (prompt) => {
        evidence = prompt
        git('commit', '--allow-empty', '-qm', 'new change while writing')
        return { text: '第二批进展', engine: 'test' }
      })
      const second = await run('second')
      expect(second.notice).toContain('下次汇报')
      expect(evidence).toContain('fix ipc contract parsing')
      expect(evidence).not.toContain('NEVER_SEND_THIS_BODY')
      expect(evidence).not.toContain('omit the whole patch')
      expect(evidence).toContain('已省略敏感差异块')
      expect(evidence).toContain('featureB = 1')
      expect(evidence).toContain('featureB = 2')
      expect(evidence).toContain('详细进展'.repeat(12000))
      expect(evidence).toContain('疑似敏感记录')
      expect(evidence).not.toContain('abc123456789')
      const merged = git('-C', bare, 'show', 'report/app:reports/app/2026-12-30.md')
      expect(merged).toContain('完成界面')
      expect(merged).toContain('第二批进展')
      const secondReceipt = JSON.parse(
        git('-C', bare, 'show', 'report/app:reports/app/latest.json'),
      )
      expect(secondReceipt.headOid).toBe(snapshotHead)
      if (process.platform === 'darwin') {
        expect(secondReceipt.images).toHaveLength(2)
        for (const path of secondReceipt.images) expect(merged).toContain(path)
        const resized = join(root, 'processed.jpg')
        writeFileSync(
          resized,
          execFileSync('git', [
            '-C',
            bare,
            'show',
            'report/app:reports/app/' + secondReceipt.images[1],
          ]),
        )
        const info = execFileSync('sips', [
          '-g',
          'pixelWidth',
          '-g',
          'pixelHeight',
          resized,
        ]).toString()
        expect(
          Math.max(
            ...Array.from(info.matchAll(/pixel(?:Width|Height):\s*(\d+)/g), (m) => Number(m[1])),
          ),
        ).toBe(300)
        expect(info).toContain('pixelHeight: 300')
        expect(readFileSync(resized).includes('Exif')).toBe(false)
      }
      expect(evidence).not.toContain('do-not-report.tmp')
      expect(secondReceipt.dayLogDigest).toMatch(/^[0-9a-f]{64}$/)
      appendFileSync(join(journal, '2026-12-30.md'), '\n下午补记的进展')
      git('commit', '--amend', '--allow-empty', '-qm', 'rewritten history')
      vi.stubEnv('GIT_COMMITTER_DATE', '2026-12-31T00:30:00+0900')
      if (process.platform === 'darwin') {
        const chunk = (type: string, data: Buffer) => {
          const out = Buffer.alloc(12 + data.length)
          out.writeUInt32BE(data.length)
          out.write(type, 4)
          data.copy(out, 8)
          out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
          return out
        }
        const w = 2400,
          h = 1400,
          header = Buffer.alloc(13)
        header.writeUInt32BE(w)
        header.writeUInt32BE(h, 4)
        header[8] = 8
        header[9] = 6
        const rgba = Buffer.alloc((w * 4 + 1) * h)
        let seed = 9
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const offset = y * (w * 4 + 1) + 1 + 4 * x
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
            rgba.writeUInt32BE(
              (((seed >>> 4) & 0x1f1f1f) + (y % 32 < 4 ? 0x303030 : 0xc0c0c0)) * 256 +
                (x < 20 ? 0 : 255),
              offset,
            )
          }
        const png = Buffer.concat([
          Buffer.from('89504e470d0a1a0a', 'hex'),
          chunk('IHDR', header),
          chunk('IDAT', deflateSync(rgba)),
          chunk('IEND', Buffer.alloc(0)),
        ])
        expect(png.length).toBeGreaterThan(250000)
        writeFileSync(join(dir, 'alpha.png'), png)
        git('add', 'alpha.png')
      }
      git('commit', '--allow-empty', '-qm', 'middle day work')
      writeFileSync(join(dir, 'draft.md'), '工作区变化')
      const later = (runId: string) =>
        reportHost(
          dir,
          {
            action: 'run',
            config,
            date: '2027-01-03',
            startISO: '2027-01-02T15:00:00Z',
            timezone: 'Asia/Seoul',
            runId,
          },
          hasActualDocumentSecret,
          write,
          signal,
        )
      expect((await later('next')).status).toBe('已汇报')
      const receipt = JSON.parse(git('-C', bare, 'show', 'report/app:reports/app/latest.json'))
      expect(write.mock.calls.at(-1)?.[0]).toContain('middle day work')
      expect(write.mock.calls.at(-1)?.[0]).toContain('下午补记的进展')
      if (process.platform === 'darwin') {
        expect(receipt.images[0]).toMatch(/jpg$/)
        const jpeg = execFileSync('git', [
          '-C',
          bare,
          'show',
          'report/app:reports/app/' + receipt.images[0],
        ])
        expect(jpeg.length).toBeLessThanOrEqual(250000)
        const out = join(root, 'alpha.jpg')
        writeFileSync(out, jpeg)
        expect(execFileSync('sips', ['-g', 'pixelWidth', out]).toString()).toMatch(
          /pixelWidth: 1[2-6]00/,
        )
      }
      expect(receipt).toMatchObject({
        coveredFromDate: '2026-12-31',
        coveredToDate: '2027-01-03',
        reportDate: '2027-01-03',
      })
      expect(git('-C', bare, 'rev-list', '--count', 'report/app')).toBe('3')
      writeFileSync(join(dir, 'draft.md'), '同一未跟踪文件改变')
      expect((await later('dirty')).status).toBe('已汇报')
      expect(
        JSON.parse(git('-C', bare, 'show', 'report/app:reports/app/latest.json')).coveredFromDate,
      ).toBe('2026-12-31')
      expect(git('remote', 'get-url', 'origin')).toBe('git@github.com:org/source.git')
      // Simulate a fresh checkout with no shared ancestry and no old object.
      vi.stubEnv('GIT_COMMITTER_DATE', '2027-01-04T00:10:00+0900')
      const replacement = git('commit-tree', git('write-tree'), '-m', 'Seoul midnight progress')
      vi.stubEnv('GIT_COMMITTER_DATE', '2026-11-01T00:00:00+0900')
      const backdated = git(
        'commit-tree',
        git('write-tree'),
        '-p',
        replacement,
        '-m',
        'outside-window',
      )
      git('update-ref', 'HEAD', backdated)
      git('reflog', 'expire', '--expire=now', '--all')
      git('prune', '--expire=now')
      expect(git('rev-list', '--all')).not.toContain(receipt.headOid)
      await reportHost(
        dir,
        {
          action: 'run',
          config,
          date: '2027-01-08',
          startISO: '2027-01-07T15:00:00Z',
          timezone: 'Asia/Seoul',
          runId: 'fresh',
        },
        hasActualDocumentSecret,
        write,
        signal,
      )
      expect(write.mock.calls.at(-1)?.[0]).toContain('Seoul midnight progress')
      expect(write.mock.calls.at(-1)?.[0]).not.toContain('outside-window')
      expect(existsSync(join(root, 'unsupported'))).toBe(false)
      if (process.platform === 'darwin') {
        writeFileSync(join(dir, 'missing-tool.jpg'), readFileSync(image))
        git('add', 'missing-tool.jpg')
        git('commit', '-qm', 'new image')
        const withoutSips = ((name: string) => {
          const actual = process.getBuiltinModule(name) as typeof import('node:child_process')
          if (name !== 'child_process') return actual
          return {
            ...actual,
            execFile: (bin: string, ...args: unknown[]) =>
              Reflect.apply(actual.execFile, actual, [
                bin === 'sips' ? join(root, 'no-sips') : bin,
                ...args,
              ]),
          }
        }) as typeof process.getBuiltinModule
        await reportHost(
          dir,
          { action: 'run', config, date: '2027-01-09', runId: 'no-codec' },
          hasActualDocumentSecret,
          write,
          signal,
          withoutSips,
        )
        const warning = '未附配图：主机缺少可用图像处理工具'
        expect(git('-C', bare, 'show', 'report/app:reports/app/latest.json')).toContain(warning)
        expect(git('-C', bare, 'show', 'report/app:reports/app/2027-01-09.md')).toContain(warning)
      }
      git('add', '-f', path)
      await expect(run('three')).rejects.toThrow('跟踪')
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
      rmSync(root, { recursive: true, force: true })
    }
  },
  // Real Git round trips, PTY chunk processes and macOS image conversion share this test budget.
  300_000,
)

it('reports real host steps, skips empty scans and keeps the serialized six-argument runner usable', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'daily-steps-')))
  const progress = vi.fn()
  const write = vi.fn(async () => ({ text: '日报', engine: 'test' }))
  const signal = new AbortController().signal
  let changed = false
  const execFile = (
    bin: string,
    args: string[],
    _: unknown,
    done: (e: null, out: Buffer) => void,
  ) => {
    let output = ''
    if (bin === 'gh' && args[0] === 'repo')
      output = '{"visibility":"PRIVATE","viewerPermission":"WRITE"}'
    if (bin === 'gh' && args[1]?.includes('registry.json')) output = '{"projects":[{"id":"app"}]}'
    if (args.includes('--git-path')) output = '.git/info/exclude'
    if (args.includes('status') && changed) output = '?? demo.txt\0'
    if (args.includes('push')) expect(progress.mock.lastCall?.[2]).toContain('report/app')
    done(null, Buffer.from(output))
    return {}
  }
  const builtin = ((name: string) =>
    name === 'child_process'
      ? { execFile }
      : process.getBuiltinModule(name)) as typeof process.getBuiltinModule
  const run = () =>
    reportHost(
      dir,
      { action: 'run', config, date: '2026-12-30', runId: 'run' },
      () => false,
      write,
      signal,
      builtin,
      progress,
    )
  try {
    await reportHost(dir, { action: 'bind', config }, () => false, write, signal, builtin, progress)
    expect(progress.mock.calls.map((x) => x[2])).toEqual([
      '检查 Git 项目与配置文件',
      '检查 GitHub 登录与私有仓库权限',
      '核对项目标识登记',
      '写入并核验项目配置',
    ])
    const script =
      '(' +
      reportHost.toString() +
      ')(process.cwd(),{action:"read"},()=>false,null,new AbortController().signal,require,undefined,undefined,undefined,undefined,(' +
      nodeSearchPath.toString() +
      ')).then(v=>console.log(JSON.stringify(v)))'
    expect(
      JSON.parse(execFileSync(process.execPath, ['-'], { cwd: dir, input: script }).toString()),
    ).toEqual({ config })
    progress.mockClear()
    expect((await run()).status).toBe('昨日无新进展')
    expect(progress.mock.calls.map((x) => x[0])).toEqual([1, 2])
    expect(write).not.toHaveBeenCalled()
    changed = true
    progress.mockClear()
    const snapshot = join(dir, 'snapshot.json')
    const job = { action: 'run' as const, config, date: '2026-12-30', runId: 'run', snapshot }
    const isolated = await reportHost(
      dir,
      { ...job, reportKind: 'test' },
      () => false,
      write,
      signal,
      builtin,
      progress,
    )
    expect(isolated.notice).toContain('测试汇报已隔离')
    expect(write).not.toHaveBeenCalled()
    expect(existsSync(snapshot)).toBe(false)
    write.mockResolvedValueOnce({ text: '【测试汇报】\n预览测试', engine: 'test' })
    expect((await run()).notice).toContain('未写入正式日报')
    expect(progress.mock.calls.some(([, , text]) => text.includes('推送'))).toBe(false)
    progress.mockClear()
    await expect(
      reportHost(
        dir,
        job,
        () => false,
        async () => {
          throw Error('DRAFT')
        },
        signal,
        builtin,
      ),
    ).rejects.toThrow('DRAFT')
    const resume = createHash('sha256').update(readFileSync(snapshot)).digest('hex')
    expect(existsSync(join(dir, 'images.json'))).toBe(false)
    progress.mockClear()
    expect(
      (await reportHost(dir, { ...job, resume }, () => false, write, signal, builtin, progress))
        .status,
    ).toBe('已汇报')
    expect(progress.mock.calls.map((x) => x[2])).toEqual([
      '读取配置与上次汇报记录',
      '扫描项目提交与日志变更',
      'AI 采编生成日报',
      '准备并推送到 report/app 分支',
    ])
    expect(progress.mock.calls.map(([step, total]) => step + '/' + total)).toEqual([
      '1/4',
      '2/4',
      '3/4',
      '4/4',
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('switches engines when a draft embeds Markdown images', async () => {
  const result = await runText(
    {
      purpose: '日报',
      prompt: '',
      order: ['codex', 'agy'],
      signal: new AbortController().signal,
      validate: (text) => validDraft(text, hasActualDocumentSecret),
    },
    async () => {},
    async (slot) => ({ text: slot === 'codex' ? '![bad](x)' : '完成' }),
  )
  expect(result.engine.slot).toBe('agy')
})
it.each([
  ['GH006 protected branch', '分支受保护'],
  ['HTTP 403', '403'],
  ['HTTP 403 SAML SSO', 'SSO'],
  ['HTTP 403 rate limit', '限流'],
  ['not a git repository', '非 Git 目录'],
  ['token=abc123456789', '敏感信息已隐藏'],
])('classifies and redacts %s', async (detail, reason) => {
  const builtin = ((name: string) =>
    name === 'child_process'
      ? {
          execFile: (bin: string, args: string[], _: unknown, done: CallableFunction) => {
            if (bin === 'gh' || reason === '非 Git 目录')
              done({ code: 128 }, null, Buffer.from(detail + '\nsecond line'))
            else done(null, Buffer.from(''))
            return {}
          },
        }
      : process.getBuiltinModule(name)) as typeof process.getBuiltinModule
  const work = reportHost(
    process.cwd(),
    { action: 'bind', config },
    hasActualDocumentSecret,
    vi.fn(),
    new AbortController().signal,
    builtin,
  )
  await expect(work).rejects.toThrow(reason)
  await expect(work).rejects.toThrow(/(?:git rev-parse|gh auth token) 退出码 128/)
  await expect(work).rejects.not.toThrow(/abc123456789|second line/)
})
