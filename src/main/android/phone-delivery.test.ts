import { rename, symlink, mkdtemp, mkdir, writeFile, stat, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { WebAffair } from '../../shared/web-affairs/web-affair-types'
import { openAndVerifyPhoneApp, planPhoneDelivery, transferPhoneDelivery } from './phone-delivery'

async function setup() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'phone-delivery-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'img'))
  await writeFile(path.join(root, 'img', 'a.png'), 'png')
  await writeFile(
    path.join(root, 'post.md'),
    '# t\n![a](img/a.png)\n![x](https://x/y.png)\n![o](../out.png)',
  )
  return root
}

async function affairFor(root: string, extra: Partial<WebAffair> = {}): Promise<WebAffair> {
  const md = path.join(root, 'post.md')
  const info = await stat(md)
  return {
    id: 'aff-1',
    title: '手机投递 · 账号 · post.md',
    status: 'active',
    flow: { nodes: [{ status: 'ready' }] },
    materials: [
      {
        id: 'm',
        path: md,
        name: 'post.md',
        state: 'available',
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
        addedAt: '',
      },
    ],
    phoneDelivery: { serial: 'S1' },
    ...extra,
  } as unknown as WebAffair
}

describe('phone delivery planning', () => {
  it('plans fixed remote paths for the bound serial', async () => {
    const root = await setup()
    const files = await planPhoneDelivery({
      affair: await affairFor(root),
      serial: 'S1',
      workspacePath: root,
    })
    expect(files[0]!.remotePath).toBe('/sdcard/Download/CCLink/aff-1/00-post.md')
  })

  it('rejects other serials, non-phone affairs and changed files', async () => {
    const root = await setup()
    const affair = await affairFor(root)
    await expect(planPhoneDelivery({ affair, serial: 'S2', workspacePath: root })).rejects.toThrow()
    await expect(
      planPhoneDelivery({
        affair: { ...affair, phoneDelivery: undefined },
        serial: 'S1',
        workspacePath: root,
      }),
    ).rejects.toThrow()
    await writeFile(path.join(root, 'post.md'), 'changed content longer')
    await expect(planPhoneDelivery({ affair, serial: 'S1', workspacePath: root })).rejects.toThrow(
      '变更',
    )
  })

  it('refuses a post replaced by a link to the original bytes inside the workspace', async () => {
    const root = await setup()
    const affair = await affairFor(root)
    const file = affair.materials[0].path
    await rename(file, file + '.bak')
    await symlink(file + '.bak', file)
    await expect(planPhoneDelivery({ affair, serial: 'S1', workspacePath: root })).rejects.toThrow(
      '符号链接',
    )
  })
  it('rejects materials outside the workspace', async () => {
    const root = await setup()
    const affair = await affairFor(root)
    affair.materials[0]!.path = '/etc/hosts.md'
    await expect(planPhoneDelivery({ affair, serial: 'S1', workspacePath: root })).rejects.toThrow()
  })
})

const AFFAIR = '3f2a8c1e-1111-4111-8111-111111111111'
const ZHIHU = 'com.zhihu.android'

/** 模拟 adb：按命令返回输出，可按顺序给出多次前台结果。 */
function phone(options: {
  installed?: boolean
  wake?: string
  locked?: boolean[]
  launched?: boolean
  foreground?: string[]
  gone?: boolean
  scan?: 'ok' | 'fail'
  size?: number
}) {
  const locked = [...(options.locked ?? [false])]
  const foreground = [...(options.foreground ?? [ZHIHU])]
  return {
    execAdbWithSerial: vi.fn(async (serial: string, args: string[]) => {
      if (serial !== 'S1') throw Error('wrong serial')
      if (options.gone) throw Error("adb: device 'S1' not found")
      const command = args.join(' ')
      const out = (stdout: string) => ({ stdout, stderr: '' })
      if (command.includes('pm path'))
        return out(options.installed === false ? '' : 'package:/data/app/base.apk')
      if (command.includes('dumpsys power')) return out(`mWakefulness=${options.wake ?? 'Awake'}`)
      if (command.includes('dumpsys window policy'))
        return out(
          `KeyguardServiceDelegate\n showing=${locked.length > 1 ? locked.shift() : locked[0]}`,
        )
      if (command.includes('monkey'))
        return out(
          options.launched === false ? '** No activities found to run' : 'Events injected: 1',
        )
      if (command.includes('dumpsys activity activities')) {
        const pkg = foreground.length > 1 ? foreground.shift() : foreground[0]
        return out(`mResumedActivity: ActivityRecord{1 u0 ${pkg}/.Main t1}`)
      }
      if (command.includes('stat -c')) return out(String(options.size ?? 3))
      if (command.includes('getprop')) return out('33')
      if (command.includes('content call') || command.includes('am broadcast'))
        return out(
          options.scan === 'fail'
            ? 'Error: java.lang.SecurityException'
            : 'Result: Bundle[{}]\nBroadcast completed',
        )
      return out('')
    }),
  }
}

const noWait = { sleep: async () => undefined }

describe('opening the bound App', () => {
  it('confirms the target App is really in the foreground', async () => {
    const adb = phone({ foreground: ['com.android.launcher3', ZHIHU] })
    await expect(openAndVerifyPhoneApp(adb, 'S1', ZHIHU, noWait)).resolves.toMatchObject({
      ok: true,
      packageName: ZHIHU,
    })
  })

  it.each([
    [{ installed: false }, 'app-not-installed', '没有安装知乎'],
    [{ wake: 'Asleep' }, 'screen-off', '熄灭'],
    [{ locked: [true] }, 'device-locked', '锁屏'],
    [{ launched: false }, 'launch-failed', '无法启动知乎'],
    [{ gone: true }, 'device-offline', '断开'],
    [{ foreground: ['com.android.systemui'] }, 'foreground-mismatch', 'com.android.systemui'],
    [{ foreground: ['com.sina.weibo'] }, 'foreground-mismatch', '前台是「微博」'],
    // 启动后手机自动锁屏：前台不符时优先说明锁屏。
    [{ locked: [false, true], foreground: ['com.android.systemui'] }, 'device-locked', '锁屏'],
  ] as const)('explains %o as %s', async (options, code, text) => {
    const result = await openAndVerifyPhoneApp(phone(options as never), 'S1', ZHIHU, noWait)
    expect(result).toMatchObject({ ok: false, code, message: expect.stringContaining(text) })
  })

  it('never launches an App outside the catalog', async () => {
    const adb = phone({})
    await expect(
      openAndVerifyPhoneApp(adb, 'S1', 'com.android.chrome', noWait),
    ).resolves.toMatchObject({
      ok: false,
      code: 'not-bound',
    })
    expect(adb.execAdbWithSerial).not.toHaveBeenCalled()
  })
})

describe('transferring materials', () => {
  const files = [
    { localPath: '/ws/post.md', name: '00-post.md', size: 3, isImage: false },
    { localPath: '/ws/a.png', name: '01-a.png', size: 3, isImage: true },
  ].map((item) => ({ ...item, remotePath: `/sdcard/Download/CCLink/${AFFAIR}/${item.name}` }))

  it('treats a failed media scan as a warning, not a failed transfer', async () => {
    const result = await transferPhoneDelivery(phone({ scan: 'fail' }), 'S1', AFFAIR, files)
    expect(result).toMatchObject({ ok: true, mediaScan: { requested: 0, failed: ['01-a.png'] } })
  })

  it('fails when the size on the phone differs from the local file', async () => {
    await expect(
      transferPhoneDelivery(phone({ size: 2 }), 'S1', AFFAIR, files),
    ).resolves.toMatchObject({
      ok: false,
      code: 'size-mismatch',
      message: expect.stringContaining('00-post.md'),
    })
  })

  it('reports a disconnected phone separately from other transfer errors', async () => {
    await expect(
      transferPhoneDelivery(phone({ gone: true }), 'S1', AFFAIR, files),
    ).resolves.toMatchObject({ ok: false, code: 'device-offline' })
  })
})
