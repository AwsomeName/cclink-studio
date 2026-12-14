import { afterEach, expect, it, vi } from 'vitest'
import { FREE_UPSTREAM, signedFreeroutingRelease } from './freerouting-component'

const repo = 'https://github.com/AwsomeName/cclink-studio'
const tag = 'freerouting-v2.6.0-macos-arm64'
const asset = (name: string) => ({
  name,
  size: 1000000,
  digest: 'sha256:' + 'a'.repeat(64),
  browser_download_url: repo + '/releases/download/' + tag + '/' + name,
})
const release = {
  tag_name: tag,
  immutable: true,
  draft: false,
  prerelease: false,
  assets: [
    asset('cclink-freerouting-2.6.0-macos-arm64.dmg'),
    asset('freerouting-2.6.0-corresponding-source.tar.gz'),
  ],
}
afterEach(() => vi.unstubAllGlobals())
it('installs only the separately signed 2.6.0 component from its fixed immutable release', async () => {
  const request = vi.fn(async (_url: string) => new Response(JSON.stringify(release)))
  vi.stubGlobal('fetch', request)
  const result = await signedFreeroutingRelease()
  expect(request.mock.calls[0][0]).toBe(
    'https://api.github.com/repos/AwsomeName/cclink-studio/releases/tags/' + tag,
  )
  expect(result).toMatchObject({ version: '2.6.0', teamId: 'H4NAWHF52C', sha256: 'a'.repeat(64) })
  expect(result.sha256).not.toBe(FREE_UPSTREAM)
})
it.each([
  { tag_name: 'latest' },
  { immutable: false },
  { draft: true },
  { assets: [release.assets[0]] },
  {
    assets: [
      { ...release.assets[0], browser_download_url: 'https://example.org/image' },
      release.assets[1],
    ],
  },
])('refuses an unpinned release or a missing corresponding source', async (override) => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ...release, ...override })))
  await expect(signedFreeroutingRelease()).rejects.toThrow()
})
