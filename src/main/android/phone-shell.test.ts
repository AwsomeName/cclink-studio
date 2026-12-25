import { execFileSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import {
  listInstalledPhoneApps,
  parseForegroundPackage,
  parsePackageList,
  parseScreenState,
  quoteShellArg,
  readRemoteFileSize,
  requestMediaScan,
  shellDeliveryPathArg,
  shellPackageArg,
} from './phone-shell'

const AFFAIR = '3f2a8c1e-1111-4111-8111-111111111111'
const REMOTE = `/sdcard/Download/CCLink/${AFFAIR}/01-配图_a.png`

function adbReturning(handler: (command: string) => string | Error) {
  return {
    execAdbWithSerial: vi.fn(async (_serial: string, args: string[]) => {
      const value = handler(args.join(' '))
      if (value instanceof Error) throw value
      return { stdout: value, stderr: '' }
    }),
  }
}

describe('phone shell arguments', () => {
  it.each([
    "it's",
    '; rm -rf /',
    '$(reboot)',
    '`id`',
    'a && b | c > d',
    "'; reboot; echo '",
    '中文 空格',
  ])('quotes %s so the shell sees exactly one literal argument', (value) => {
    // 设备端 sh 与本机 POSIX sh 对单引号的处理一致：引用后的参数原样回显。
    const echoed = execFileSync('sh', ['-c', `printf %s ${quoteShellArg(value)}`], {
      encoding: 'utf8',
    })
    expect(echoed).toBe(value)
  })

  it('rejects empty values and line breaks that could start a new command', () => {
    expect(() => quoteShellArg('')).toThrow()
    expect(() => quoteShellArg('a\nreboot')).toThrow()
    expect(() => quoteShellArg('a\0b')).toThrow()
  })

  it('only lets catalog package names into the shell', () => {
    expect(shellPackageArg('com.zhihu.android')).toBe("'com.zhihu.android'")
    expect(() => shellPackageArg('com.android.chrome')).toThrow()
    expect(() => shellPackageArg('com.zhihu.android;reboot')).toThrow()
    expect(() => shellPackageArg("com.zhihu.android' && reboot '")).toThrow()
  })

  it('only lets paths inside the fixed delivery folder into the shell', () => {
    expect(shellDeliveryPathArg(REMOTE)).toBe(`'${REMOTE}'`)
    expect(shellDeliveryPathArg(`/sdcard/Download/CCLink/${AFFAIR}`)).toBe(
      `'/sdcard/Download/CCLink/${AFFAIR}'`,
    )
    for (const bad of [
      '/data/local/tmp/x',
      `/sdcard/Download/CCLink/${AFFAIR}/../../../data`,
      `/sdcard/Download/CCLink/${AFFAIR}/01-a b.png`,
      `/sdcard/Download/CCLink/${AFFAIR}/01-$(id).png`,
      `/sdcard/Download/CCLink/${AFFAIR}/01-a'.png`,
      `/sdcard/Download/CCLink/${AFFAIR}/a.png`,
    ])
      expect(() => shellDeliveryPathArg(bad)).toThrow()
  })
})

describe('phone shell parsers', () => {
  it('parses installed packages', () => {
    expect([...parsePackageList('package:com.a\r\npackage:com.b\nnoise\n')]).toEqual([
      'com.a',
      'com.b',
    ])
  })

  it('reads the resumed App across Android versions', () => {
    expect(
      parseForegroundPackage(
        '  mResumedActivity: ActivityRecord{2c5b1e3 u0 com.zhihu.android/.app.Launcher t123}',
      ),
    ).toBe('com.zhihu.android')
    expect(
      parseForegroundPackage(
        '    topResumedActivity=ActivityRecord{9f u0 tv.danmaku.bili/.MainActivityV2 t8}',
      ),
    ).toBe('tv.danmaku.bili')
    expect(
      parseForegroundPackage(
        '  ResumedActivity: ActivityRecord{1 u0 com.sina.weibo/.SplashActivity t3}',
      ),
    ).toBe('com.sina.weibo')
    expect(
      parseForegroundPackage(
        '',
        '  mCurrentFocus=Window{abc u0 com.xingin.xhs/com.xingin.xhs.index.IndexActivity}',
      ),
    ).toBe('com.xingin.xhs')
    expect(parseForegroundPackage('nothing here', 'mCurrentFocus=null')).toBeNull()
  })

  it('distinguishes screen off, keyguard and unlocked', () => {
    expect(parseScreenState('mWakefulness=Asleep', '')).toBe('screen-off')
    expect(parseScreenState('mWakefulness=Awake', 'KeyguardServiceDelegate\n  showing=true')).toBe(
      'locked',
    )
    expect(parseScreenState('mWakefulness=Awake', 'mShowingLockscreen=true')).toBe('locked')
    expect(parseScreenState('mWakefulness=Awake', 'KeyguardServiceDelegate\n  showing=false')).toBe(
      'unlocked',
    )
    expect(parseScreenState('', '')).toBe('unknown')
  })
})

describe('phone shell device commands', () => {
  it('lists only supported Apps and always targets the given serial', async () => {
    const adb = adbReturning(() => 'package:com.zhihu.android\npackage:com.example.other\n')
    const apps = await listInstalledPhoneApps(adb, 'S1')
    expect(apps.map((item) => item.label)).toEqual(['知乎'])
    expect(adb.execAdbWithSerial).toHaveBeenCalledWith(
      'S1',
      ['shell', 'pm', 'list', 'packages'],
      expect.anything(),
    )
  })

  it('falls back to wc when stat is unavailable and reports unknown sizes as null', async () => {
    const adb = adbReturning((command) =>
      command.includes('stat') ? Error('stat: not found') : `42 ${REMOTE}\n`,
    )
    await expect(readRemoteFileSize(adb, 'S1', REMOTE)).resolves.toBe(42)
    const broken = adbReturning(() => Error('No such file'))
    await expect(readRemoteFileSize(broken, 'S1', REMOTE)).resolves.toBeNull()
  })

  it('uses MediaProvider scan on Android 10+ and the broadcast on older phones', async () => {
    const modern = adbReturning(() => 'Result: Bundle[{}]')
    await expect(requestMediaScan(modern, 'S1', REMOTE, 33)).resolves.toBe(true)
    expect(modern.execAdbWithSerial.mock.calls[0]![1].join(' ')).toContain(
      `--method scan_file --arg '/storage/emulated/0/Download/CCLink/${AFFAIR}/01-配图_a.png'`,
    )

    const legacy = adbReturning(() => 'Broadcasting: Intent\nBroadcast completed: result=0')
    await expect(requestMediaScan(legacy, 'S1', REMOTE, 28)).resolves.toBe(true)
    const broadcast = legacy.execAdbWithSerial.mock.calls[0]![1].join(' ')
    expect(broadcast).toContain('MEDIA_SCANNER_SCAN_FILE')
    expect(broadcast).toContain(`'file:///sdcard/Download/CCLink/${AFFAIR}/01-%E9%85%8D`)

    const fallback = adbReturning((command) =>
      command.includes('content call')
        ? 'Error while accessing provider: java.lang.SecurityException'
        : 'Broadcast completed: result=0',
    )
    await expect(requestMediaScan(fallback, 'S1', REMOTE, 30)).resolves.toBe(true)
    expect(fallback.execAdbWithSerial).toHaveBeenCalledTimes(2)

    const failing = adbReturning(() => Error('device offline'))
    await expect(requestMediaScan(failing, 'S1', REMOTE, 33)).resolves.toBe(false)
  })
})
