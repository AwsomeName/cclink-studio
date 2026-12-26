import type { RuntimeResourceComponentId } from '../../shared/ipc/runtime-components'
import kokoroFiles from '../local-tts/kokoro-files.json'

export interface RuntimeResourceFile {
  archivePath?: string
  installedPath: string
  sha256: string
  size: number
  /** 安装后需要可执行权限（只对固定哈希校验通过的文件生效）。 */
  executable?: boolean
}

export interface RuntimeResourceCatalogEntry {
  componentId: RuntimeResourceComponentId
  displayName: string
  version: string
  activation: 'domain-managed' | 'awaiting-host'
  source:
    | {
        kind: 'npm'
        packageName: string
        packageVersion: string
        url: string
        integrity: `sha512-${string}`
      }
    | {
        kind: 'direct'
        url: string
        sha256: string
        size: number
        /** tar.bz2：多文件归档；gz：单文件 gzip（解压后即 files[0]）。 */
        archiveFormat?: 'tar.bz2' | 'gz'
      }
  files: RuntimeResourceFile[]
  /** 归档解压上限；缺省为通用小资源上限。只给固定哈希的大模型放宽。 */
  archiveLimits?: { entries: number; expandedBytes: number }
}

const OCCT_RUNTIME: RuntimeResourceCatalogEntry = {
  componentId: 'occt-runtime',
  displayName: 'OCCT Runtime',
  version: '0.0.23',
  activation: 'domain-managed',
  source: {
    kind: 'npm',
    packageName: 'occt-import-js',
    packageVersion: '0.0.23',
    url: 'https://registry.npmjs.org/occt-import-js/-/occt-import-js-0.0.23.tgz',
    integrity:
      'sha512-RFfYQXYFX5C1mB1Aywm0ShcUKzXOr/VzTnlzhBSDJOR6YCAPt1HYCzeXWg1vwwjn/cUxwqRNhhtf1dlewoZYCQ==',
  },
  files: [
    {
      archivePath: 'package/dist/occt-import-js.wasm',
      installedPath: 'occt-import-js.wasm',
      sha256: '33391fc9d94ea5c869a6718488bf0a9a464222bac9bdc764dfe1690cef281952',
      size: 7_604_031,
    },
    {
      archivePath: 'package/dist/license.occt-import-js.txt',
      installedPath: 'license.occt-import-js.txt',
      sha256: '7ffe1954587c77dfba1cf8eb9b2ea743671fa6e63f9e7a2f258119d42e14eefe',
      size: 27_030,
    },
    {
      archivePath: 'package/dist/license.occt.txt',
      installedPath: 'license.occt.txt',
      sha256: '090f8eb6ba63e72887c1f89b009fb1656cfda02d83b6e9805b20468520a5d77f',
      size: 26_936,
    },
  ],
}

const SCRCPY_SERVER: RuntimeResourceCatalogEntry = {
  componentId: 'scrcpy-server',
  displayName: 'Android scrcpy server',
  version: '2.3.1',
  activation: 'domain-managed',
  source: {
    kind: 'direct',
    url: 'https://github.com/Genymobile/scrcpy/releases/download/v2.3.1/scrcpy-server-v2.3.1',
    sha256: 'f6814822fc308a7a532f253485c9038183c6296a6c5df470a9e383b4f8e7605b',
    size: 66_007,
  },
  files: [
    {
      installedPath: 'scrcpy-server.jar',
      sha256: 'f6814822fc308a7a532f253485c9038183c6296a6c5df470a9e383b4f8e7605b',
      size: 66_007,
    },
  ],
}

const AGENT_DEVICE_HELPERS: RuntimeResourceCatalogEntry = {
  componentId: 'agent-device-android-helpers',
  displayName: 'agent-device Android Helper',
  version: '0.17.2',
  activation: 'awaiting-host',
  source: {
    kind: 'npm',
    packageName: 'agent-device',
    packageVersion: '0.17.2',
    url: 'https://registry.npmjs.org/agent-device/-/agent-device-0.17.2.tgz',
    integrity:
      'sha512-ey1HE/PpXypCZhMG3mAkHwXJQ0OrVFMy9iYBVhpvi8N0tOASInHcJGpATbT8ZRbTMe99gasyNSGdizB3R8oIYg==',
  },
  files: [
    {
      archivePath:
        'package/android-snapshot-helper/dist/agent-device-android-snapshot-helper-0.17.2.apk',
      installedPath: 'android-snapshot-helper.apk',
      sha256: '0f91b28c7374fbf1d12fa43c283d01354b3a4d68a44b0dc68ccc22959f02d13e',
      size: 16_811,
    },
    {
      archivePath:
        'package/android-snapshot-helper/dist/agent-device-android-snapshot-helper-0.17.2.manifest.json',
      installedPath: 'android-snapshot-helper.manifest.json',
      sha256: '7dc269523633823d92152989ac68bfd89d288df64586d0dc344aa3add6523875',
      size: 675,
    },
    {
      archivePath:
        'package/android-multitouch-helper/dist/agent-device-android-multitouch-helper-0.17.2.apk',
      installedPath: 'android-multitouch-helper.apk',
      sha256: 'e50fe5576ae7edbb9ae18414ae65d094de416ba3e0f6e418ac3cdc319e491a0d',
      size: 12_715,
    },
    {
      archivePath:
        'package/android-multitouch-helper/dist/agent-device-android-multitouch-helper-0.17.2.manifest.json',
      installedPath: 'android-multitouch-helper.manifest.json',
      sha256: '8c3686e210060601d4a49ee2bf02f08905e5465e4fdd7111e2cecea5edb1ee6c',
      size: 452,
    },
    {
      archivePath: 'package/LICENSE',
      installedPath: 'LICENSE',
      sha256: '64f25cb04776a886b0acd79fe7345a7ae09bed9952fa6774a5b2041ecba763f3',
      size: 1_066,
    },
  ],
}

const KOKORO_MODEL: RuntimeResourceCatalogEntry = {
  componentId: 'kokoro-tts-model',
  displayName: 'Kokoro 本地中文/英文朗读',
  version: '1.1-zh',
  activation: 'domain-managed',
  source: {
    kind: 'direct',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_1.tar.bz2',
    sha256: '6875844c082121da6e448dcb1e7f22f579042589e48611907a7d4913e88bed62',
    size: 364_828_737,
    archiveFormat: 'tar.bz2',
  },
  files: kokoroFiles,
  archiveLimits: { entries: 1024, expandedBytes: 450 * 1024 * 1024 },
}

/** 语音输入：X-ASR zh-en 离线 int8（代码与权重 Apache-2.0），见 voice-input Slice 0 实测。 */
const XASR_PREFIX = 'sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03'
const XASR_MODEL: RuntimeResourceCatalogEntry = {
  componentId: 'xasr-zh-en-model',
  displayName: 'X-ASR 本地中英语音识别',
  version: '2026-06-03-int8',
  activation: 'domain-managed',
  source: {
    kind: 'direct',
    url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${XASR_PREFIX}.tar.bz2`,
    sha256: '5d02c36d7b44e886b7c8f0d8e051f8713acab96c264bb6ef9e718be39a6a2224',
    size: 136_396_739,
    archiveFormat: 'tar.bz2',
  },
  files: [
    {
      archivePath: `${XASR_PREFIX}/encoder-epoch-99-avg-1.int8.onnx`,
      installedPath: 'encoder.int8.onnx',
      sha256: '7f6aa62056efd8af9da13e0faa81cd3f284d2fb2e3b63de56fd2dfd3450910dc',
      size: 161_015_713,
    },
    {
      archivePath: `${XASR_PREFIX}/decoder-epoch-99-avg-1.onnx`,
      installedPath: 'decoder.onnx',
      sha256: '72f47405d3c1033bebccbef82f90071e7b4ba3e71b9c986f2b74244b25723aed',
      size: 11_309_084,
    },
    {
      archivePath: `${XASR_PREFIX}/joiner-epoch-99-avg-1.int8.onnx`,
      installedPath: 'joiner.int8.onnx',
      sha256: 'aedb7fa697b2ab43f20499826fff7c997eea7d67db77be97769aeeeb726e63b3',
      size: 2_581_422,
    },
    {
      archivePath: `${XASR_PREFIX}/tokens.txt`,
      installedPath: 'tokens.txt',
      sha256: 'b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c',
      size: 58_806,
    },
  ],
  archiveLimits: { entries: 64, expandedBytes: 220 * 1024 * 1024 },
}

/**
 * ADR 0031：mihomo 代理内核，只接受官方 Release 固定哈希资产。
 * 目前只有 darwin-arm64 完成了下载复核；其他架构不提供该组件。
 */
const MIHOMO_PROXY_CORE: RuntimeResourceCatalogEntry | null =
  process.platform === 'darwin' && process.arch === 'arm64'
    ? {
        componentId: 'proxy-core-mihomo',
        displayName: 'mihomo 代理内核',
        version: '1.19.34',
        activation: 'domain-managed',
        source: {
          kind: 'direct',
          url: 'https://github.com/MetaCubeX/mihomo/releases/download/v1.19.34/mihomo-darwin-arm64-v1.19.34.gz',
          sha256: '1a7a20eca63fbbaec90137717465bfde488d0db2a3a79b8fadebf9b2545b6e4c',
          size: 20_649_699,
          archiveFormat: 'gz',
        },
        files: [
          {
            installedPath: 'mihomo',
            sha256: 'a55a9073f9b7b1fa596a82c034d2dae3407ec34732102b6e42c5513ce3033f34',
            size: 56_698_738,
            executable: true,
          },
        ],
      }
    : null

/**
 * 个人微信只读查询工具 wx-cli-again（第三方开源，Apache-2.0）。
 * 按需从官方 GitHub Release 下载并固定哈希校验；不随安装包分发、不重签、不公证。
 * 首次使用需用户本人在终端 `sudo <wechat-readonly> init` 完成初始化（提权取数据库密钥），
 * 见 docs/design/wechat-inbox/download-and-first-run.md。仅 macOS。
 * 文件安装名必须为 `wechat-readonly`：InboxReader 以 files['wechat-readonly'] 取可执行文件。
 */
const WECHAT_READONLY: RuntimeResourceCatalogEntry | null = (() => {
  if (process.platform !== 'darwin') return null
  const asset =
    process.arch === 'arm64'
      ? {
          url: 'https://github.com/jackwener/wx-cli-again/releases/download/v0.6.4/wx-macos-arm64',
          sha256: 'd070d9ab98957c4553d077d107f8b4b7ab4ca22d555737787791adc213134598',
          size: 9_122_352,
        }
      : process.arch === 'x64'
        ? {
            url: 'https://github.com/jackwener/wx-cli-again/releases/download/v0.6.4/wx-macos-x86_64',
            sha256: '47a4e8aaaf40f0ddaa70810c2ff35aaca82a24e781874773cbeed905c8fd621c',
            size: 10_294_584,
          }
        : null
  if (!asset) return null
  return {
    componentId: 'wechat-readonly',
    displayName: '个人微信只读组件',
    version: '0.6.4',
    activation: 'domain-managed',
    source: { kind: 'direct', url: asset.url, sha256: asset.sha256, size: asset.size },
    files: [
      {
        installedPath: 'wechat-readonly',
        sha256: asset.sha256,
        size: asset.size,
        executable: true,
      },
    ],
  }
})()

/**
 * CCLink 托管远程实时通信组件（第三方腾讯 IM SDK，非 GPL-3.0 开源）。
 * 不随安装包分发；仅在用户明确同意连接 CCLink 远程服务时按需下载，
 * 通过固定 SHA-512 / SHA-256 校验后在独立 utilityProcess 子进程中隔离运行。
 */
const CCLINK_TIM_SDK: RuntimeResourceCatalogEntry = {
  componentId: 'cclink-tim-sdk',
  displayName: 'CCLink 实时通信组件（腾讯 IM SDK）',
  version: '3.6.6',
  activation: 'domain-managed',
  source: {
    kind: 'npm',
    packageName: '@tencentcloud/chat',
    packageVersion: '3.6.6',
    url: 'https://registry.npmjs.org/@tencentcloud/chat/-/chat-3.6.6.tgz',
    integrity:
      'sha512-PYPGUoZHw3GjDgM0N72qr0K/Wjp28HAoGaND077sbUQEwYFaMjZ1tuBQZugFG6v8OS8Ihx71yqNshR3xDHvYaA==',
  },
  files: [
    {
      archivePath: 'package/index.js',
      installedPath: 'index.js',
      sha256: '10b8a3f863401f70157c17e10fb5b55f1c0c05115678ab4ad7df4140fe5d68a5',
      size: 725_628,
    },
  ],
}

const ENTRIES: readonly RuntimeResourceCatalogEntry[] = [
  OCCT_RUNTIME,
  SCRCPY_SERVER,
  AGENT_DEVICE_HELPERS,
  KOKORO_MODEL,
  XASR_MODEL,
  CCLINK_TIM_SDK,
  ...(MIHOMO_PROXY_CORE ? [MIHOMO_PROXY_CORE] : []),
  ...(WECHAT_READONLY ? [WECHAT_READONLY] : []),
]

export function listRuntimeResourceCatalogEntries(): RuntimeResourceCatalogEntry[] {
  return [...ENTRIES]
}

export function getRuntimeResourceCatalogEntry(
  componentId: RuntimeResourceComponentId,
): RuntimeResourceCatalogEntry {
  const entry = ENTRIES.find((candidate) => candidate.componentId === componentId)
  if (!entry) throw new Error(`未知 Runtime 资源: ${componentId}`)
  return entry
}
