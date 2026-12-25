#!/usr/bin/env node

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const policyPath = join(root, 'src/main/agent-core/backends/claude-native-scheduling-policy.json')
const defaultCatalogPath = join(root, 'src/main/runtime-components/claude-runtime-catalog.ts')

export async function auditClaudeNativeScheduling({
  packageJsonPath = join(root, 'package.json'),
  catalogPath = defaultCatalogPath,
  sdkToolsPath,
  manifestPath = policyPath,
} = {}) {
  const [packageJson, catalogSource, manifest] = await Promise.all([
    readJson(packageJsonPath),
    readFile(catalogPath, 'utf8'),
    readJson(manifestPath),
  ])

  if (
    packageJson.dependencies?.['@anthropic-ai/claude-agent-sdk'] ||
    packageJson.devDependencies?.['@anthropic-ai/claude-agent-sdk']
  ) {
    throw new Error('ADR 0093 禁止在 package.json 中直接声明 @anthropic-ai/claude-agent-sdk 依赖')
  }

  const versionMatch = catalogSource.match(
    /export const MANAGED_CLAUDE_SDK_VERSION\s*=\s*['"]([^'"]+)['"]/,
  )
  const configuredVersion = versionMatch?.[1]
  if (configuredVersion !== manifest.sdkVersion || !/^\d+\.\d+\.\d+$/.test(configuredVersion)) {
    throw new Error(
      `Claude Agent SDK 受管目录版本必须精确固定为 ${manifest.sdkVersion}，当前是 ${configuredVersion ?? 'missing'}`,
    )
  }

  const auditPattern = new RegExp(manifest.toolNameAuditPattern, 'i')
  const denied = [...manifest.deniedTools].sort()
  if (denied.length === 0 || denied.some((name) => !auditPattern.test(name))) {
    throw new Error('Claude 原生调度策略 denylist 为空或包含未匹配审计规则的条目')
  }

  if (sdkToolsPath) {
    if (!existsSync(sdkToolsPath)) {
      throw new Error(`指定的 sdk-tools.d.ts 不存在: ${sdkToolsPath}`)
    }
    const sdkTools = await readFile(sdkToolsPath, 'utf8')
    const discovered = Array.from(
      new Set(
        Array.from(sdkTools.matchAll(/export interface ([A-Za-z0-9_]+)Input\b/g), (match) => match[1])
          .filter((name) => auditPattern.test(name))
          .sort(),
      ),
    )
    const missingFromPolicy = discovered.filter((name) => !denied.includes(name))
    const missingFromSdk = denied.filter((name) => !discovered.includes(name))
    if (missingFromPolicy.length || missingFromSdk.length) {
      throw new Error(
        [
          'Claude 原生调度能力发生变化，必须人工复审 denylist。',
          `新增或未封锁: ${missingFromPolicy.join(', ') || '无'}`,
          `策略中已不存在: ${missingFromSdk.join(', ') || '无'}`,
        ].join('\n'),
      )
    }
  }

  if (!manifest.disabledBundledSkills.includes('loop')) {
    throw new Error('原生 /loop Skill 未登记为禁用')
  }
  return { sdkVersion: configuredVersion, deniedTools: denied }
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sdkToolsArg = process.argv[2]
  auditClaudeNativeScheduling(sdkToolsArg ? { sdkToolsPath: resolve(sdkToolsArg) } : {})
    .then((result) => {
      console.log(
        `Claude native scheduling boundary verified: sdk=${result.sdkVersion}, denied=${result.deniedTools.join(',')}`,
      )
    })
    .catch((error) => {
      console.error(error.message || String(error))
      process.exitCode = 1
    })
}
