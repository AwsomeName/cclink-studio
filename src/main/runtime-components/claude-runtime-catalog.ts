import { MANAGED_CLAUDE_RUNTIME_VERSION } from '../../shared/settings-constants'

export interface ManagedClaudeRuntimeCatalogEntry {
  componentId: 'claude-runtime'
  runtimeVersion: string
  sdkVersion: string
  platform: 'darwin'
  arch: 'arm64' | 'x64'
  packageName: string
  packageVersion: string
  tarballUrl: string
  tarballIntegrity: `sha512-${string}`
  binaryPath: 'package/claude'
  binarySha256: string
  binarySize: number
}

const CLAUDE_2_1_211_DARWIN_ARM64: ManagedClaudeRuntimeCatalogEntry = {
  componentId: 'claude-runtime',
  runtimeVersion: MANAGED_CLAUDE_RUNTIME_VERSION,
  sdkVersion: '0.3.211',
  platform: 'darwin',
  arch: 'arm64',
  packageName: '@anthropic-ai/claude-code-darwin-arm64',
  packageVersion: MANAGED_CLAUDE_RUNTIME_VERSION,
  tarballUrl: `https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-arm64/-/claude-code-darwin-arm64-${MANAGED_CLAUDE_RUNTIME_VERSION}.tgz`,
  tarballIntegrity:
    'sha512-ogsLXqbHlHSFE9ApgpoeoP6wXJKkcUyYM4f8rrAbTvQStvqQ/bpHLV5mgbuEGn/N9NPWBQt826bfH/XvlYi0kg==',
  binaryPath: 'package/claude',
  binarySha256: '5a728a76198b6eca7f3c7cdbff43bab44b77b48c2108f7a3107d889773382629',
  binarySize: 242_445_680,
}

export function getManagedClaudeRuntimeCatalogEntry(
  platform: NodeJS.Platform,
  arch: string,
): ManagedClaudeRuntimeCatalogEntry | null {
  if (platform === 'darwin' && arch === 'arm64') return CLAUDE_2_1_211_DARWIN_ARM64
  return null
}

export type ManagedClaudeSdkFileName = 'package.json' | 'sdk.mjs' | 'LICENSE.md'

export interface ManagedClaudeSdkCatalogFile {
  archivePath: `package/${ManagedClaudeSdkFileName}`
  sha256: string
  size: number
}

export interface ManagedClaudeSdkCatalogEntry {
  componentId: 'claude-sdk'
  sdkVersion: string
  packageName: '@anthropic-ai/claude-agent-sdk'
  packageVersion: string
  tarballUrl: string
  tarballIntegrity: `sha512-${string}`
  files: Record<ManagedClaudeSdkFileName, ManagedClaudeSdkCatalogFile>
}

export const MANAGED_CLAUDE_SDK_VERSION = '0.3.211'

const CLAUDE_SDK_0_3_211: ManagedClaudeSdkCatalogEntry = {
  componentId: 'claude-sdk',
  sdkVersion: MANAGED_CLAUDE_SDK_VERSION,
  packageName: '@anthropic-ai/claude-agent-sdk',
  packageVersion: MANAGED_CLAUDE_SDK_VERSION,
  tarballUrl: `https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-${MANAGED_CLAUDE_SDK_VERSION}.tgz`,
  tarballIntegrity:
    'sha512-JhbLu6o1v2g9fjqkO+LDNPWrE0bgd9UeRQQ41JBGouAgows3KyPPYgU2WU0q7M2onuwQxR5plGDpas01F+oaUA==',
  files: {
    'package.json': {
      archivePath: 'package/package.json',
      sha256: '79f3cd14ba83d8f1475935fec85b320beaf589bb5f6b6ae74db25ba4eb485a73',
      size: 2380,
    },
    'sdk.mjs': {
      archivePath: 'package/sdk.mjs',
      sha256: 'a66a151410072ee506ee1e8ec0afcfe00e1d0674643e3e31650f8108c3a6af6c',
      size: 941_199,
    },
    'LICENSE.md': {
      archivePath: 'package/LICENSE.md',
      sha256: '8ce94b9478bb9868f9641f818e06cd722fbe55d4c22e2d2ed11971b20146173a',
      size: 147,
    },
  },
}

export function getManagedClaudeSdkCatalogEntry(): ManagedClaudeSdkCatalogEntry {
  return CLAUDE_SDK_0_3_211
}
