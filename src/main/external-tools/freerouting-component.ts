import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { access, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ExternalToolProbeResult } from './external-tool-service'
import type { UserAppRelease } from './user-app-installer'
export const FREE_VERSION = '2.6.0'
export const FREE_TEAM = 'H4NAWHF52C'
export const FREE_UPSTREAM = '3ddca95100520dcb8390e88c6b35ea0609a33e58c4c1892cc78f37f7a645ff5e'
export const FREE_APP = 'CCLink FreeRouting 2.6.0.app'
const application = () => join(homedir(), 'Applications', FREE_APP)
const run = promisify(execFile)
const requirement = `anchor apple generic and identifier "com.cclink.studio.freerouting" and certificate leaf[subject.OU] = "${FREE_TEAM}" and info[CFBundleShortVersionString] = "${FREE_VERSION}" and info[CCLinkUpstreamSHA256] = "${FREE_UPSTREAM}"`
export async function verifyFreeroutingApp(bundle: string) {
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', requirement, bundle], {
    timeout: 15000,
  })
  await run('/usr/sbin/spctl', ['--assess', '--type', 'execute', bundle], { timeout: 25000 })
}
export async function freeroutingExecutable() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64')
    throw new Error('此版本仅支持 macOS ARM64')
  // The desktop acceptance harness may exercise the EXACT official CLI offline.
  // Packaged applications only accept the independently signed component.
  const test = process.env.CCLINK_STUDIO_TEST_FREEROUTING,
    profile = process.env.CCLINK_STUDIO_TEST_USER_DATA_PATH
  if (test && profile) {
    const { app } = await import('electron')
    if (!app.isPackaged && app.getPath('userData') === profile) {
      const digest = createHash('sha256')
        .update(await readFile(test))
        .digest('hex')
      if (digest !== 'd613acc18d9d3a2e1a0807362f24fb25eb4a6c334150f990038bb21450c5f4f0')
        throw new Error('测试用官方 CLI 摘要不符')
      return test
    }
  }
  const bundle = application()
  await verifyFreeroutingApp(bundle)
  return join(bundle, 'Contents', 'MacOS', 'freerouting-cli')
}
export async function probeFreerouting(): Promise<ExternalToolProbeResult> {
  try {
    const path = await freeroutingExecutable()
    await access(path)
    return { state: 'ready', path, version: FREE_VERSION }
  } catch {
    const exists = await stat(application()).then(
      () => true,
      () => false,
    )
    return {
      state: exists ? 'unusable' : 'missing',
      detail: exists
        ? 'FreeRouting 签名、公证或固定版本校验失败'
        : '需要 CCLink 签名的 FreeRouting v2.6.0（macOS ARM64）',
    }
  }
}

/** The signed disk image has a different digest from the upstream archive.
 * Obtain that digest only for this immutable tag, after the user clicks Install. */
export async function signedFreeroutingRelease(): Promise<UserAppRelease> {
  const tag = 'freerouting-v2.6.0-macos-arm64',
    name = 'cclink-freerouting-2.6.0-macos-arm64.dmg'
  const repo = 'AwsomeName/cclink-studio'
  const response = await fetch('https://api.github.com/repos/' + repo + '/releases/tags/' + tag, {
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  if (response.status === 404) throw new Error('固定版本的 CCLink 签名组件尚未公开发布')
  if (!response.ok) throw new Error('无法取得固定版本组件信息：' + response.status)
  const release = (await response.json()) as {
    tag_name: string
    draft: boolean
    prerelease: boolean
    immutable: boolean
    assets: Array<{ name: string; size: number; digest: string; browser_download_url: string }>
  }
  const a = release.assets?.find((a) => a.name === name)
  const sourceName = 'freerouting-2.6.0-corresponding-source.tar.gz'
  const source = release.assets?.find((asset) => asset.name === sourceName)
  if (
    !source ||
    source.size <= 0 ||
    !/^sha256:[a-f0-9]{64}$/.test(source.digest) ||
    source.browser_download_url !==
      'https://github.com/' + repo + '/releases/download/' + tag + '/' + sourceName
  )
    throw new Error('签名组件的对应源码尚未就绪')
  const url = 'https://github.com/' + repo + '/releases/download/' + tag + '/' + name
  if (
    release.tag_name !== tag ||
    release.draft ||
    release.prerelease ||
    !release.immutable ||
    a?.browser_download_url !== url ||
    !/^sha256:[a-f0-9]{64}$/.test(a.digest) ||
    !Number.isSafeInteger(a.size) ||
    a.size < 1 ||
    a.size > 128 * 1024 * 1024
  )
    throw new Error('固定版本组件缺少不可变发行记录或校验和')
  return {
    toolId: 'freerouting',
    version: FREE_VERSION,
    url,
    hosts: ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'],
    sizeBytes: a.size,
    installedBytes: 128 * 1024 * 1024,
    sha256: a.digest.slice(7),
    layout: { kind: 'dmg-app', source: FREE_APP },
    teamId: FREE_TEAM,
    runCheck: { paths: ['Contents/MacOS/freerouting-cli'], args: ['--help'] },
  }
}
